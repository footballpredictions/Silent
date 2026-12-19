package main

import (
	"bufio"
	"context"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// CaptchaResultChan — канал для получения токена капчи из внешнего решателя (WebView)
var CaptchaResultChan = make(chan string, 1)

var captchaModeValue atomic.Value
var vkAuthModeValue atomic.Value

func init() {
	captchaModeValue.Store("auto")
	vkAuthModeValue.Store("vkcalls")
}

func normalizeCaptchaMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "auto", "rjs", "rjs-only", "wv", "manual":
		return strings.ToLower(strings.TrimSpace(mode))
	default:
		return "auto"
	}
}

func setCaptchaMode(mode string) string {
	normalized := normalizeCaptchaMode(mode)
	captchaModeValue.Store(normalized)
	return normalized
}

func getCaptchaMode() string {
	mode, _ := captchaModeValue.Load().(string)
	if mode == "" {
		return "auto"
	}
	return mode
}

func normalizeVKAuthMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "legacy":
		return "legacy"
	case vkAuthModeTeams:
		return vkAuthModeTeams
	case vkAuthModeAccount:
		return vkAuthModeAccount
	default:
		return "vkcalls"
	}
}

func setVKAuthMode(mode string) string {
	normalized := normalizeVKAuthMode(mode)
	vkAuthModeValue.Store(normalized)
	return normalized
}

func getVKAuthMode() string {
	mode, _ := vkAuthModeValue.Load().(string)
	if mode == "" {
		return "vkcalls"
	}
	return mode
}

// drainCaptchaResult удаляет устаревший результат капчи из канала
func drainCaptchaResult() {
	select {
	case <-CaptchaResultChan:
	default:
	}
}

func main() {
	log.SetFlags(log.Ldate | log.Ltime | log.Lmicroseconds)
	defer func() {
		if r := recover(); r != nil {
			writeCrashLog("main.panic", r)
			log.Printf("[FATAL] panic: %v", r)
			debug.PrintStack()
			os.Exit(2)
		}
	}()
	log.Printf("[КЛИЕНТ] %s %s/%s CPU=%d", runtime.Version(), runtime.GOOS, runtime.GOARCH, runtime.NumCPU())

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Сигналы
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		select {
		case s := <-sig:
			log.Printf("[КЛИЕНТ] Сигнал %v, завершаю...", s)
			cancel()
		case <-ctx.Done():
			return
		}
		select {
		case s := <-sig:
			log.Printf("[КЛИЕНТ] Повторный %v, принудительный выход", s)
			os.Exit(1)
		case <-ctx.Done():
		}
	}()

	var pauseFlag int32

	// STDIN для PAUSE/RESUME/STOP и CAPTCHA_RESULT
	safeGo("stdin", func() {
		scanner := bufio.NewScanner(os.Stdin)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if !strings.Contains(line, "error:tunnel stopped") {
				log.Printf("[STDIN] %s", line)
			}
			switch {
			case line == "PAUSE":
				atomic.StoreInt32(&pauseFlag, 1)
			case line == "RESUME":
				atomic.StoreInt32(&pauseFlag, 0)
			case line == "STOP":
				cancel()
				return
			case strings.HasPrefix(line, "CAPTCHA_RESULT|"):
				result := strings.TrimPrefix(line, "CAPTCHA_RESULT|")
				drainCaptchaResult()
				CaptchaResultChan <- result
				log.Printf("[КАПЧА] Результат от Kotlin записан в канал")
			}
		}
	})

	ppid := os.Getppid()
	if runtime.GOOS != "android" {
		go func() {
			for {
				time.Sleep(2 * time.Second)
				if os.Getppid() != ppid {
					os.Exit(0)
				}
			}
		}()
	}

	host := flag.String("turn", "", "переопределить IP TURN")
	port := flag.String("port", "", "переопределить порт TURN")
	listen := flag.String("listen", "127.0.0.1:9000", "локальный адрес")
	vkHash := flag.String("vk", "", "хеши VK-звонков (через запятую)")
	peerAddr := flag.String("peer", "", "адрес:порт VPS сервера")
	numW := flag.Int("n", 24, "количество воркеров (кратно 12)")

	deviceID := flag.String("device-id", "unknown", "уникальный ID устройства")
	connPassword := flag.String("password", "", "пароль подключения")
	captchaMode := flag.String("captcha-mode", "auto", "режим обхода капчи (auto/wv/rjs/manual)")
	vkAuthMode := flag.String("vk-auth-mode", "vkcalls", "режим VK TURN-кредов (teams/vkcalls/legacy)")
	teamsCache := flag.String("teams-cache", "", "каталог для кэша VK Teams-кредов (файл teams_creds.json, 0600)")
	vkAccessToken := flag.String("vk-access-token", "", "токен аккаунта VK для запасного режима (vk-account)")
	adaptiveRelays := flag.Bool("adaptive-relays", false, "opt-in conservative UDP relay quality scheduling")
	fingerprint := flag.String("fingerprint", "chrome", "браузерный фингерпринт (chrome, safari, ios, android, firefox)")
	clientIdsFlag := flag.String("client-ids", "", "ID клиентов VK через запятую")
	sysDnsFlag := flag.String("sys-dns", "", "DNS оператора с Android (через запятую)")

	flag.Parse()
	setAndroidSysDNSServers(*sysDnsFlag)
	setupGlobalResolver()
	activeCaptchaMode := setCaptchaMode(*captchaMode)
	activeVKAuthMode := setVKAuthMode(*vkAuthMode)
	setTeamsStoreDir(*teamsCache)
	setVKUserAccessToken(*vkAccessToken)
	if hasVKUserAccessToken() {
		log.Printf("[КЛИЕНТ] VK account token loaded (%d chars)", len(getVKUserAccessToken()))
	}

	cleanPeerAddr := strings.TrimSpace(*peerAddr)
	if *peerAddr == "" {
		log.Fatal("[КЛИЕНТ] Нужен -peer")
	}

	// В режиме teams ссылка на звонок не нужна: группы различаются по
	// плейсхолдеру, креды выдаёт VK Teams.
	if activeVKAuthMode == vkAuthModeTeams {
		if strings.TrimSpace(*vkHash) == "" {
			*vkHash = vkTeamsLinkPlaceholder
		}
	} else if strings.TrimSpace(*vkHash) == "" {
		log.Fatal("[КЛИЕНТ] Нужен -vk (хеш VK-звонка)")
	}

	var err error
	var peer *net.UDPAddr
	for i := 0; i < 15; i++ {
		peer, err = net.ResolveUDPAddr("udp", cleanPeerAddr)
		if err == nil {
			break
		}
		time.Sleep(1 * time.Second)
	}
	if err != nil {
		log.Fatalf("[КЛИЕНТ] Ошибка разбора пира: %v", err)
	}

	if *fingerprint != "" {
		SetActiveFingerprint(*fingerprint)
	}
	if *clientIdsFlag != "" {
		SetActiveClientIds(*clientIdsFlag)
	}

	hashes := ParseHashes(*vkHash)
	if len(hashes) == 0 {
		log.Fatal("[КЛИЕНТ] Нет хешей VK")
	}
	// Запасной режим (аккаунт VK): каждый звонок аккаунта выдаёт до 15 разных
	// наборов TURN-кредов, воркеры берут следующий набор при квоте 486. Звонков
	// сколько слотов, поэтому основной VPN набирает тех же 63 воркеров, что
	// и на VK Teams, а не 27 на одном звонке.
	if vkAccountGrantsEnabled() {
		accountGrants = newAccountGrantBrokers(hashes, fetchLiveAccountGrant)
		log.Printf("[КЛИЕНТ] Режим аккаунта VK: звонков %d, до %d наборов TURN из каждого", len(hashes), maxAccountGrants)
	}

	if *connPassword == "" {
		log.Fatal("[КЛИЕНТ] Нужен -password: WRAP ключ теперь выводится из пароля подключения")
	}

	// WRAP key
	wrapKey, err := deriveWrapKey(*connPassword)
	if err != nil {
		log.Fatalf("[КЛИЕНТ] WRAP key derive: %v", err)
	}

	// Лимит воркеров
	maxWorkers := 108
	if *numW > maxWorkers {
		*numW = maxWorkers
	}
	if *numW < workersPerGroup {
		*numW = workersPerGroup
	}
	*numW = (*numW / workersPerGroup) * workersPerGroup
	// Legacy (авто/ручная капча) — запасной режим: одна группа, без шторма капчи.
	if activeVKAuthMode == "legacy" && *numW > workersPerGroup {
		log.Printf("[КЛИЕНТ] Legacy/captcha: лимит воркеров %d → %d", *numW, workersPerGroup)
		*numW = workersPerGroup
	}

	tp := &TurnParams{
		Host:    *host,
		Port:    *port,
		Hashes:  hashes,
		WrapKey: wrapKey,
	}

	// Слушаем локально с ожиданием (если старый процесс еще не убит Parent Watcher'ом)
	var localConn net.PacketConn
	actualListenAddr := *listen
	for i := 0; i < 5; i++ {
		localConn, err = net.ListenPacket("udp", actualListenAddr)
		if err == nil {
			break
		}
		log.Printf("[ОЖИДАНИЕ] Порт %s занят (возможно, старый процесс завершается). Жду... (%d/5)", actualListenAddr, i+1)
		time.Sleep(1 * time.Second)
	}

	if err != nil {
		log.Printf("[АВТО-ПОРТ] Порт %s всё ещё занят. Пробую случайный динамический порт...", actualListenAddr)
		actualListenAddr = "127.0.0.1:0"
		localConn, err = net.ListenPacket("udp", actualListenAddr)
		if err != nil {
			log.Fatalf("[ФАТАЛ] Ошибка бинда динамического порта: %v", err)
		}
	}
	if uc, ok := localConn.(*net.UDPConn); ok {
		_ = uc.SetReadBuffer(socketBufSize)
		_ = uc.SetWriteBuffer(socketBufSize)
	}
	stopLocalConn := context.AfterFunc(ctx, func() { _ = localConn.Close() })
	defer stopLocalConn()

	_, localPort, _ := net.SplitHostPort(localConn.LocalAddr().String())
	if localPort == "" {
		localPort = "9000"
	}

	numGroups := *numW / workersPerGroup

	wrapStatus := "OFF"
	if len(wrapKey) == wrapKeyLen {
		wrapStatus = "ON (password HKDF + RTP AEAD)"
	}

	captchaStatus := "AUTO: WBV Auto -> Manual WBV"
	switch activeCaptchaMode {
	case "manual":
		captchaStatus = "Manual WBV only"
	case "wv":
		captchaStatus = "WBV selected in Android"
	case "rjs":
		captchaStatus = "RJS Go v2 with WBV Auto fallback"
	case "rjs-only":
		captchaStatus = "RJS Go v2 only (no WebView)"
	}

	log.Println("[КЛИЕНТ] ═══════════════════════════════════════")
	log.Printf("[КЛИЕНТ] VK Creds: Client IDs: %s", GetActiveClientIdsString())
	log.Printf("[КЛИЕНТ] TLS: %s fingerprint", GetActiveFingerprint())
	log.Printf("[КЛИЕНТ] Воркеров: %d (групп: %d, по %d)", *numW, numGroups, workersPerGroup)
	log.Printf("[КЛИЕНТ] Хешей: %d", len(hashes))
	log.Printf("[КЛИЕНТ] Слушаю: %s | Пир: %s", *listen, cleanPeerAddr)
	log.Printf("[КЛИЕНТ] Протокол: UDP")
	log.Printf("[КЛИЕНТ] WRAP: %s", wrapStatus)
	log.Printf("[WRAP] Ключ выведен из пароля, режим RTP AEAD активен")
	if strings.HasPrefix(*deviceID, "boot:pay:") {
		log.Print("[КЛИЕНТ] Временный доступ для оплаты")
	} else {
		log.Printf("[КЛИЕНТ] Device ID: %s", *deviceID)
	}
	log.Printf("[КЛИЕНТ] VK Auth: %s", activeVKAuthMode)
	log.Printf("[КЛИЕНТ] Captcha: %s", captchaStatus)
	log.Println("[КЛИЕНТ] ═══════════════════════════════════════")

	stats := NewStats()
	// Общий лимит одновременных Allocate/живых выделений и резервные воркеры:
	// группа с квотой TURN не держит слот, её добирают резервные на других серверах.
	if (activeVKAuthMode == vkAuthModeTeams || vkAccountGrantsEnabled()) && runtime.GOARCH != "arm" && numGroups > 1 {
		stats.turnLimit = newTurnCapacity(*numW)
		stats.turnSparesReady = make(chan struct{})
	}
	var shutdownOnce sync.Once
	shutdownCh := make(chan struct{})
	go func() {
		<-ctx.Done()
		shutdownOnce.Do(func() { close(shutdownCh) })
	}()
	go stats.RunLoop(shutdownCh, *numW, numGroups)

	disp := NewDispatcher(ctx, localConn, stats)
	if *adaptiveRelays {
		disp.EnableAdaptiveRelays()
	}
	defer disp.Shutdown()

	configCh := make(chan string, 1)
	configDone := make(chan struct{})
	go func() {
		defer close(configDone)
		select {
		case rawConf, ok := <-configCh:
			if !ok || rawConf == "" {
				return
			}
			finalConf := rawConf
			if !strings.Contains(finalConf, "MTU =") {
				lines := strings.Split(finalConf, "\n")
				var newLines []string
				for _, line := range lines {
					newLines = append(newLines, line)
					if strings.TrimSpace(line) == "[Interface]" {
						newLines = append(newLines, "MTU = 1200")
					}
				}
				finalConf = strings.Join(newLines, "\n")
			}
			// Приватный ключ в stdout не выводим: журнал читается на экране и
			// копируется. Сам конфиг лежит в wg-turn.conf (0600).
			fmt.Println()
			fmt.Println("╔══════════════ WireGuard Конфиг ══════════════╗")
			for _, line := range strings.Split(finalConf, "\n") {
				fmt.Printf("║ %-44s ║\n", maskConfigSecret(line))
			}
			fmt.Println("╚══════════════════════════════════════════════╝")
			if err := os.WriteFile("wg-turn.conf", []byte(finalConf+"\n"), 0600); err != nil {
				log.Printf("[КОНФИГ] Ошибка сохранения: %v", err)
			} else {
				log.Println("[КОНФИГ] Сохранён в wg-turn.conf")
			}
		case <-ctx.Done():
		}
	}()

	var wg sync.WaitGroup
	workerIDCounter := 1

	// Каскад групп (как proxy-turn-vk-android): первая группа → WG за ~5 с,
	// следующие стартуют после успешных кредов предыдущей (меньше параллельных капч VK).
	var groupGate chan struct{}
	firstGate := make(chan struct{})
	close(firstGate)
	groupGate = firstGate
	hashCount := len(hashes)
	if hashCount < 1 {
		hashCount = 1
	}

	for g := 0; g < numGroups; g++ {
		ids := make([]int, workersPerGroup)
		for i := range ids {
			ids[i] = workerIDCounter
			workerIDCounter++
		}
		if stats.turnLimit != nil {
			// Резервные кандидаты берут набор параметров этой же группы.
			for spare := range spareTURNWorkersForGroup(g, numGroups, workersPerGroup, hashCount) {
				ids = append(ids, *numW+g*maxSpareTurnWorkersPerGroup+spare+1)
			}
		}

		gID := g + 1
		// Конфиг запрашивает каждая группа, не только первая. Если TURN первого
		// хеша не доносит GETCONF до Улья, следующие группы с живым DTLS забирают
		// его сами. Иначе воркеры есть, а туннель без конфига.
		cc := configCh

		waitReady := groupGate
		var signalNext chan struct{}
		if g < numGroups-1 {
			signalNext = make(chan struct{})
			groupGate = signalNext
		} else {
			signalNext = stats.turnSparesReady
		}

		startHashIndex := g % hashCount
		wg.Add(1)
		isFirstGroup := true
		configChan := cc
		workerIds := ids
		hashIdx := startHashIndex
		wait := waitReady
		signal := signalNext
		safeGo("worker-group", func() {
			defer wg.Done()
			WorkerGroup(ctx, gID, hashIdx, tp, peer, disp, localPort,
				isFirstGroup, configChan, workerIds, &pauseFlag, *deviceID, *connPassword, stats, wait, signal)
		})
	}

	wg.Wait()
	if activeVKAuthMode == vkAuthModeTeams {
		// Креды, на которых ни один воркер не поднялся, не переиспользуем.
		dropPendingTeamsStored()
	}
	var configCloseOnce sync.Once
	configCloseOnce.Do(func() { safeCloseStringChan(configCh) })
	<-configDone
	log.Println("[КЛИЕНТ] Все воркеры завершены")
}
