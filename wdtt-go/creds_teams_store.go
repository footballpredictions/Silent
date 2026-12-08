package main

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Кэш Teams-кредов на диске: переподключение туннеля берёт те же креды и не
// регистрирует нового гостя. Файл 0600 в закрытом каталоге приложения.

var vkTeamsStoreDir string

// setTeamsStoreDir задаёт каталог для кэша кредов; пусто — кэш выключен.
func setTeamsStoreDir(dir string) {
	vkTeamsStoreDir = strings.TrimSpace(dir)
}

// teamsStoreVersion — версия схемы кэша. Она меняется, когда меняется набор
// слотов звонков (например, 4 основных слота → 6): кэш старой схемы сбрасывается
// целиком, иначе после обновления приложения новые слоты не создаются, пока
// старые креды не истекут (до 8 часов).
const teamsStoreVersion = 2

type teamsStoredFile struct {
	Version int                         `json:"version"`
	Caches  map[string]teamsStoredCreds `json:"caches"`
}

type teamsStoredCreds struct {
	Username    string   `json:"u"`
	Password    string   `json:"p"`
	ServerAddrs []string `json:"a"`
	ExpiresAt   int64    `json:"e"`
	// Pending: creds were used but no worker reached READY on them; if the
	// tunnel ends while still Pending, the entry is dropped.
	Pending bool `json:"pending,omitempty"`
}

var teamsStoreMu sync.Mutex

func teamsStorePath() string {
	if vkTeamsStoreDir == "" {
		return ""
	}
	return filepath.Join(vkTeamsStoreDir, "teams_creds.json")
}

func readTeamsStoredFile() (*teamsStoredFile, error) {
	path := teamsStorePath()
	if path == "" {
		return nil, errors.New("teams store disabled")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var file teamsStoredFile
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, err
	}
	// Кэш другой схемы (другое число слотов) не переиспользуем.
	if file.Version != teamsStoreVersion {
		log.Printf("[VK Teams] Кэш кредов версии %d не подходит (нужна %d) — начинаем заново", file.Version, teamsStoreVersion)
		return nil, os.ErrNotExist
	}
	if file.Caches == nil {
		file.Caches = make(map[string]teamsStoredCreds)
	}
	return &file, nil
}

func writeTeamsStoredFile(file *teamsStoredFile) error {
	path := teamsStorePath()
	if path == "" {
		return errors.New("teams store disabled")
	}
	if err := os.MkdirAll(vkTeamsStoreDir, 0o700); err != nil {
		return err
	}
	raw, err := json.Marshal(file)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// loadTeamsStored возвращает сохранённые креды, пока до конца их срока больше
// vkTeamsReuseMinLeft: иначе они истекут вскоре после подключения и потоки
// сразу пойдут за новыми.
func loadTeamsStored(cacheID int, now time.Time) (TurnCredentials, bool) {
	teamsStoreMu.Lock()
	defer teamsStoreMu.Unlock()

	file, err := readTeamsStoredFile()
	if err != nil {
		return TurnCredentials{}, false
	}
	entry, ok := file.Caches[strconv.Itoa(cacheID)]
	if !ok {
		return TurnCredentials{}, false
	}
	expires := time.Unix(entry.ExpiresAt, 0)
	if !now.Before(expires.Add(-vkTeamsReuseMinLeft)) {
		_ = deleteTeamsEntryLocked(file, cacheID)
		return TurnCredentials{}, false
	}
	entry.Pending = true
	file.Caches[strconv.Itoa(cacheID)] = entry
	if err := writeTeamsStoredFile(file); err != nil {
		log.Printf("[VK Teams] Кэш кредов: не удалось обновить (0600): %v", err)
	}
	return TurnCredentials{
		Username:    entry.Username,
		Password:    entry.Password,
		ServerAddrs: append([]string(nil), entry.ServerAddrs...),
		ExpiresAt:   expires,
		Link:        vkTeamsLinkPlaceholder,
	}, true
}

// teamsMarkReady снимает пометку Pending: на этих кредах поднялся воркер.
func teamsMarkReady(cacheID int) {
	teamsStoreMu.Lock()
	defer teamsStoreMu.Unlock()

	file, err := readTeamsStoredFile()
	if err != nil {
		return
	}
	key := strconv.Itoa(cacheID)
	entry, ok := file.Caches[key]
	if !ok || !entry.Pending {
		return
	}
	entry.Pending = false
	file.Caches[key] = entry
	if err := writeTeamsStoredFile(file); err != nil {
		log.Printf("[VK Teams] Кэш кредов: не удалось снять Pending (0600): %v", err)
	}
}

// Квота на сохранённом госте: один сброс кэша в минуту на слот, затем новый гость.
// Чаще нельзя — иначе 63 воркера регистрируют гостей пачкой и сами ловят rate limit.
var teamsQuotaDroppedAt sync.Map

func quotaDropAllowed(last time.Time, now time.Time) bool {
	return last.IsZero() || now.Sub(last) >= time.Minute
}

func dropTeamsStoredAfterQuota(cacheID int) bool {
	if cacheID < 0 {
		return false
	}
	now := time.Now()
	if prev, ok := teamsQuotaDroppedAt.Load(cacheID); ok {
		if stamp, ok := prev.(time.Time); ok && !quotaDropAllowed(stamp, now) {
			return false
		}
	}
	teamsQuotaDroppedAt.Store(cacheID, now)
	dropTeamsStored(cacheID)
	return true
}

// dropTeamsStored удаляет креды после ошибки авторизации TURN (437/441/442):
// сохранённый набор больше недействителен.
func dropTeamsStored(cacheID int) {
	teamsStoreMu.Lock()
	defer teamsStoreMu.Unlock()

	file, err := readTeamsStoredFile()
	if err != nil {
		return
	}
	_ = deleteTeamsEntryLocked(file, cacheID)
}

func deleteTeamsEntryLocked(file *teamsStoredFile, cacheID int) error {
	key := strconv.Itoa(cacheID)
	if _, ok := file.Caches[key]; !ok {
		return nil
	}
	delete(file.Caches, key)
	if err := writeTeamsStoredFile(file); err != nil {
		log.Printf("[VK Teams] Кэш кредов: не удалось удалить запись: %v", err)
		return err
	}
	return nil
}

// dropPendingTeamsStored вызывается в конце работы туннеля: креды, на которых
// ни один воркер не поднялся, не переиспользуем.
func dropPendingTeamsStored() {
	teamsStoreMu.Lock()
	defer teamsStoreMu.Unlock()

	file, err := readTeamsStoredFile()
	if err != nil {
		return
	}
	changed := false
	for key, entry := range file.Caches {
		if entry.Pending {
			delete(file.Caches, key)
			changed = true
		}
	}
	if changed {
		if err := writeTeamsStoredFile(file); err != nil {
			log.Printf("[VK Teams] Кэш кредов: не удалось почистить Pending: %v", err)
		}
	}
}

func saveTeamsStored(cacheID int, creds TurnCredentials) {
	teamsStoreMu.Lock()
	defer teamsStoreMu.Unlock()

	path := teamsStorePath()
	if path == "" {
		return
	}
	file, err := readTeamsStoredFile()
	if err != nil || file == nil {
		file = &teamsStoredFile{Version: teamsStoreVersion, Caches: make(map[string]teamsStoredCreds)}
	}
	file.Version = teamsStoreVersion
	file.Caches[strconv.Itoa(cacheID)] = teamsStoredCreds{
		Username:    creds.Username,
		Password:    creds.Password,
		ServerAddrs: append([]string(nil), creds.ServerAddrs...),
		ExpiresAt:   creds.ExpiresAt.Unix(),
		Pending:     true,
	}
	if err := writeTeamsStoredFile(file); err != nil {
		log.Printf("[VK Teams] Кэш кредов: не удалось сохранить (0600): %v", err)
	}
}
