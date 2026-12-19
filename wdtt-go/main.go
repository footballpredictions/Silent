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
	"path/filepath"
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
	// Без буфера stdout — Electron сразу видит [КОНФИГ] / Success (иначе десятки секунд).
	log.SetOutput(&flushWriter{w: os.Stdout})
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
}

type flushWriter struct{ w *os.File }

func (f *flushWriter) Write(p []byte) (int, error) {
	n, err := f.w.Write(p)
	_ = f.w.Sync()
	return n, err
}

func normalizeCaptchaMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "auto", "rjs", "wv", "manual":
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
	case "teams":
		return vkAuthModeTeams
	case "vk-account":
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

	setupGlobalResolver()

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
	go func() {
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
	}()

	ppid := os.Getppid()
	go func() {
		for {
			time.Sleep(2 * time.Second)
			if os.Getppid() != ppid {
				os.Exit(0)
			}
		}
	}()

	host := flag.String("turn", "", "переопределить IP TURN")
	port := flag.String("port", "", "переопределить порт TURN")
	listen := flag.String("listen", "127.0.0.1:9000", "локальный адрес")
	vkHash := flag.String("vk", "", "хеши VK-звонков (через запятую)")
	peerAddr := flag.String("peer", "", "адрес:порт VPS сервера")
	numW := flag.Int("n", 24, "воркеров на старте (кратно 9)")
	targetN := flag.Int("target-n", 0, "целевое число воркеров в этой сессии (0 = как -n)")
	rampFirst := flag.Duration("ramp-first", defaultRampFirstDelay, "пауза перед 2-й группой")
	rampNext := flag.Duration("ramp-next", defaultRampNextDelay, "пауза между последующими группами")

	deviceID := flag.String("device-id", "unknown", "уникальный ID устройства")
	connPassword := flag.String("password", "", "пароль подключения")
	captchaMode := flag.String("captcha-mode", "auto", "режим обхода капчи (auto/wv/rjs/manual)")
	vkAuthMode := flag.String("vk-auth-mode", "vkcalls", "режим VK TURN-кредов (vkcalls/legacy)")
	fingerprint := flag.String("fingerprint", "chrome", "браузерный фингерпринт (chrome, safari, ios, android, firefox)")
	clientIdsFlag := flag.String("client-ids", "", "ID клиентов VK через запятую")
	sysDnsFlag := flag.String("sys-dns", "", "DNS системы (через запятую, Windows)")

	flag.Parse()
	activeCaptchaMode := setCaptchaMode(*captchaMode)
	activeVKAuthMode := setVKAuthMode(*vkAuthMode)
	setSysDNSServers(*sysDnsFlag)
	log.Printf("[КЛИЕНТ] captcha-mode=%s vk-auth-mode=%s", activeCaptchaMode, activeVKAuthMode)
	logLanProtectBanner()

	if *peerAddr == "" || *vkHash == "" {
		log.Fatal("[КЛИЕНТ] Нужны -peer и -vk")
	}

	cleanPeerAddr := strings.TrimSpace(*peerAddr)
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
	if dir, err := os.UserCacheDir(); err == nil {
		setTeamsStoreDir(filepath.Join(dir, "silent-vpn", "teams"))
	}
	if vkAccountGrantsEnabled() {
		accountGrants = newAccountGrantBrokers(hashes, fetchLiveAccountGrant)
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
	if *numW < 1 {
		*numW = 1
	}
	// Канал входа меньше группы из 9: не добираем до 9, открываемся на запрошенном числе.
	shortChannel := *numW < workersPerGroup
	if !shortChannel {
		*numW = (*numW / workersPerGroup) * workersPerGroup
	}
	// Legacy: boot максимум 1 группа (без параллельного шторма капчи).
	// Рамп через -target-n разрешён — следующие группы по эстафете после успеха первой.
	if activeVKAuthMode == "legacy" && *numW > workersPerGroup {
		log.Printf("[КЛИЕНТ] Legacy/captcha: boot n %d → %d (рамп по target-n)", *numW, workersPerGroup)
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
	log.Printf("[КЛИЕНТ] UDP listen OK %s", localConn.LocalAddr().String())
	_ = os.Stdout.Sync()
	stopLocalConn := context.AfterFunc(ctx, func() { _ = localConn.Close() })
	defer stopLocalConn()

	_, localPort, _ := net.SplitHostPort(localConn.LocalAddr().String())
	if localPort == "" {
		localPort = "9000"
	}

	targetWorkers := *numW
	if *targetN > *numW {
		targetWorkers = *targetN
	}
	if targetWorkers > maxWorkers {
		targetWorkers = maxWorkers
	}
	if !shortChannel {
		if targetWorkers < workersPerGroup {
			targetWorkers = workersPerGroup
		}
		targetWorkers = (targetWorkers / workersPerGroup) * workersPerGroup
		if *numW < workersPerGroup {
			*numW = workersPerGroup
		}
	}
	perGroup := workersPerGroup
	if shortChannel {
		perGroup = *numW
	}
	bootGroups := (*numW + perGroup - 1) / perGroup
	numGroups := (targetWorkers + perGroup - 1) / perGroup
	rampEnabled := *targetN > *numW && numGroups > bootGroups
	var ramp *rampScheduler
	if rampEnabled {
		rampDelays := numGroups - bootGroups - 1
		ramp = newRampScheduler(ctx, rampDelays, bootGroups, *rampFirst, *rampNext)
	}

	wrapStatus := "OFF"
	if len(wrapKey) == wrapKeyLen {
		wrapStatus = "ON (password HKDF + RTP AEAD)"
	}

	captchaStatus := "AUTO: Go v2 x2 -> WBV Auto x2 -> Go v2 x1 -> Manual WBV"
	switch activeCaptchaMode {
	case "wv":
		captchaStatus = "WBV selected in Android"
	case "rjs":
		captchaStatus = "RJS Go v2 with WBV Auto fallback"
	}

	log.Println("[КЛИЕНТ] ═══════════════════════════════════════")
	log.Printf("[КЛИЕНТ] VK Creds: Client IDs: %s", GetActiveClientIdsString())
	log.Printf("[КЛИЕНТ] TLS: %s fingerprint", GetActiveFingerprint())
	if rampEnabled {
		log.Printf("[КЛИЕНТ] Воркеров: %d → %d (boot групп: %d, всего групп: %d, рамп %v / %v)", *numW, targetWorkers, bootGroups, numGroups, *rampFirst, *rampNext)
	} else {
		log.Printf("[КЛИЕНТ] Воркеров: %d (групп: %d, по %d)", targetWorkers, numGroups, perGroup)
	}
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
	log.Printf("[КЛИЕНТ] Captcha: %s", captchaStatus)
	log.Println("[КЛИЕНТ] ═══════════════════════════════════════")

	stats := NewStats()
	shutdownCh := make(chan struct{})
	go func() {
		<-ctx.Done()
		close(shutdownCh)
	}()
	go stats.RunLoop(shutdownCh)

	disp := NewDispatcher(ctx, localConn, stats)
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
			finalConf = normalizeWgConfLines(finalConf)
			fmt.Println()
			fmt.Println("╔══════════════ WireGuard Конфиг ══════════════╗")
			for _, line := range strings.Split(finalConf, "\n") {
				fmt.Printf("║ %-44s ║\n", line)
			}
			fmt.Println("╚══════════════════════════════════════════════╝")
			if err := os.WriteFile("wg-turn.conf", []byte(finalConf+"\n"), 0600); err != nil {
				log.Printf("[КОНФИГ] Ошибка сохранения: %v", err)
			} else {
				log.Println("[КОНФИГ] Сохранён в wg-turn.conf")
				// Сразу в pipe Electron — иначе буфер stdout держит строку десятки секунд.
				_ = os.Stdout.Sync()
			}
		case <-ctx.Done():
		}
	}()

	var wg sync.WaitGroup
	workerIDCounter := 1

	// Boot: волны по числу хешей (параллельно разные TURN), не строгий каскад 1→2→…
	// Группа сразу после boot (g==bootGroups) ждёт bootDone; дальше — рамп как раньше.
	hashCount := len(hashes)
	if hashCount < 1 {
		hashCount = 1
	}
	waveSize := hashCount
	if waveSize > bootGroups {
		waveSize = bootGroups
	}
	if waveSize < 1 {
		waveSize = 1
	}

	waveGates := make([]chan struct{}, 0, 4)
	firstWave := make(chan struct{})
	close(firstWave)
	waveGates = append(waveGates, firstWave)
	bootWaveCount := (bootGroups + waveSize - 1) / waveSize
	for w := 1; w < bootWaveCount; w++ {
		waveGates = append(waveGates, make(chan struct{}))
	}
	bootDone := make(chan struct{}) // мост boot → первая post-boot группа
	log.Printf("[КЛИЕНТ] Boot: %d групп волнами по %d (хешей: %d), затем рамп до %d", bootGroups, waveSize, hashCount, targetWorkers)

	for g := 0; g < numGroups; g++ {
		ids := make([]int, perGroup)
		for i := range ids {
			ids[i] = workerIDCounter
			workerIDCounter++
		}

		gID := g + 1
		// Конфиг запрашивает каждая группа, не только первая. Если TURN первого
		// хеша не доносит GETCONF до Улья, следующие группы с живым DTLS забирают
		// его сами. Иначе воркеры есть, а wg-turn.conf так и не появляется.
		cc := chan<- string(configCh)
		if g == 0 {
			log.Printf("[КЛИЕНТ] GETCONF-ALL-GROUPS")
		}

		var waitReady <-chan struct{}
		var signalNext chan struct{}
		if ramp != nil && g > bootGroups {
			waitReady = ramp.waitForGroup(g - bootGroups - 1)
		} else if g == bootGroups && ramp != nil {
			// Первая группа после boot: как раньше ждала cascade от последней boot-группы.
			waitReady = bootDone
		} else if g < bootGroups {
			waveIdx := g / waveSize
			waitReady = waveGates[waveIdx]
			isWaveLeader := (g % waveSize) == 0
			nextWave := waveIdx + 1
			if isWaveLeader && nextWave < len(waveGates) {
				signalNext = waveGates[nextWave]
			} else if isWaveLeader && nextWave >= len(waveGates) {
				// Последняя boot-волна → bootDone (старт post-boot / рамп-цепочки).
				signalNext = bootDone
			}
		} else {
			// Без рампа: продолжаем волнами на все группы.
			waveIdx := g / waveSize
			for len(waveGates) <= waveIdx {
				waveGates = append(waveGates, make(chan struct{}))
			}
			waitReady = waveGates[waveIdx]
			if (g%waveSize) == 0 && waveIdx+1 < (numGroups+waveSize-1)/waveSize {
				for len(waveGates) <= waveIdx+1 {
					waveGates = append(waveGates, make(chan struct{}))
				}
				signalNext = waveGates[waveIdx+1]
			}
		}

		startHashIndex := g % hashCount
		wg.Add(1)
		go func(groupID int, isFirstGroup bool, configChan chan<- string, workerIds []int, hashIdx int,
			wait <-chan struct{}, signal chan<- struct{}, rampSched *rampScheduler) {
			defer wg.Done()
			WorkerGroup(ctx, groupID, hashIdx, tp, peer, disp, localPort,
				isFirstGroup, configChan, workerIds, &pauseFlag, *deviceID, *connPassword, stats, wait, signal, rampSched)
		}(gID, true, cc, ids, startHashIndex, waitReady, signalNext, ramp)
	}

	wg.Wait()
	close(configCh)
	<-configDone
	log.Println("[КЛИЕНТ] Все воркеры завершены")
}

var wgConfKeys = map[string]bool{
	"PrivateKey": true, "Address": true, "DNS": true, "MTU": true,
	"PublicKey": true, "Endpoint": true, "AllowedIPs": true,
	"PersistentKeepalive": true, "PresharedKey": true, "ListenPort": true,
}

// normalizeWgConfLines — Windows wg.exe syncconf требует «Key = value».
func normalizeWgConfLines(conf string) string {
	lines := strings.Split(conf, "\n")
	for i, line := range lines {
		trim := strings.TrimSpace(line)
		eq := strings.Index(trim, "=")
		if eq <= 0 {
			continue
		}
		key := strings.TrimSpace(trim[:eq])
		if !wgConfKeys[key] {
			continue
		}
		val := strings.TrimSpace(trim[eq+1:])
		indent := line[:len(line)-len(strings.TrimLeft(line, " \t"))]
		lines[i] = indent + key + " = " + val
	}
	return strings.Join(lines, "\n")
}
