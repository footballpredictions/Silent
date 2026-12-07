package main

// TURN-креды без аккаунта VK и без ссылки на звонок: регистрируем гостя
// VK Teams (VK WorkSpace), от его имени создаём собственный звонок в OK Calls
// и берём turn_server из ответа. Креды живут ~8 часов и переиспользуются
// между переподключениями (см. creds_teams_store.go).
//
// Токены, aimsid и пароли в логи и тексты ошибок не попадают.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	fhttp "github.com/bogdanfinn/fhttp"
	tlsclient "github.com/bogdanfinn/tls-client"
	"github.com/bogdanfinn/tls-client/profiles"
)

const (
	vkAuthModeTeams = "teams"
	// vkAuthModeAccount — запасной путь: токен аккаунта VK, один звонок аккаунта
	// выдаёт до 15 наборов TURN-кредов. Включается только явным входом в ВК.
	vkAuthModeAccount = "vk-account"
	// vkTeamsLinkPlaceholder стоит вместо хеша звонка: ссылки в этом режиме
	// нет, а остальной клиент различает по нему кэш кредов и группы.
	vkTeamsLinkPlaceholder = "vkteams"

	vkTeamsBaseURL = "https://u.myteam.vmailru.net/api/v149"
	vkTeamsOKURL   = "https://calls.okcdn.ru/fb.do"
	vkTeamsAppKey  = "CIAPPDKGDIHBABABA"
	// После "zm" — буква l, не цифра 1.
	vkTeamsWimKey = "ic1zmlWFTdkiTnkL"

	// Креды VK Teams живут около 8 часов: username начинается с unix-времени
	// окончания (по часам сервера).
	vkTeamsExpiryMargin = 10 * time.Minute
	vkTeamsMaxLifetime  = 48 * time.Hour

	vkTeamsAttempts         = 3
	vkTeamsMinInterval      = time.Second
	vkTeamsRateLimitLockout = time.Minute
	// Сохранённые креды берём, пока до конца их срока больше этого: иначе
	// они истекут вскоре после подключения и потоки сразу пойдут за новыми.
	vkTeamsReuseMinLeft = 30 * time.Minute
	// Предохранитель: если креды раз за разом бракуются, не регистрируем
	// гостей бесконечно.
	vkTeamsBudgetWindow = 10 * time.Minute
	vkTeamsBudget       = 20
)

var vkTeamsUserAgent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

var (
	teamsMu          sync.Mutex
	teamsLastFetch   time.Time
	teamsLockedUntil time.Time
	teamsRecent      []time.Time // регистрации за vkTeamsBudgetWindow

	teamsNewPost    = newTeamsPost
	teamsRetryDelay = time.Second
)

// teamsPost отправляет один POST и возвращает разобранный JSON и значение
// заголовка Date (поправка на часы устройства).
type teamsPost func(ctx context.Context, url, contentType, body string, headers map[string]string) (map[string]interface{}, string, error)

func newTeamsPost() (teamsPost, error) {
	client, err := tlsclient.NewHttpClient(tlsclient.NewNoopLogger(),
		tlsclient.WithTimeoutSeconds(20),
		tlsclient.WithClientProfile(profiles.Chrome_146),
		tlsclient.WithCookieJar(tlsclient.NewCookieJar()),
		tlsclient.WithDialer(newVkDirectDialer()),
	)
	if err != nil {
		return nil, fmt.Errorf("VK Teams: create tls client: %w", err)
	}
	return func(ctx context.Context, url, contentType, body string, headers map[string]string) (map[string]interface{}, string, error) {
		req, err := fhttp.NewRequestWithContext(ctx, "POST", url, strings.NewReader(body))
		if err != nil {
			return nil, "", err
		}
		req.Header.Set("User-Agent", vkTeamsUserAgent)
		req.Header.Set("Accept", "*/*")
		req.Header.Set("Content-Type", contentType)
		req.Header.Set("Origin", "https://myteam.mail.ru")
		req.Header.Set("Referer", "https://myteam.mail.ru/")
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, "", err
		}
		defer func() { _ = resp.Body.Close() }()
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		if err != nil {
			return nil, "", err
		}
		var out map[string]interface{}
		if err := json.Unmarshal(raw, &out); err != nil {
			return nil, "", fmt.Errorf("HTTP %d, ответ не JSON", resp.StatusCode)
		}
		return out, resp.Header.Get("Date"), nil
	}, nil
}
