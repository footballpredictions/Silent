package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"
)

// fetchTeamsCredentials — источник кредов для режима teams. Сначала берёт
// сохранённые на диске креды (переподключение не создаёт новых гостей), иначе
// регистрирует гостя и создаёт звонок. Регистрации идут строго по одной.
//
// slot различает звонки приложения: одна запись = один гость и один звонок
// (1 слот — временный VPN, 6 слотов — основной).
//
// Мьютекс не держится на время обращений к VK Teams. Когда все группы стартуют
// одновременно (iOS), шесть слотов регистрируются по очереди: при замке на
// всю регистрацию каждая ждала в очереди дольше, чем ей отведено на креды, и
// уходила в повтор через 5–10 секунд. Теперь замок берётся коротко — на кэш,
// на проверку лимитов и на запись результата, — а ожидание и регистрация
// идут вне его.
func fetchTeamsCredentials(ctx context.Context, slot string, streamID int) (TurnCredentials, error) {
	cacheID := teamsSlotID(slot)

	if creds, ok := loadTeamsCached(cacheID, streamID); ok {
		return creds, nil
	}

	var lastErr error
	for attempt := 1; attempt <= vkTeamsAttempts; attempt++ {
		creds, err := teamsRegisterSlot(ctx, cacheID, streamID, attempt)
		if err == nil {
			return creds, nil
		}
		if ctx.Err() != nil {
			return TurnCredentials{}, err
		}
		lastErr = err
	}
	return TurnCredentials{}, lastErr
}

// teamsRegisterSlot занимает место на регистрацию и выполняет одну попытку.
// Билет освобождается на любом выходе, иначе все следующие регистрации
// остановятся навсегда.
func teamsRegisterSlot(ctx context.Context, cacheID, streamID, attempt int) (TurnCredentials, error) {
	if err := teamsAcquireRegister(ctx, attempt); err != nil {
		return TurnCredentials{}, err
	}
	release := sync.OnceFunc(func() { <-teamsRegister })
	defer release()

	// Слот мог быть зарегистрирован другой группой, пока эта ждала очереди.
	if creds, ok := loadTeamsCached(cacheID, streamID); ok {
		return creds, nil
	}
	post, err := teamsNewPost()
	if err != nil {
		return TurnCredentials{}, err
	}
	log.Printf("[STREAM %d] [VK Teams] Регистрирую гостя и создаю звонок (слот %d, попытка %d/%d)...", streamID, cacheID, attempt, vkTeamsAttempts)
	// Момент начала регистрации фиксируется до обращения к VK: с него
	// отсчитывается интервал до следующей.
	teamsBeginAttempt()
	creds, err := mintTeamsCredentials(ctx, post, time.Now)
	if err != nil {
		log.Printf("[STREAM %d] [VK Teams] Не вышло: %v", streamID, err)
	}
	if teamsFinishAttempt(err) {
		// VK ограничил частоту: дальнейшие регистрации прекращаются на минуту.
		return TurnCredentials{}, fmt.Errorf("VK Teams: rate limit: %w", err)
	}
	if err != nil {
		return TurnCredentials{}, err
	}
	log.Printf("[STREAM %d] [VK Teams] Креды получены (слот %d): TURN %s, живут ещё %v",
		streamID, cacheID, strings.Join(creds.ServerAddrs, ", "), time.Until(creds.ExpiresAt).Truncate(time.Minute))
	saveTeamsStored(cacheID, creds)
	return creds, nil
}

// loadTeamsCached возвращает сохранённые креды слота, если они ещё годны.
func loadTeamsCached(cacheID, streamID int) (TurnCredentials, bool) {
	creds, ok := loadTeamsStored(cacheID, time.Now())
	if ok {
		log.Printf("[STREAM %d] [VK Teams] Креды получены из кэша (слот %d): TURN %s", streamID, cacheID, strings.Join(creds.ServerAddrs, ", "))
	}
	return creds, ok
}

// teamsRegister пропускает ровно одну регистрацию за раз. Билет ждут вне
// мьютекса: пока идёт регистрация, замок свободен, и группа, которой хватило
// бы кэша, не стоит за ней в очереди.
var teamsRegister = make(chan struct{}, 1)

// teamsAcquireRegister занимает место на регистрацию и выдерживает паузу
// перед ней. Ограничения (пауза после rate limit, бюджет регистраций) общие
// для всех слотов, поэтому проверяются под мьютексом; ожидание — вне его.
func teamsAcquireRegister(ctx context.Context, attempt int) error {
	select {
	case teamsRegister <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	for {
		teamsMu.Lock()
		wait, err := teamsWaitLocked(attempt)
		teamsMu.Unlock()
		if err != nil {
			<-teamsRegister
			return err
		}
		if wait <= 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			<-teamsRegister
			return ctx.Err()
		case <-time.After(wait):
		}
	}
}

// teamsBeginAttempt фиксирует начало регистрации в общих лимитах: с этого
// момента отсчитывается интервал до следующей. Вызывается под билетом, до
// обращения к VK.
func teamsBeginAttempt() time.Time {
	started := time.Now()
	teamsMu.Lock()
	teamsLastFetch = started
	teamsRecent = append(teamsRecent, started)
	teamsMu.Unlock()
	return started
}

// teamsFinishAttempt завершает регистрацию. Возвращает true, если VK ограничил
// частоту и дальнейшие регистрации на время прекращены.
func teamsFinishAttempt(err error) bool {
	if err == nil || !isTeamsRateLimit(err) || !ctxAlive(err) {
		return false
	}
	teamsMu.Lock()
	teamsLockedUntil = time.Now().Add(vkTeamsRateLimitLockout)
	teamsMu.Unlock()
	return true
}

func ctxAlive(err error) bool { return err == nil || !errors.Is(err, context.Canceled) }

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

// teamsWaitLocked проверяет общие ограничения и считает паузу перед
// регистрацией. Вызывается только под teamsMu; сама пауза выдерживается вне
// замка в teamsWaitTurn.
func teamsWaitLocked(attempt int) (time.Duration, error) {
	if left := time.Until(teamsLockedUntil); left > 0 {
		return 0, fmt.Errorf("VK Teams: пауза после rate limit ещё %v", left.Truncate(time.Second))
	}
	recent := teamsRecent[:0]
	for _, t := range teamsRecent {
		if time.Since(t) < vkTeamsBudgetWindow {
			recent = append(recent, t)
		}
	}
	teamsRecent = recent
	if len(teamsRecent) >= vkTeamsBudget {
		return 0, fmt.Errorf("VK Teams: слишком много регистраций (%d за %v), жду", len(teamsRecent), vkTeamsBudgetWindow)
	}

	wait := vkTeamsMinInterval - time.Since(teamsLastFetch)
	if attempt > 1 {
		wait = time.Duration(attempt-1) * teamsRetryDelay
	}
	if wait < 0 {
		wait = 0
	}
	return wait, nil
}
