package main

import (
	"context"
	"fmt"
	"log"
	"strconv"
	"strings"
	"time"
)

// fetchTeamsCredentials — источник кредов для режима teams. Сначала берёт
// сохранённые на диске креды (переподключение не создаёт новых гостей), иначе
// регистрирует гостя и создаёт звонок. Регистрации идут строго по одной.
//
// slot различает звонки приложения: одна запись = один гость и один звонок
// (1 слот — временный VPN, 4 слота — основной).
func fetchTeamsCredentials(ctx context.Context, slot string, streamID int) (TurnCredentials, error) {
	cacheID := teamsSlotID(slot)

	teamsMu.Lock()
	defer teamsMu.Unlock()

	if creds, ok := loadTeamsStored(cacheID, time.Now()); ok {
		log.Printf("[STREAM %d] [VK Teams] Креды получены из кэша (слот %d): TURN %s", streamID, cacheID, strings.Join(creds.ServerAddrs, ", "))
		return creds, nil
	}

	var lastErr error
	for attempt := 1; attempt <= vkTeamsAttempts; attempt++ {
		if err := teamsWait(ctx, attempt); err != nil {
			return TurnCredentials{}, err
		}
		post, err := teamsNewPost()
		if err != nil {
			return TurnCredentials{}, err
		}
		log.Printf("[STREAM %d] [VK Teams] Регистрирую гостя и создаю звонок (слот %d, попытка %d/%d)...", streamID, cacheID, attempt, vkTeamsAttempts)
		creds, err := mintTeamsCredentials(ctx, post, time.Now)
		teamsLastFetch = time.Now()
		teamsRecent = append(teamsRecent, teamsLastFetch)
		if err != nil {
			lastErr = err
			log.Printf("[STREAM %d] [VK Teams] Не вышло: %v", streamID, err)
			if ctx.Err() != nil {
				break
			}
			if isTeamsRateLimit(err) {
				teamsLockedUntil = time.Now().Add(vkTeamsRateLimitLockout)
				break
			}
			continue
		}
		log.Printf("[STREAM %d] [VK Teams] Креды получены (слот %d): TURN %s, живут ещё %v",
			streamID, cacheID, strings.Join(creds.ServerAddrs, ", "), time.Until(creds.ExpiresAt).Truncate(time.Minute))
		saveTeamsStored(cacheID, creds)
		return creds, nil
	}
	return TurnCredentials{}, lastErr
}

// teamsSlotID переводит запись из -vk в номер слота кэша: плейсхолдер — 0,
// «vkteams-2» — 1 и т.д. Нераспознанное — по стабильной сумме байтов, чтобы
// разные записи не делили одного гостя.
func teamsSlotID(slot string) int {
	s := strings.TrimSpace(slot)
	if s == "" || s == vkTeamsLinkPlaceholder {
		return 0
	}
	if rest, ok := strings.CutPrefix(s, vkTeamsLinkPlaceholder+"-"); ok {
		if n, err := strconv.Atoi(rest); err == nil && n >= 2 && n <= 99 {
			return n - 1
		}
	}
	sum := 0
	for _, b := range []byte(s) {
		sum = (sum*31 + int(b)) % 97
	}
	return sum
}

// teamsWait выдерживает паузы перед регистрацией и проверяет ограничения.
// Вызывается под teamsMu.
func teamsWait(ctx context.Context, attempt int) error {
	if left := time.Until(teamsLockedUntil); left > 0 {
		return fmt.Errorf("VK Teams: пауза после rate limit ещё %v", left.Truncate(time.Second))
	}
	recent := teamsRecent[:0]
	for _, t := range teamsRecent {
		if time.Since(t) < vkTeamsBudgetWindow {
			recent = append(recent, t)
		}
	}
	teamsRecent = recent
	if len(teamsRecent) >= vkTeamsBudget {
		return fmt.Errorf("VK Teams: слишком много регистраций (%d за %v), жду", len(teamsRecent), vkTeamsBudgetWindow)
	}

	wait := vkTeamsMinInterval - time.Since(teamsLastFetch)
	if attempt > 1 {
		wait = time.Duration(attempt-1) * teamsRetryDelay
	}
	if wait <= 0 {
		return ctx.Err()
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(wait):
		return nil
	}
}

// teamsCredsExpiry возвращает срок действия сохранённых Teams-кредов слота
// или нулевое время (срок не учитывается). Алло­кация с истёкшими кредами
// не отправляется: группа сразу запрашивает новый набор.
func teamsCredsExpiry(slot string) time.Time {
	if getVKAuthMode() != vkAuthModeTeams {
		return time.Time{}
	}
	return storedTeamsExpiry(teamsSlotID(slot))
}
