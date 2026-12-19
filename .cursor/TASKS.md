- [x] 2026-12-17. Перед следующей выкладкой API Улья устранить deadlock PostgreSQL на devices и hive_cells при запуске воркеров. Вынести DDL и одноразовые миграции из штатного старта API и запускать их отдельно перед заменой воркеров. На тестовой БД проверить чистую установку, обновление существующей БД с данными, повтор миграций, старт двух воркеров вместе с фоновыми чтениями и откат при ошибке. Затем выполнить rolling-выкладку через deploy_stable с непрерывным health и сверить PostgreSQL и инциденты. WDTT и DNAT не трогать. Подробности в отчёте аудита от 17 декабря, раздел о взаимных блокировках.
- [x] 2026-12-03. Пересобрать тестовый Android с переданным bootstrap-хешем и установить обновление на подключённый Vivo. Значение проверено в APK.

- [x] 2026-12-03. Установить причину пустых слотов на рабочем Улье. По сохранённой ссылке подтверждены совпадение call_id в аккаунте агента и отказ 960 при гостевой проверке. Из-за этого цикл останавливается перед заполнением слота.

- [x] 2026-12-03. Исправить завершение звонка при неоднозначном ответе VK и ложное переключение Android на капчу при 960/9005. Повторно установить проверенный APK 1.0.176 на Vivo. Сквозная проверка рабочего подключения остаётся открытой.

- [ ] 2026-12-04: Добить набор воркеров без TURN 486. Сейчас дефолт 72 (4×18), на Vivo при 63 была квота Allocate. Вход VK и 5 локальных хешей работают.
- [ ] 2026-12-04: На Vivo проверить: при создании 5 хешей старые 63+ комнаты закрываются, новые хеши живы после выхода владельца; на логине только «Войти» и «Канал готов» + время.
- [x] 2026-12-04: Вход в VK на экране логина, 5 хешей на телефоне (1 bootstrap + 4 основных), VPN без кеша хешей с Улья. Туннель на Vivo поднимается.

- [ ] 2026-12-03: После возврата на VK подтвердить выдачу рабочих VK-хешей для админа и проверить подключение на Vivo. Схема заменена на создание хешей на клиенте; серверный issuer больше не должен их выдавать.

- [x] 2026-12-03: Vivo ОК-пилот после смены сети. Исправлено ложное ожидание капчи VK и восстановлен повтор запросов ОК. После Wi-Fi → LTE журнал показал повтор сетевого запроса и отсутствующей формы, затем 27/27 воркеров и HTTP 200 в проверочном запросе. Обновлённый arm64 APK установлен.

- [x] 2026-12-03: Эксперимент ОК закрыт по указанию владельца. Android, Улей и админка возвращены на VK. Три тестовых слота ОК архивированы перед удалением, пилот на Vivo отключён.

- [x] 2026-12-03: По просьбе владельца свернуть эксперимент VK Calls SDK и WireGuard-пилот. Штатные Android и админка восстановлены, Улей обновлён, реле снято. Тестовый APK 1.0.176 готов.

- [x] 2026-12-03: Подключить Web-клиент Silent VPN Agent 54938618 только к входу агента, выложить на Улей и подтвердить, что VK принимает адрес возврата.

- [x] 2026-12-03: Проверить живой вход владельца для 54938618. VK выдал токен, но отклонил calls.start для данного профиля; прежний токен сохранён.

- [x] 2026-12-02: Добавить ручной приём готового access_token без промежуточного обмена и выложить форму на Улей. Локальная проверка передачи агенту и live-защита API прошли.

- [x] 2026-12-02: Выложить два режима входа агента на Улей и проверить публичную сборку админки и ограничения API на 443/2083. Пользовательская проверка в разделе «Варианты обхода».

- [x] 2026-12-02: Восстановить прежний способ входа через VK Звонки и оставить VK ID вторым способом. Проверены оба сценария, локально.

- [ ] 2026-12-02: VK отклоняет redirect_uri для существующего приложения Silent 54610377. Добавить подтверждённый callback в настройках владельца приложения, затем проверить вход и calls.start. Форма регистрации бизнес-профиля к входу агента не относится.

- [x] 2026-12-02: Заменить устаревший адрес VK ID в live .env, применить деплой и проверить формирование запроса к VK. Новый callback и ответ authorize подтверждены.

- [x] 2026-12-02: Реализовать официальный вход агента через собственный VK ID с callback и проверкой звонков, убрать вставку URL из панели. Локальные тесты и сборка прошли.
- [x] 2026-12-02: Выложить новый вход VK ID агента и админку. Канонический deploy и проверки прошли.
- [ ] 2026-12-02: Ручной вход через новый VK ID, проверка права calls.start и дальнейшая проверка выдачи рабочих хешей.

- [ ] 2026-12-02: После успешной выкладки ручной вход владельца через «Токен агента (VK Звонки)» и проверка live статуса и хешей.

- [x] 2026-12-02: Исправить замену токена агента при «Войти заново»: сохранять его после проверки учётной записи и разрешения звонков. Правка локальная, тесты прошли. Проверка анонимного входа клиентов остаётся отдельной задачей.

- [ ] 2026-12-02: Восстановить выдачу рабочих VK-хешей штатному клиенту. На live у админа 0/4, bootstrap записан, авторизованный выпуск есть, проверка после выхода владельца preview: skip. Требуется подтверждённый разрешённый вход клиента в звонок, ошибки 960/9005.
- [x] 2026-12-02: По уточнению владельца свернуть эксперимент своего TURN. Код снят, тестовое реле отключено, производственный WDTT active с прежним PID.

- [x] 2026-12-02: Локально исправлена диагностика запрета анонимного входа VK в Android и checker, активные хеши при таком ответе не меняются. Go, Android и backend PASS. Тестовый APK 1.0.176 собран и проверен для четырёх ABI.
- [x] 2026-12-02: Удалить эксперимент Сервера 6 из клиента и админки, выложить штатный Улей и выполнить push. В live API пять штатных серверов, deploy и проверка удалённых веток прошли.

- [x] 2026-12-01: iOS 1.0.171 (45) с восстановлением TURN после долгого сна опубликована. b1b1e5ba и ios-testflight-45 отправлены, CI 46727506649 SUCCESS. App Store Connect показывает «Тестируется» для Silent VPN Internal и Silent VPN Beta, заметка сохранена.

- [ ] 2026-12-01: Физический iPhone — проверить сеть после длительной блокировки на iOS TestFlight 1.0.171 (45).

- [x] 2026-12-01: Отменён закрытием эксперимента 2026-12-02 план сравнить скорость Сервера 6 с WireGuard на одном маршруте и в обеих сетях, проверить долгий прогон и смену сети. На Vivo 4G с 63/63 тест внутри туннеля: server6.11 — 0,12 Мбит/с один TCP, 0,68 четыре. Server6.12 — 1,12 Мбит/с один TCP (1 МБ за 7,10 с), 1,25 четыре (частично за 18 с), 63/63 до и после. Go race и повторная USB-установка прошли. Список на 4G HTTP 200 в той же VPN-сети.
  - По указанию владельца 2026-12-01 эксперимент Сервера 6 приостановлен, активна ранее возвращённая server6.14.
  - Speedtest владельца 1,43/0,85 Мбит/с. Контроль TCP на 4G с 1 МБ в каждую сторону: v12 7,056/7,148 с, v13 273568 байт из 1 МБ и отдача без HTTP-ответа за 18 с (откат APK, VPS и кода). С подавлением повторов на VPS (APK v12) 7,730/7,212 с, 478 серверных повторов против 993 на v12. MSS 600 помог скачиванию в двух коротких пробах, отдача нестабильна. Следующая проверка — отделить пропускную способность каждого TURN-канала от ограничений при объединении 63 каналов и сопоставить со штатным транспортом.
  - Изучены mqvpn, Glorytun/MUD, MLVPN, Hysteria, wireguard-go и kcp-go. Прототип TCP affinity не дал выигрыша (1,46 против 0,94 Мбит/с в четырёх потоках, Android подключился к Wi-Fi в ходе серии). Откат исходников и временной конфигурации VPS. На Wi-Fi ограничение подачи HTTP-данных 2 и 4 Мбит/с не ускорило загрузку 1 МБ. Отчёт android/research/2026-12-01-server6-throughput.md.
  - Сравнен рабочий код android/app/wdtt-go/session.go и backend/wdtt-src/server.go. В server6.14 целый IP-пакет до 1380 байт занимает одну запись DTLS, порядок и восстановление прежние, старые версии согласуют свой размер. Vivo на Wi-Fi с 63/63: доля 3468 против 6842 записей за аналогичную серию, медиана 1,44 против 1,36 Мбит/с. Вариант без восстановления (server6.15) замедлил TCP до 0,25 Мбит/с при скачивании и таймаута отдачи. Возвращены server6.14 и совместимый бинарь на тестовом VPS, слоты 1–5 не менялись.
  - Каталог VK Calls на GitHub сохранён. На 4G (сеть 216) HTTPS 1 МБ x3: WDTT Сервер 4 5,30/3,66 Мбит/с, Server6.14 1,15/1,13 при 63/63. Разные Cloudflare PoP EWR/HEL. Частный замер до VPS через Server6.14 1,17/1,19. Один постоянно пропавший пакет в общем восстановлении задерживал пакет другого потока 210–211 мс в 5/5 локальных прогонов. Открыты контролируемый замер общего фиксированного назначения, тест TURN/DTLS отдельно от TUN и независимое восстановление потоков.
  - Прототип независимых окон восстановления через один локальный TURN/DTLS. При потере TCP-пакета другого потока ожидание 77,7–78,8 мс против менее 1 мс. В обоих вариантах повреждённый поток восстановлен по порядку, 25/25 прогонов. На Vivo остаётся server6.14, ускорение на мобильной сети не подтверждено.
  - Реальный server6.16 с 4 окнами прошёл локальную проверку независимых потоков. На одном Vivo, 4G №216, 63/63 и одном VPS получил 0,57/0,63 Мбит/с против 1,12/1,10 у .14. Откат исходников, Android APK и тестового VPS подтверждён. После возврата .14 работают 63/63, HTTP 200 для передачи 1 МБ в обе стороны и загрузки списка маршрутов. Проверка пропускной способности TURN отдельно от восстановления остаётся открытой.

- [x] 2026-12-01: Проверить на Vivo получение списка российских сервисов при неизменных TUN и TURN. В server6.9 получен unified schema 1 (2074 DIRECT, 910 exact, 6 VPN) по Wi-Fi, интерфейс показал «Список получен». Процессы и номер Android VPN-сети совпали до и после запроса.

- [x] 2026-12-01: Убрать параллельные запросы VK в Сервере 6. Установлен общий интервал штатного клиента, двухминутная пауза сохраняется в настройках тестового APK. Go-тесты паузы и интервала пройдены. На холодном старте server6.11 на 4G поднялись 63/63 без нового vk_flood. Flood на реальном API намеренно не вызывался.

- [x] 2026-12-01: Подключить в отдельной сборке Сервера 6 исключения сайтов и приложений и исправить вылет при переключении российских сервисов. В v6 чтение закрытого потока маршрутизатора больше не завершает процесс Android. В v7 включение, выключение и загрузка политики используют существующий маршрутизатор.

- [x] 2026-12-01: Подтвердить реальный VK TURN на Vivo и в Улье. Зафиксированы 63/63, серверный онлайн 1/1, egress Сервера 6, HTTP 200 музея на 4G. Карточка получает данные службы без WG/cell-agent, показывает тестовый статус, TURN, MTU 1380 и сбросы в очередях.

- [x] 2026-12-01: Запустить экспериментальный IPv4 TUN/DTLS на отдельном VPS и собрать Android ARM64 APK 1.0.176-server6. Проверены выдача доступа только для is_admin на сервере, закреплённый сертификат, отказ с неверным токеном на публичном UDP, состав и подпись APK. Эффективность на операторской сети и скорость VK TURN ожидают живого теста.

- [x] 2026-12-01: Зарегистрировать «Сервер 6» в админке Улья, исключить его из штатных списков, резерва API и распределения WDTT. Проверено в рабочем API, включая повторное чтение после синхронизации флагов.

- [x] 2026-11-19: AgentUI+controls+counters/tokenreuse/feedbackfix pushed backend/mainf66c069b,15files,remoteverified, stagedBOM/CRLF/diffcheckPASS. PriorWIP preserved; no serverrestart/newrelease.
- [x] 2026-11-23: Выложить проверенные исправления старого экрана «Улей» после отдельной команды. Реализация и локальные проверки завершены.

- [x] 2026-11-23: После одобрения владельцем макета внедрить компактный «Улей» и исправить жизненный цикл проверок, независимую загрузку разделов и достоверность сводки. Макет и воспроизведение уже готовы.

- [x] 2026-11-23: Push backend/main 2a141e42 with VK error recovery and four reserved hashes in the first VPN config. Remote commit verified.

- [x] 2026-11-23: Выдать четыре проверенных VK-хеша с первым VPN-конфигом одной транзакцией. Проверено на API и временных таблицах PostgreSQL, выложено на сервер.

- [x] 2026-11-23: Обработать ошибку VK 10 и выдавать новый VPN-конфиг с серверным хешем. Резерв из четырёх проверенных ссылок развёрнут и автоматически пополняется. При пустом резерве API сообщает, что хеши готовятся.

- [x] 2026-11-22: Push backend/main aa79e18c with dashboard, manual hash search, checker and VK issuer exit. Remote commit verified.

- [x] 2026-11-22: Включить выход агента для всех новых хешей после успешной проверки VPN владельцем. Выйти из 41 накопившегося звонка, проверить все ссылки и нулевой список активных. 33 выданных хеша сохранены без изменений.


- [x] 2026-11-21: Проверить VPN после перерегистрации владельцем тестового аккаунта. Пилот выдачи VK с выходом участника уже развёрнут только для него. На временной комнате подтверждены исчезновение из «Активных» и свежая проверка ссылки после выхода.

- [x] 2026-11-19: UserunclearUI/1hashfeedbackresolvedanddeployed: explicitgreenmainРаботает+queueempty; cumulativecheckerperprobestats+liveprogress/history196actualchecks(4VKlimits),attemptscopeindetails; persistenttokenacrossbatches+adaptivepacing/noVKpausebypass;13runtime+16integration+5split+9liveness+5permissionPASS; PGguardcanaryPASS/health0.047/WDTTPID778zero restarts. Realproviderpauseuntil21:28MSKremains; nofullcoverageclaim/newpush.

- [x] 2026-11-19: Separateissuer/checkeradmincontrolsandobservedstatusUI deployed /bypass; individualenable/stop/run, live5sstatus, Moscowtime/providerpausecountdown, stale/error/offline. Independentflags/legacycompat/durableheartbeat;12DB/API+13healing+5split+8liveness+5permissionPASS; desktop/mobile/controls/offlineQA PASS; canonicaldeploy32preflights42sourcehealth0.040s/WDTTPID778zero restarts. ThisNEWUI source notpushed(noexplicitrequestfornewscope).

- [x] 2026-11-19: Answercheckerobservability withactualserverstatus andexistingadmin /bypass ->Liveness location;18:08MSK checkeronVKfloodbackoffuntil18:23MSK,issuerOK. CurrentUIgreenlabelnotheartbeat/stale15mincopy acknowledged; no UIchangesrequested/performed.

- [x] 2026-11-19: Physical router installation acceptance confirmed by user after CRLF fix. Current OpenWrt/landing commits verified already pushed; no further push needed for completed fixes.

- [x] 2026-11-19: Router VERSION mismatch actual172archive CRLF reproducedLinuxRED4->GREEN6, strictwrongversionstillrejected; consumer compatibility + canonicalpacker VERSION/buildid normalized. OpenWrt2ca8c57+landing0abe55d pushed, Pages44548983038SUCCESS, bothLIVE8979bytes SHA d41683f8... exact. Actualrouterreinstall acceptance pending; archive172unchanged.

- [x] 2026-11-19: All current source fixes pushed (backend62e1663a / Android388f479b / PC9b22c43 / OpenWrtcab2fd6 / landing5876486). Android1.0.175 SIGNED built/published GitHub+OTA+Pages;377tests/pins/signing/full2downloadsPASS. PC sourceONLY per user, no release.

- [x] 2026-11-19: Live router installer fallback published, bothaliases8713bytes/sourceSHAverified; GitHubblocked -> verified2083/API mirror. Routerpackage remains172, no physical router execution; panelupdate sourcefix pushed for next package.

- [x] 2026-11-19: Separate continuous checker + DB dead-slot queue/issuer30s deployed;13integration+5split+8liveness+5permissionPASS;3livebatches24alive/0errors, PGleasescanaryPASS, pool5680unchanged/WDTT778zero restarts. No full5680 acceptance claim.

- [x] 2026-11-19: VK hash monitor full-cycle audit + safe fixes deployed;10DBintegration +8liveness +5permission testsPASS; first realcycle8alive, never_checked2460->2452, pool5680unchanged, WDTT778/0. Coverage ~8days remains; not allhashes verified. No newpush.

- [x] 2026-11-19: VK permission-test call leak fixed/deployed; only fresh unpublished probes closed. User example is active third slot; old23working calls not ended (forceFinish invalidates joinhash). SDK participant leave unavailable in current HTTP creator; do not claim all23closed.

- [ ] 2026-11-19: VKagent23groupcalls — inspect leave/join/create lifecycle andaccountstate, distinguishactiveparticipation/history, preserveworkinghashes. Masscheckartifactsready/linked; routerfallbacksourceunpublishedpendingpushauthorization.

- [ ] 2026-11-19: Masscheck Android/PC VKcode10/groupabort + Androidfirststart + OpenWrtinstall/updateGHtimeout. TypederrorRED→focusedGREENbothbranches; remainingtests/fixes in .playwright-mcp/masscheck-20261119.md. No newpush/releaseyet.

- [x] 2026-11-19: RU backend push выполнен: main02502539ce4b3bd8710b6cf5d56dccfad843c580,7целевыхфайлов,remoteHEADverified; прежнийWIPсохранён.

- [x] 2026-11-19: RU backend coverage deployed145→950 DIRECT, currentVPN4pda.to preserved after CAS detected concurrenteditorchange. Selectedcanonicaldeploy2modules+atomicDBsave/backup, root38sourcechecks/32preflights/health/kick0 and hive+all4cellAPI exactrevision3886bace… PASS. New7+policy5+catalog16+profile7tests PASS; noWDTTrestart/backendpush.
- [ ] 2026-11-19: Проверить исходный отказ конкретного российского .ru сайта: сервер ещё ДО исправления покрывал ru/su/рф. Asyncназваниехоста запрошено, ответа нет. 950правил устраняют доказанные пропуски вне этих зон, но не доказывают исправление DNS/DoH/directpath или GeoIP на устройствах. Нужен адрес реального сбоя.

- [x] 2026-11-19: Android174 — описание и заголовок GitHub Release приведены к общему краткому стилю; readback PASS, APK сохранён.

- [x] 2026-11-19: Desktop175 полностью опубликован: Windows/Linux локально, Mac Intel+arm64 CI44496456407 SUCCESS; source f78c69b + tooling00951af pushed; GitHub4установщика, OTA4слота, landing3b49fe3/Pages44498781381 SUCCESS. 8полныхHTTPскачиваний/SHA + APIстарых/текущихверсий + прежниессылки PASS; сервер/VPN не перезапускались. По замечанию пользователя удалены2служебныхвложения, title/body приведены к прежнему стилю. Будущие версии строго+1 по своейлинейке, без служебныхassets.

- [x] 2026-11-19: Получена диагностика19c: 58/63, остальные5вDTLS; запуск/Allocate/GETCONFнеочередь. Воспроизведён stuck retry на одном TURN UDP при рабочем запасном. Исправлены Go group/session: повтор выбирает следующий выданный UDP endpoint, worker ID/первыйвыбор/30сdeadline/лимитысохранены. РеальныеTURN/DTLS plain+WRAP RED→GREEN, настоящий30сchildtimeout/recoveryPASS, Go+vetPASS, Linux/macOScompilePASS, Node232PASS/1SKIP. Готова19d с rebuilt native/pin/ASAR QA, без остановки текущегоVPN/push/deploy.
- [ ] 2026-11-19: Проверить19d на пользовательской сети: набор63 вместо длительных58, [Workers] DTLS→0, отсутствие новых сбоев и скорость. Причина конкретных потерянныхDTLSпутей ещё не установлена; изменение устраняет повтор одного адреса, не обещать установленное время готовности.

- [ ] 2026-11-19: Desktop медленный хвост52→63. Пользователь19b: ошибокнет, все7VKкредовза24с, но54воркерачерез187с. Причинанеустановлена (TURN/DTLS retries скрывались). Готова диагностическая19c со сводкой [Workers], параметрыVPN/nativeнеизменны. Нуженодинзапуск19c/строка[Workers]; asyncвопросотправлен, текущий19bнеостанавливали. Node232PASS/1SKIP, Electron9PASS, package/pinsPASS.
- [x] 2026-11-19: Пользователь подтвердил отсутствие API-ошибок в19b и работу VPN; дальнейший запрос — медленный набор оставшихся воркеров.

- [x] 2026-11-19: Пользователь подтвердил работу сборки19ноября; лог: один adapter, DNS5→13IPs, один прогрев. Остаточная строка API×10 — промежуточные public-попытки, при успешном logical API тоже оставляли красную ошибку. Исправлены классификация/метка Public timeout; финальные сбои API не скрыты, hop diagnostics сохранены. Node229PASS/1SKIP, Electron39PASS, ASAR/pins PASS. Готова отдельная тестовая19b: pc/build-desktop-fix-20261119b/win-unpacked. Без остановки текущего VPN/push/deploy.
- [ ] 2026-11-19: Проверить журнал сборки19b после полного выхода из19: успешный API не оставляет intermediate public error, настоящие финальные отказы отображаются. Скорость требует отдельного стабильного замера; маленькая1MiB проба VPN3.2 vs physical22.37Mbps включает setup и не устанавливает причину/устойчивую скорость.

- [x] 2026-11-19: По логу исправленной desktop-сборки воспроизведены/исправлены две гонки: двойная установка адаптера во время policy ACK и ожидание заблокированного public GET после готовности WG. Проверены отмена/владение guard/ошибка policy; Node225PASS/1SKIP, Electron30PASS, ASAR/native integrity PASS. Новая тестовая Windows-сборка pc/build-desktop-fix-20261119/win-unpacked. Без остановки текущего VPN/серверов/push/deploy.
- [ ] 2026-11-19: Физически проверить сборку19ноября вместо18ноября: один Creating adapter, готовность API/ConfigSync, скорость и отмена/повтор подключения. Туннельный API сейчас отвечает200, прямой publiccell1 TCP недоступен; уменьшение задержки/скорости после нового старта ещё не измерено.

- [x] 2026-11-19: Повторные desktop-ошибки проверены: запущен старый установленный клиент (app.asar7ноября без4исправлений), тестовый18ноября содержитисправления. Single-instance механизм может передать запуск старому процессу. Приложение/VPN не останавливали; физическая проверка после полного выхода из старого клиента остаётся открытой.

- [x] 2026-11-18: Desktop локально исправлены зависание оборванного HTTP, проигравшие API-цепочки/лишние сокеты, повторы POST, ожидание hash/config перед рабочим кешем, повторный прогрев и ожидание firewall до окна Windows. Node221PASS/1SKIP, Electron26PASS, renderer + оба Go модуля PASS; тестовая Windows x64 DEBUG: pc/build-desktop-fix-20261118/win-unpacked. Без commit/push/release/deploy.
- [ ] 2026-11-18: Проверить тестовую desktop-сборку на проблемных сетях: холодный старт, выбранный сервер, загрузка/отдача с VPN и без, переподключение/смена сети. Общие исправления Linux/macOS в исходниках, физический запуск на этих ОС ещё не проверен. Снижение скорости по исходному сводному логу не измерено; запрос версии/сервера/Мбит/с отправлен пользователю.

- [x] 2026-11-17: iOS TestFlight 1.0.171 (42) опубликована. 69bc783a + tag ios-testflight-42 pushed; signed CI 44068184089 SUCCESS. Обе группы добавлены, Apple VALID/APPROVED, external IN_BETA_TESTING, сборка в публичной группе FVCNuq38, ссылка HTTP 200. Оплата на физическом iPhone ещё не проверена.

- [x] 2026-11-17: Android 1.0.174 подписан, source 766e447d запушен, GitHub Releases + Android OTA + лендинг опубликованы. Полные скачивания и SHA совпали, 372 теста прошли.

- [x] 2026-11-17: 174 Android checkout regression fixed in debug 175 cc119909. Physical vivo Wi-Fi+LTE payment quote/init HTTP200, Chrome foreground, 372 unit tests pass. APK android/SilentVPN-debug-1.0.175.apk.

- [x] 2026-11-17: пользователь подтвердил работу оплаты в Android debug 175 и попросил публичный номер 174.

- [x] 2026-11-17: Android payment parity с iOS41, версия174, ca932f5f запушен; debug APK на ПК собран/подписан/проверен, unit371 + native race PASS. См. MEMORY_BANK.

- [ ] 2026-11-17: physical acceptance41 — пользовательиздругогорегиона проверяетоплатусVPNoff; нужныsiteANDpublicAPI. HYBRID(APIonlyVPN/Yooonlydirect)ещёнереализован,необещатьуниверсальноеисправление.

- [x] 2026-11-17: iOS41 1ad52ff5 подписана/проверена/опубликована, CI44034256582SUCCESS, Apple VALID/APPROVED/externalIN_BETA_TESTING, обе группы, публичная ссылкаHTTP200.

- [ ] 2026-11-17: завершить публикацию iOS41 1ad52ff5 direct-paymentoffpreflight (actualSwiftRED→GREEN976), latestMac/sign/IPA/Applepublicещёнужны. Нуженphysicalpmt/APIpublicacceptance; HYBRID(APIonlyVPN/Yooonlydirect)неимплементирован.

- [ ] 2026-11-17: PAYMENT — ждатьответпользователяоSafariURLприосновномVPN; user«ждуответапотомпродолжим», не менятьоплатупоканеresume. WG/gatewaytemporaryOK,strictIPv4DNS/HTTPSboolfailна4exits;точныйэтапнеизвестен. 40startupужеpublicAPPROVED.

- [ ] 2026-11-16: завершить iOS40 a5c56523 startupfix: actualSwiftstartupRED→GREEN (43945385845startupjob), Macbranch/sign/IPAverify/upload/Applepublicgroups/review ещёнужны. Затем проверитьдлительностьbootнафизическомWiFi/LTE; user39«всё нормально»послесна, perworkerloginfoисправленбезсетевыхизменений.

- [ ] 2026-11-16: ускорить iOS boot WiFi/LTE с сохранением temporaryVPN/profile/selectedconfig. Test-only aa20350a CI43942101069 дляRED; затем causalfix/green. Отдельно targeted perworker recoverylog info, genuineerrorsсохранить.

- [ ] 2026-11-16: physical LTE acceptance iOS39 — проверить интернет после блокировки 2–3мин, Wi-Fi↔LTE и статус «Список получен». Новая сборка опубликована, тесты не заменяют проверку физического iPhone.

- [x] 2026-11-16: iOS39 f873dee9 опубликована; branch43934328796/signed43934338368 SUCCESS; exactIPAverify/uploadPASS, Apple VALID/APPROVED/externalIN_BETA_TESTING/обе группы/publiclinkHTTP200.

- [ ] 2026-11-16: LTE после блокировки экрана по-прежнему blackhole/noerror/reconnecthelps. Real DTLS server90s expiry/lostclose_notify RED3/3 при ложномregisteredalive/STUN+Refreshsuccess; healthyidle PASS. Исправить доказанный lifecycle дефект client-only, проверить двунаправленное восстановление/healthy/race; продолжить Provider/flowTUN/server read-only. Физический acceptance обязателен, generic RX-timeout запрещён (healthyidle без ACK). Чужой policyWIP сохранить.

- [x] 2026-11-16: iOS36 CI43765153720 + signed43765579610 SUCCESS, source38a1b527; Apple VALID/APPROVED/externalIN_BETA_TESTING/inPublicGrouptrue/publiclinkHTTP200. WG ephemeral wake и Russianpolicy route regression GREEN. Это не доказывает устранение всего LTE сбоя; новый feedback остаётся открытым.

- [ ] 2026-11-16: физический acceptance35 — несколько off/on без перезапуска на Wi-Fi и LTE. При повторе нужен свежий лог35/codeb837e44de975; не объявлять тестирование iPhone выполненным агентом.

- [x] 2026-11-16: блокировка тумблера после off воспроизведена RED, исправлена и проверена GREEN; b837e44d/сборка35 опубликована, Apple APPROVED, public externalIN_BETA_TESTING.

- [x] 2026-11-15: маленькое яблоко внутри монитора Mac на лендинге добавлено и опубликовано cd91b97 / Pages43757764533SUCCESS.

- [x] 2026-11-15: landing06c5536 опубликован в отдельном repo/main, Pages43755767306SUCCESS: карточки2/3/1, iOS3шага, TestFlightсправка, кнопкиAppStore/приглашения, RU/EN, desktop/mobileпроверены.

- [x] 2026-11-15: пользователь сообщил «всё нормально» по iOS и перешёл к лендингу; новая ошибка/сборка не запрошена,34 остаётся опубликованной.

- [x] 2026-11-15: iOS34 (ebd526bc) с TURN wake/cleanup и current-launch WireGuard readiness проверена, подписана и опубликована для обеих групп. Apple APPROVED/IN_BETA_TESTING, публичная ссылка FVCNuq38 работает.

- [x] 2026-11-15: iOS33 отменена до upload после нового сообщения о главном тумблере; весь её код вошёл в опубликованную34.

- [x] 2026-11-15: физическая проверка32 получена: app/extension/engine совпадают, LTE после сна и отдельные main startups не работают; найдены воспроизведённые клиентские дефекты, исправления опубликованы в34.

- [x] 2026-11-15: iOS32 WG BindUpdate наwake/path + keepalive + mobilequirks; реальный WGUDP RED→GREEN с темиже ключами/device; legacy log keys сгруппированы, liveversion+exportedIPAverification. Push21039bd/f1597dc; CI43735719645/43736676209/43736680596PASS. Apple32VALID/APPROVED/обегруппыIN_BETA_TESTING/public32/FVCNuq38HTTP200, CUAcompletion.31 не загружена из-за исправленной ошибки проверки.

- [ ] 2026-11-15: физическая проверка сборки30 — LTE после блокировки/сна, YouTube/сайты, отсутствие зависания при активных каналах; обновление одной строки ресурсов/процентов. Нужен результат владельца; тесты на Mac не подтверждают реальный операторский путь.

- [x] 2026-11-15: iOS30 — динамические ключи журнала, cancellation false errors, сохранение оригинальной TURN причины и подтверждение недоступности каналов дважды с защитой живого DTLS. Local RED→GREEN, MacCI/Swift/Xcode/signed PASS; push/tag, Apple VALID/APPROVED, обе группы IN_BETA_TESTING, публичная30/FVCNuq38HTTP200, CUAcompletion.

- [ ] 2026-11-15: проверка на физическом iPhone сборки29 — оплата без повторного старта временного VPN на Wi-Fi/LTE, YouTube и остальной трафик после10–20мин сна/LTE, нагрев и новый лог ресурсов/NAT. Нужна обратная связь владельца; устройство агенту недоступно.

- [x] 2026-11-15: iOS29 исправления payment reservation/внутреннего retarget, NAT/sleep/stale worker, снижение лишних STUN/GC при63workers — push98d96c1+b28be2f, MacCI43723895253/signed43724296901 SUCCESS; Apple VALID/APPROVED, обе группы IN_BETA_TESTING,29 в публичной группе,FVCNuq38HTTP200. Описание и экспорт заполнены, CUAcompletion выполнен.

- [ ] 2026-11-14: iOS (18) на телефоне: основной VPN «сервер не подтвердил подключение», оплата «ошибка сети». b5d8e39: тумблер берёт конфиг именно выбранного слота, аккаунта, fingerprint и UUID сессии; при промахе получает /config с резервом через две bootstrap-соты. /connect после handshake и health через туннель; явный отказ закрывает VPN. Кеш Keychain обновляется, 15 мин до обновления / 24 ч предельный возраст, стартовый конфиг подготавливается через имеющийся bootstrap. Оплата проверяет HTTPS ЮMoney и read-only /payments/preview в том же маршруте, перебирает существующие соты, init отправляет один раз; расчёт повторной оплаты использует тот же путь. Прод-пробы без авторизации: 443/2083 домен 401 на защищённых запросах, голый IP обрывает их, health 200. CI 43615171563: тесты прошли, Xcode выявил порядок аргументов; поправлено в 4e59784. CI 43615526472 и 43615552777 SUCCESS, тег ios-testflight-19, Apple 459f69bc-2e6c-487f-a319-afe8eded6c28 VALID, review APPROVED, обе группы IN_BETA_TESTING, публичная ссылка FVCNuq38 HTTP 200. Мобильная сеть и оплата на физическом iPhone ещё не проверены.

- [ ] 2026-11-14: пользователь сообщил регрессию iOS (17): временный интернет не работает, основной VPN не включается на мобильной сети, цвет/анимация главного тумблера изменились. iOS 55b03fe, тег ios-testflight-18. Возвращены старт Packet Tunnel и сохранение системного профиля из (16), движок Go и C-мост совпадают с (16). Сняты добавленные в (17) перезапуск внутри расширения и расширение воркеров. Сохранены группировка лога и подтверждение загрузки списка исключений. Восстановлены цвет и движение главного тумблера, регистрация сменяется экраном подтверждения email, ожидание оплаты оформлено по Android. Go PASS. CI проверки 43612386881 и публикации 43612414562 SUCCESS. Apple a9b997c7-101b-4672-a385-6e0f07249ff3 VALID, review APPROVED, обе группы IN_BETA_TESTING, публичная ссылка FVCNuq38 HTTP 200. Временный и основной VPN на мобильной сети требуют проверки на физическом iPhone.

- [ ] 2026-11-14: iOS 9535166. Восстановление внутри Packet Tunnel для основного, bootstrap и оплаты: NWPathMonitor, подтверждённые входящие пакеты WG, повтор транспорта с сохранением режима и исходного срока временного VPN. Лог со счётчиками повторов, активными/настроенными воркерами и трафиком в обе стороны; дополнительные группы после handshake, лимит 63 с учётом конфига, хешей и памяти. Статус списка российских сервисов подтверждает расширение. Тумблеры серые в тёмной теме, «Запомнить меня» хранится, выход показывает форму сразу, повторный старт не пересохраняет профиль. Go и локальная проверка C/Swift-синтаксиса PASS; Первый CI 43581467558 выявил ошибку в аргументах swiftc; исправлено в f7e0212. CI 43581594692: Xcode, Go, Swift VPN recovery и API policy PASS. Тег ios-testflight-17. CI 43581920031 SUCCESS, проверены подпись, VPN entitlements и загрузка. Apple e754d184-619c-45b1-b15f-88bf5c3b8b2e VALID и APPROVED, обе группы IN_BETA_TESTING, публичная ссылка FVCNuq38 проверена (HTTP 200). Физический iPhone: переключения обоих направлений, звонки, потеря связи и фактическое число каналов не проверены.

- [ ] 2026-11-14: iOS (16), 6bf1e98. Убрана справочная вкладка исключений приложений, исключения сайтов сохранены. Полоса splash имеет ширину заголовка, таймер «Временный интернет» зелёный, зелёные статусы VPN/подписки/оплаты/лога с мягким свечением и цветом по теме. Push/tag опубликованы, CI 43555722487/43555726321. Подписанная сборка 1.0.171 (16) одобрена Apple и доступна во внутренней и внешней группах TestFlight. Публичная ссылка проверена. WIP вне коммита.

- [ ] 2026-11-14: пользователь подтвердил рабочий временный VPN. iOS 789c595 / тег ios-testflight-15, backend e6f1756. /users/me с fingerprint возвращает UUID текущей активной сессии из списка аккаунта до старта VPN; в iOS исчезла догадка по количеству iOS устройств. Сессии по Android: платформа/имя, точка статуса, карандаш и крестик, подтверждение удаления. Слоты выбираются локально по одному нажатию; каталог и предзагрузка в фоне, сервер подтверждает на connect. Backend session presence/kick storm tests PASS. CI 43552838203/43552842418; deploy_stable PASS, health 0.036с, wdtt active, kick20s=0. Xcode и upload SUCCESS, Apple e73bc10e-0aa1-4b3f-8f00-d839b190d3b2 VALID, обе группы TestFlight: IN_BETA_TESTING / IN_BETA_TESTING, review APPROVED. WIP вне коммитов.

- [x] 2026-11-14: по просьбе владельца Apple Chrome autofill, авторизация восстановлена. (14) добавлена в публичную группу Silent VPN Beta с заметкой для тестировщиков и автоуведомлением. App Store Connect: IN_BETA_TESTING; review APPROVED. Ссылка активна (HTTP 200, страница вступления), сборка (14) APPROVED / IN_BETA_TESTING для внешних тестировщиков; (6) не снимали.

- [ ] 2026-11-14: публичная Silent VPN Beta: Apple одобрила (6), external IN_BETA_TESTING, publicLinkEnabled=true, лимит отключён, https://testflight.apple.com/join/FVCNuq38 возвращает страницу вступления HTTP 200. (14) пока READY_FOR_BETA_SUBMISSION и только Internal. Все документированные записи betaGroups/builds и beta review через текущий Developer API ключ 403 insufficient role; Chrome App Store Connect требует заново войти. Пользователя попросили восстановить авторизованную сессию для отправки (14).

- [ ] 2026-11-13: iOS (14), 94979bc, backend d32adb1. Предзагрузка по слотам через новый GET /api/vpn/config-preview без записи выбора, создания подписки и выдачи приватного ключа. Keychain 15 мин, аккаунт/устройство/слот; кеш используется после подтверждения слота POST connect. Оплата: HTTPS HEAD ЮMoney до init, при отказе последовательные временные маршруты С1→С2→С4→Улей с проверкой шлюза и TLS; временный режим до 300с, восстановление main VPN при завершении/отмене. Серверный deploy_stable --python-only PASS, health public 443/2083=200, config-preview без токена=401, WDTT active PID778/NRestarts0, kick20s=0. Backend tests и Swift/Go/Xcode 43483717900 PASS; подписанная (14) CI 43483829457 SUCCESS, Apple a028147d-d20e-408a-bd20-e495d0c20ad6 VALID, экспортная анкета заполнена, Silent VPN Internal IN_BETA_TESTING подтверждён API. Трафик/браузер на реальном iPhone ещё не проверены.

- [ ] 2026-11-13: iOS (13), 2b331c0: 5 фиксированных слотов Android всегда видны (без IP), API дополняет названия и новые слоты, подтверждает выбор/права; убран второй запрос из drawer, устаревшие ответы игнорируются. WDTT отдаёт в App Group события VK/TURN/DTLS/GETCONF, воркеры, счётчик и трафик, фильтр заменяет исходные строки фиксированными сообщениями, не сохраняет сырой wdtt.log. Go tests PASS, push/tag, CI 43480028067/43480037494 SUCCESS, Apple 493dd24b-e852-459c-8365-f61657f6dfd4 VALID, IN_BETA_TESTING в Silent VPN Internal подтверждено API. Сравнение: Android prefetch/cached config по слотам, проверка маршрута до ЮMoney, больше relay групп и мобильных восстановлений; отдельно от выпуска списка/журнала. Проверить список без сети и события воркеров на iPhone.

- [ ] 2026-11-13: пользователь передал новый VK call hash для iOS и запросил Android-путь bootstrap без HTTPS. 33c93f1: локальный запуск через Соту 1 / UDP56000, повтор Сота 2, прежний HTTPS/проверенный кеш как резерв; серверный GETCONF, handshake, только API /32, 120с. Новый хеш и существующий Android транспортный ключ записаны в GitHub Actions secrets без вывода значений, CI 43474862266/43474889348 (12), push/tag подтверждены. Транспортный ключ входит в IPA как у Android; Base64 используется только для передачи в сборку. Go, Swift, shell, Xcode и проверка подписанного IPA PASS. CI 43474889348 SUCCESS, Apple 5be5cc10-27fe-4e59-803e-e175f54aba91 VALID, экспортная анкета заполнена, IN_BETA_TESTING в Silent VPN Internal подтверждён API. Проверка на iPhone ожидается. Серверы и старый WIP без изменений. Проверить (12) на iPhone, включая старт без доступа к HTTPS.

- [ ] 2026-11-13: iOS (11) после (10): fingerprint в списке серверов, подтверждённый каталог и выбор, IP скрыты, анимация солнце/луна 520мс, тумблер 132×66. Основной VPN читает конфиг после connect (ensure_user_server_hashes), одна группа/3 воркера, два хеша последовательно, безопасные причины в журнале. Временный VPN: DNS-независимый TLS с проверкой домена и кнопка повтора, прежний проверенный кеш сохранён. Пустой POST с hostname и --resolve проверен (422), не с iPhone. Go PASS, push, CI 43445647133 SUCCESS (Xcode и Swift/Go tests), тег ios-testflight-11, CI 43446010988 SUCCESS, Apple VALID 6b965527-338f-4210-8f5b-56b5d2d98241, Silent VPN Internal IN_BETA_TESTING. Android/серверы без правок. Реальное подключение проверить на iPhone.

- [ ] 2026-11-13: iOS (10), b0ad467, CI 43439808080. Пользователь сообщил -1001 на временном VPN и код 12 у основного. Splash S с полосой, без вспышки логина, логотип на входе без разделителя, крупный Dynamic Type подменю, ID сессии, Лог приложения/туннеля по Android. Таймауты HTTPS 9с и Keychain fallback проверенной конфигурации. Код 12: autoreleasepool и синхронизация Swift/Go, C-owned error, одна попытка восстановления. Подпись/загрузка SUCCESS, Apple VALID, анкета заполнена; (10) в Silent VPN Internal, IN_BETA_TESTING. Осталось подтвердить на iPhone: холодный запуск, временный VPN на свежем устройстве, основной VPN 3–5 минут и после блокировки. Внешняя (6) всё ещё WAITING_FOR_BETA_REVIEW.

- [ ] 2026-11-13: iOS (8), второй раунд по отзыву владельца: старт временного VPN автоматически, проверка данных шлюза, Лог на обоих экранах, серая змейка, полосы прогресса и разделители, центрирование, широкое меню, админский footer, удалён тестовый фон. Коммит 703903d и тег ios-testflight-8 опубликованы, CI 43425944726 отменён до загрузки по уточнению пользователя. В (9) включён e740ac6: меньше память/очереди, длительность сеанса и коды отключения iOS. CI 43426589665 SUCCESS, Apple upload 41ae996c-be49-47d4-9ec0-9f4106305bce. Apple VALID, экспортная анкета сохранена, (9) добавлена в Silent VPN Internal и IN_BETA_TESTING. Требуется проверка VPN на iPhone после нескольких минут/блокировки. Внешняя (6) ещё WAITING_FOR_BETA_REVIEW.

- [ ] 2026-11-13: iOS исправления после установки 1.0.171 (6): коммит 8c4749f, сборка (7) подписана, CI 43394583854 SUCCESS, Apple upload принят 87c81358-43ef-4e5f-9ece-9cb993623b88. Изменения: серверный GETCONF, подтвердить handshake, таймер временного VPN, профиль до перехода на главный экран, журнал и тумблер Android, иконка S. Apple VALID; экспортная анкета принята, (7) добавлена в Silent VPN Internal и IN_BETA_TESTING. Проверка трафика на iPhone ожидается. Внешняя (6) WAITING_FOR_BETA_REVIEW; App Store Connect разрешает одну сборку версии на проверке.

- [ ] 2026-11-13: iOS TestFlight — 1.0.171 (6) в IN_BETA_TESTING внутренней группы, приглашение отправлено. Для внешней Silent VPN Beta заполнена форма с тестовым логином пользователя, сборка принята на TestFlight App Review: WAITING_FOR_BETA_REVIEW. Публичная ссылка https://testflight.apple.com/join/FVCNuq38 включена; установка внешним тестировщикам после одобрения.

- [x] 2026-11-10: Android1.0.173 release/push/deploy завершён после подтверждения ЮMoney: source4a9bea2/origin verified, signed APK/cert/bootstrap/28native/4ABI/pins +367debug/367release PASS; GitHub173+AndroidOTA+Pages173 published, full GitHub+OTA GET size/SHA and old/current checks PASS. Остальные платформы/старые APK/foreignWIP сохранены;5WDTT PID/restarts unchanged. Итог android173-completion-20261110.json.

- [x] 2026-11-10: Android payment temp VPN failover реализован: фактический VPN-bound HTTPS ЮMoney, следующая сота/Улей fallback, сохранение заявки и main handoff/manual cancellation. 367debug+367release PASS; signed private APK SilentVPN-1.0.172-payment-failover-20261110.apk/43,349,844 bytes/SHA1584711d... verified (cert/bootstrap/28native/4ABI/pins/SDK24/tests absent). Нет ADB/live browser acceptance/нового Android push или OTA; backend runtime не менялся. Итог payment-failover-completion-20261110.json; подробности верх MEMORY_BANK.

# TASKS — Silent VPN

- [x] 2026-11-10: просмотрена недельная история Android/PC/backend по регрессии оплаты; payment-код неизменён,34JVMgreen. Реальный отказ default-bootstrap выходаС1→ЮMoneyвоспроизведён безклиента,обаIPpinnedtimeoutприС2/С3HTTP200. TightRED repro-payment-bootstrap-exit-20261110.py, отчёт .playwright-mcp/payment-week-audit-20261110.md. Девайс/версия/рабочийосновнойсерверещёнеполучены,ADBнет,изменений/deploy/pushнебыло.
- [x] 2026-11-10: payment Internet-readiness/failover Android реализован и выпущен173; владелец подтвердил открытие ЮMoney. Main handoff/login/mail сохранены, 367debug+367release PASS. Сетевой TLS отказ Соты1 обходится выбором рабочего выхода; конкретная upstream-причина Соты1 не установлена.

- [x] 2026-11-09: исправлен пропущенный relay-plan false success при отсутствии RU UDP-проб. DIRECT=default отдельно от ru_udp_status, ping/pending/singlefail≠UDPдоказательство; старые отчёты пересчитываются readonly.2Python+UIcanonicaldeploy,32preflight/36guards,12relay+58classifier+10browserPASS. Actual4GETsamearchivedreport/timestamp/SHA:all5DIRECT/unverified,безпроб/execution.5WDTT PID/interface/DNATunchanged,health20043ms/noerrors;push receipt relay-evidence-completion-20261109.json.

- [x] 2026-11-09: найденные backend online/SMTP ошибки исправлены, канонически задеплоены и опубликованы. Missing-node actual RED134→105 → GREEN134/stale→expiry unknown; fresh decreases/order/cross-worker/Queen guarded (9tests). SMTP cross-loop RED2→GREEN2 + real DB lists3/3, no emails/errors. Все31 preflight/35source/UI16cases+availability suites/36liveHTTP PASS;5WDTT PID/NRestarts/ifindex/DNAT+111live peers unchanged. Код d0f97f4, описание research/2026-11-09-online-snapshot-hotfix.md, итог receipt backend-fix-completion-20261109.json. Чужой WIP сохранён, клиенты/релизы не менялись.

- [x] 2026-11-08: read-only аудит backend/4сот: дублейнет,34source+UIindexexact/1leader/5WDTTactivePIDunchanged/health20046ms. LIVEonline129→103→129пойман(Сота1statusmissing→DB1→partialsharedcache);32cycles96HTTP0modeMismatch. ActualofflineRED134→105дважды,5старыхonline+20availabilitytestsPASS. ОтдельныйSMTPcrossloopбагвоспроизведёнбезписем;доступность24циклаokснеполным/меняющимсяRUохватом. Реализация/deploy/pushнепорученывзапросеаудита. Итог .playwright-mcp/backend-audit-findings-20261108.md,подробностиверхMemoryBank.
- [x] Выполнено 2026-11-09; исходная задача 2026-11-08: после команды на реализацию исправить публикацию неполного онлайн-снимка (per-node lastgood/timestamp/quality/boundedstale,неподменятьсбойопросаотключениями;freshdecreasesallowed), закрепитьреальныйRED134→105. ОтдельноSMTPlookupnewloop/sharedDBpoolиуточнениеохватаIP/APIvsVPN;никакихWDTTrestart/peer/DNAT/подписок. Аудитсамкоднеменял.

- [x] 2026-11-07: Hotfix172AndroidQS+WindowsUAC completed: sourcePC9a31da8/Androidc15c428/landing61a001a, bothsigned/buildchecked/canonicalGitHub+OTA+Pages replaced SAME172. WinactualPErequireAdmin, QSactual2→1/6policytests, APK28native/cert/4ABI PASS, fullpublicSHA/HTTP/Pages/all5WDTTunchanged PASS. Manualreinstall172 required. See hotfix172-completion-20261107.json and topMemoryBank.

- [x] 2026-11-07: AndroidQSstaleactiveafterprocessdeath fixed metadata/passivebinding, actualSystemUIRED2→2/GREEN2→1,6policyPASS, release172rebuilt/pushedc15c428/publishedpernewrequest. No liveVPN/serverrestarts; details hotfix172 at topMemoryBank.

- [x] 2026-11-07: stale сайт router badge171 при JSON172 исправлен+опубликован: backend78f8167/landinge0f51c8, actualpublicDOM172, 5unit+10browsercasesPASS, canonicalsource-onlypreflight28/guard34, все5WDTT PID/restarts прежние. БезCSS/пакетов/OTA/runtime restart; см. верхMemoryBank.

- [x] 2026-11-07: Release1.0.172 Android/Windows/Linux/OpenWrt/Keenetic опубликован, MacSOURCE172/preservedbinary170. PUSH4reposverified +landingdf41725. 15publicfullGETsize/SHA,14actualHTTPOTA/downloadslots,Pagesplain+cachebust/index,5WDTT PID/NRestarts unchanged PASS. Старые файлы/foreignWIP сохранены, no server/runtime restart. Итог release172-completion.json; детали верхMemoryBank.


- [x] 2026-11-07: пользователь подтвердил AMLOGIC работает; запросpushвыполнен: android2a988d5,main13ec963, remoteHEADverified/6sourcefiles, чужойWIP сохранён. Серверныйruntime/OTAне трогали.
- [x] 2026-11-07: QR account profile исправлен: actual MainVM/Retrofit RED3→GREEN7device+348unit; public API profile доMain,402/oldcache/503/fullhandoff/403error preservation. Release171готов android/releases/SilentVPN-1.0.171-qr-account-fix-20261107.apk(43346456/SHA894ee571...), signature/28native exact AMLOGIC/4integritypins PASS. QRsource2files PUSH6ee821a8ec60ad17300fe625cb4ddde72e9a0b73/originandroidverified;безOTA/upload; предыдущийAMLOGICpush2a988d5/13ec963verified, пользовательподтвердилAMLOGIC. Emulator5580stopped, physicaldevice untouched. ПодробнееMemoryBank финал.

- [x] 2026-11-07: AmlogicARMv7 fatalunameGo1.26.3 исправленpin1.26.5 в4сборочныхпутях (обеnative/nightlysource), native8rebuiltAPI24. ActualruntimeQEMU RED8/14→GREEN14/14+oldkernel no-time64 trace,8Go metadata; обаnative fullGo+vetPASS. ReleaseAPK171готовлокально android/releases/SilentVPN-1.0.171-amlogic-fix-20261107.apk(43346241/SHA20d042fe...), cert/28libs/8ELF/8Go1.26.5/4integritypins/oldUDPlogs PASS. НаAMLOGICсфото не проверено(другаяприставка); SmartHub2/VPN/сервера не менялись. Безновогоpush/OTA/remoteupload. См. итогверхMemoryBank; старуюстроку«вработе53081/12093»считатьисторией.

- [x] 2026-11-07: Amlogic ARMv7 fatal uname/exit2. [Историческая строка: исправление подтверждено владельцем и опубликовано в172.] Настоящий runtime QEMU RED go1.26.3→официальныйfix1.26.5, меняются4Android pins (обеnative+nightly), API24/UDP/UI прежние. QA ARMv7/x867uname+pin agreement+8buildinfo; native rebuilds53081/12093 и green74386 в работе. Затем собрать/проверитьAPK. Фото ДРУГОЙ приставки, attachedSmartHub2не обновлять. Новогоpush/OTA/deploy не поручено. ПодробноMemoryBank новый верхний раздел.

- [x] 2026-11-07: исправления QR через существующий WG relay, TV D-pad/focus/input rings и удаление клиентского «игровой» без смены профиля готовы. Android348unit+deviceQR+TV pixels/keys+native auth PASS; release171 локально собран/signed, 4ABI libclient unchanged. Backend canonical1file deployed, preflight28/health39ms/kick0/5WDTT PID unchanged. По НОВОМУ «пуш изминений» все3 source опубликованы и remote verified: android321fd59,pc322483f (все5 ранее согласованных пунктов),main d87ad17; чужой WIP сохранён. Нового OTA/публикации APK нет.
- [ ] 2026-11-07: установить причину редкого падения Android/mobile DOWNLOAD до1–3. В текущем окне не воспроизведено:34.7/49.2Mbps, peakWG74.4. Выключение10:17:43 сделал пользователь, затем USB отсоединил; VPN не включать обратно. Current56/63/captcha не доказывает причину; не объявлять perf-fixed и не крутить MTU/quality вслепую. Подробнее актуальный итог MemoryBank; старые промежуточные строки ниже — история.

- [ ] 2026-11-07 продолжение: QR native RED403→GREEN, Kotlin/эмулятор в работе; gaming label backend2строки сняты без изменения профиля, ещё не deployed. ADB Vivo подключён, live VPN не меняли; реальные WG bytes/CPU samplers900s. Speedtest download34.7/49.2, peakWG74.431Mbps, 1–3 в uploadphase; заявленное падение DOWNLOAD пока не поймано, ожидается ответ владельца. TV Dpad fixture на emulator5580, phone не трогать. См. актуализацию MemoryBank, прошлое «ADBнет» устарело.

- [ ] 2026-11-07: перед итоговымpush/release исправить client«игровой»ярлык(профильсохранить), TVfocusRU/остальныеcontrols, QRapprove10.66.66.1сLAN12s, выяснитьmobileAndroiddownload50+→1–3. Ответplatformполучен,ADBнет; actualRED→GREEN, safe serverread-only/безVPNrestart. Предыдущие5пунктовсохранить,pushразрешёнНОпосленовыхфиксов;публичныйрелиздоacceptanceне запускать.

- [x] 2026-11-05→07: Все5согласованныхпунктов завершены: Windows/Linux/macOS exact app+RU, DNSqueue/Macrecovery, UDPURI/LANcancel,releasecopylog/desktopOFF, Androidоднастрокаsource. Node205PASS/1SKIP,Win/LinuxGo+vet, realLinuxTUN/WGsameIP/PIDstable,Mac2archcrossbuild,releaseUI265/420copyPASS. Windows84MB/Linuxdeb120MB/Macsource620KB собраныcleanapprovedsnapshotбезfirewallWIP и доставленыmanualHTTPS сfullSHA/OTA&WDTTunchanged. Безpush/OTA/serverrestart; Macruntimeвладелец. Receipts pc-parity-completion/pc-delivery-public-20261107.json.

- [x] 2026-11-05: по команде владельца commit/push Android combined app bypass+release log: c06888adede55bedca4a4a2d1e639244c3598731, origin/android verified.6целевых файлов/без BOM-CRLF-empty diff, прежний WIP сохранён; без server deploy/OTA.

- [x] 2026-11-05: совместные Android app-exclusions + RU исправлены: удалён production early return/test-only app gate. RED2→GREEN6 device tests, 10ON/OFF ЧС/БС, живой UID/refresh/restart/overlay/bootstrap,348debug+348releaseunit PASS. Signed release1.0.171 с прежним bootstrap и доступным копируемым логом собран/проверен/доступен manualHTTPS; OTA/WDTT unchanged, безpush/прочегоUI/UDP/serverchanges. Receipt combined-routing-fix-20261105.json.

- [x] 2026-11-03→05: release APK с логом завершён:4ABI текущегоUDP/старые worker+traffic, releasecert/integrity/flags/348tests; на release до входа «Лог»→«Копировать»→точный clipboard paste PASS. APK SilentVPN-1.0.171-release-log-20261105.apk,43340551bytes/SHA b8ff9a11...edbef5ec, публичное скачивание/MIME/SHA verified. Прежний bootstrap подтверждён. Серверы/OTA не обновлялись, безpush.

- [x] 2026-11-03: исправить бонуснуюаналитику«ЧЕЧИЛ»:1успешнаяоплата/10pending/11всегоскодом; payerнетеряетсяпослеconsumption. Readonlyunionattribution/counts/uniqueglobal/newpaged&filteredadminAPI; UIраздельныеметрики,оплаты/подписка/последняяактивность/онлайн/конверсия, mobileчитаемыйсписок. Paidactive=paid+activeSub+appactivity7dпослеоплаты, signup/pending/free≠paid.8RED→GREEN+1280/390QA/build/detector[];canonical2Python+UI/28preflight/33source/health78ms/kick0. Реальные3GET200/noauth401;11/1/3/1иuse_count1/10000,financialSHAexact,5WDTT PID/NRestarts/ifindex/liveAllowedIPs/DNAT unchanged. Безреальныхpayment/signup/delete/commit/push;старыйWIPсохранён.

- [x] 2026-11-03: объяснить повторный cleanup0/остаток1357. Read-only live audit:1358вБД−1BOOTSTRAP,252unique activeSub/1105безподписки;65<7д/1267–29д/91430д–3мес,кандидатовстарше03.08=0. Referral15 пересекаетсясpaid187;187+45+12+8leftover=252. Последнийjob succeeded/5nodes/deleted0; лимит100 не блокируетповтор. Критерии/код/UI/серверы не менялись; безdelete/deploy/push.

- [x] 2026-11-03: авто/ручная очистка Улья исправлена и внедрена:203EXEC→валидныйPythonExecStart/flock/job_id/status/error/result, manual приautoFalse, immediatewake+timer1min, UIpoll. Opt-in inactive-users сpreview/confirm,3календарныхмесяца, mandatoryactiveSubscription/admin/liveVPN protection, strict5nodecoverage/locks/recheck/tombstones,100/batch.18новыхtests+27preflight/34source/5hostSHA/UI1280+390/build/detector PASS. Реально4677.5МБ освобождено/journal4GB→132MB; повторныйadminPOST→queued→succeeded. UserpurgeOFF/1463аккаунта сохранены;5WDTT PID/NRestarts/ifindex/liveAllowedIPs/DNAT unchanged,health40ms/kick0. ОграничениеWDTTcache вMemoryBank. Безcommit/push; старыйWIP сохранён.

- [x] 2026-11-03: диск сот в прежней карточке ресурсов опубликован. Real4HTTP missing→metricspresent;6tests RED3→GREEN6, collector→load adapter→dashboard mapping. Canonical2Python+agent source/25preflight/30source guard/health44ms/kick0 PASS; frontendне менялся. Последовательные4агента: WDTT PID/NRestarts/ifindex/livepeers/DNAT unchanged. Реальные rawstatus/adminstats disk3fieldsсовпадают4/4, CPU/RAMсохранены. Release4/4/build534b0d1a72c96062/hold0/recoveryshadowPASS; прежнийWIP сохранён, pushнепоручен.

- [x] 2026-11-03: удаление промокода в текущем стиле опубликовано: Trash2+тёмное подтверждение толькоBonusesPage, DELETE admin auth/soft delete/сохранение истории и pending-платежей.6SQL/HTTP RED→GREEN+13checkout, desktop/mobileQA/build/detectorPASS. Canonical3Python+UI/23preflight/29sourceguard/443+2083/4allowlist PASS; health62ms/kick0, WDTT778/NRestarts0 unchanged. Live GET200/unknownDELETE404/noauth401/schemaOK; существующийкод1→1/signatureexact, реальныепромокоды вQAнеудалялись. ОстальныеUIистарыйWIPсохранены, push этойзадачинезапрошен.

- [x] 2026-11-03: внедрить recovery API на4сотах для существующих аккаунтов/устройств. ASGI RED9→GREEN21, PGreadonly1284users/1746devices, canonical28sources/22preflight/health41/64ms/kick0. Source-only bundle безAPIrestart, canary по одной: WDTT PID/NRestarts/ifindex/25+34+16+6liveпиров/DNAT unchanged. Real ordinary JWT verifier→digest registry→encrypted manifest→ASGI all4 legacy_access200/config200/refresh200/unknown503. 69healthsamples/70sec mean21.7ms/max264.1ms. Release4/4/build98d27575dbe55154/hold0. Инструкция/disable STANDBY-RECOVERY.md; usertokenswarm up до следующей синхронизации, absoluteTTL1ч, newdevices/paymentsцентральные. Никакого WDTTrestart/livefault/UI/Android/пункт3/push; физический phone outage отдельно не тестировали.

- [x] 2026-11-03: проверить границы независимости сот. Runtime4standbySHA exact/localfaulthealth/theme200/config503;5WDTTactive,снимкиfresh. НайденреальныйAPI-path outageСоты4→Улей13:46:51–13:47:50МСК. Пользовательскийтрафикпосредствомотдельнойсоты; новыйconfig/authцентральные, cachedslotsчастичноавтономны.
- [ ] Выяснить причину одновременных отказов у4клиентов: работавшие туннели/новые подключения, точный текст/оператор/версия. Получен текст письма «на всех серверах тайм аут»; точный этап/клиент/оператор/лог по нему не определяется. Не считать исправление ярлыка DPI исправлением самих обрывов. Теперь отдельно поручено внедрение recovery API, см. задачу выше.

- [x] 2026-11-03: исправить неподтверждённый вывод DPI и советы отсутствующих транспортов. 9tunnel_dead/3short/TCPok →client_degradedwarning;6RED→GREEN+58/12+actualreplayPASS. Canonical4Python/21preflight/runtime20sourcePASS; liveGET/history/knowledge/incidents/rawPGpreserved иmanual63.67s/all5ok/136online/health5.1ms/WDTT778/NRestarts0/kick0. Commit/push не запрошены.

- [x] 2026-11-02: пуш текущей UDP-only версии со старым форматом лога/уведомления: Android 1e0ad5e, remote HEAD verified; без production restart/deploy.
- [x] 2026-11-02: пункт2, первый клиентский этап — opt-in UDP relay quality готов и push86df23f verified. Старые соединения/chunk8/queue/retry/статистика/UI сохранены; 6 новых/fullGo/vet/Linux race+348Android+4ABI/подпись/UIbytes PASS. Private APK65378585/6e38d8ba… временно опубликована/fullGET verified; URL/границы в MemoryBank.
- [ ] Полевой A/B пилота relay quality из пункта2 на SIM владельца. Это клиентское исходящее распределение; прирост скорости на его сети пока не проверен. Пункт3 отменён.
- [ ] После тестирования удалить только manual/udp-quality-812d93f7c01487cf61164a22/SilentVPN-udp-relay-quality-1.0.171-20261102.apk; автоTTL нет.
- [x] 2026-11-02: отменить пункт3 по прямому решению владельца — автоматический выбор режима/числа каналов по полезной скорости не реализуется; уточнение больше не требуется. Сохранить UDP и пункт2.

- [x] 2026-11-02: вернуть старый вид логов/уведомления (только активные воркеры и трафик) с сохранением рабочего UDP и пересобрать. Stats/dispatcher reverted, лишние счётчики session удалены; Go/vet, 4 ABI, same package/signer, DEX identical и packaged old format PASS; APK udp-clean 65358761 bytes / 0aa55e5a… готова и временно опубликована; full HTTPS GET/SHA/size/MIME PASS, OTA прежний/WDTT778/NRestarts0/health200. URL/receipt в Memory Bank.
- [ ] После тестирования удалить только manual/udp-clean-b50dfe9fa350074f17e9dd38/SilentVPN-udp-clean-1.0.171-20261102.apk; авто TTL нет.

- [x] 2026-11-02: по результату владельца UDP~100Мбит/с удалены selector/TCP/TLS/preview/CLI, сохранены UDP/settings/workers и обычный UI. APK UDP-only65358761bytes/5bf37d6e…; Go/vet+348Android+4ABI/signature/same cert+package+exactsettings PASS. ВременныйHTTPS fullGET/SHA/size/MIME verified, OTA unchanged/WDTT778/NRestarts0/health200. URL иreceipt вMemoryBank; без production/deploy/push.
- [ ] После полевого теста UDP-only удалить только manual/udp-test-1e81de8ae9c897cc61045288/SilentVPN-udp-test-1.0.171-20261102.apk;автоTTL нет. Скорость новой сборки проверяет владелец.

- [x] 2026-11-02: по запросу владельца временно опубликовать APKtransportlab как manualHTTPSdownload; fullGET66281305/SHAexact,OTAunchanged,WDTT778/NRestarts0/health200. Пункты2/3adaptivequality/autocarrierне реализованы, не выдаватьручнойвыборзаавтоматизацию. URL/receiptвMemoryBank.
- [ ] После завершения тестирования удалить только manual/transport-lab-0852c7196af8210c44d0e486/SilentVPN-transport-test-1.0.171-20261102.apk;таймернеустановлен.

- [x] 2026-11-02: Androidprivate transporttestUDPTCP/TLS+9/27/63+safe diagnostics готов. APK66281305bytes/b055adf8… packaged4nativeSHA/ELF/signaturePASS,351Android+Go/vet+localTURN3modesPASS. API31emulatoractualpreferences/restart/disabled/copyQA PASS;release/mainlibclient/production/сервера/pushне менялись. READMEandroid/TRANSPORT-LAB.md. СкоростьнаSIMждётполевогоA/B.

- [x] 2026-11-02: аудит скорости Android1–10приwhite lists противVLESSнаоднойSIM/месте: текущийVKUDPpath/RR/noqualitymetrics,2readonly5nodewindows,isolatedactualDTLS/obfsMTUaccounting,primaryresearchVP8/KCP/Xray. Audit/researchMDготовы,production/серверы/сессии/публикации/commit/pushнет. MTUрискgameотдельный,нетпричинностивсегосимптома.
- [ ] 2026-11-02: воспроизвести именно проблемный мобильный путь наAndroid: activecarrier+nativeSHA,одинаковыйendpointSilent/VLESS1/4flows,RTT/loss/queue/goodput. Послеэтогоopt-intestquality-awareVKилиTCP/TLSpath,безмассовойсменысерверов. Покаэтоидеиаудита,неподтверждённыйperf-фикс.

- [x] 2026-10-30: исправить расхождение availability summary/details в админке: local_health warning/degraded, отдельный DNS executor, HTTP к известномуIP сHost/SNI, корректные httpx timeout/details; UI причины локальных отказов/нейтральный partial coverage/UDP inconclusive. 4+5новых/58+12+4+9старых/backend20preflight/UI1280+390+evidence/build/detector PASS. Canonical4Python+UI опубликованы, source19 verified. Живой ручной цикл57с: HTTP/DNS OK,5active/151online, history+3GET согласованы, Сота2 внешняя служебная проба unconfirmed, health6.8ms/WDTT778/NRestarts0. По последующей команде «запуш» source9files опубликованы в origin/main0bea6c4, remote HEAD подтверждён; посторонний WIP сохранён.

- [x] 2026-10-30: отключить `SilentVPN-main.log` на рабочем столе в релизной ПК-сборке: guard `DEBUG_BUILD` в `mirrorMainLog`, syntax и VM no-file-writes PASS. По последующей команде «пуш» только log-hunk опубликован в origin/pc e0660ac, remote HEAD проверен; без сборки/публикации релиза, старый firewall WIP сохранён.

- [x] 2026-10-30: по команде «пуш» опубликованы исходники OpenWrt d2959cb, Keenetic25a5814 (толькоtest), backend78d4f13 (генераторописания);3remoteHEAD подтверждены. Содержательные diff/noBOM/LF/4архиваverified, чужойWIPсохранён; документы этойзадачи отдельнымчастичнымкоммитом, без повторногодеплоя/смены171.

- [x] 2026-10-30: по запросу владельца опубликовать4собранныхOpenWrt пакета наGitHub ивadmin безbump1.0.171; исправить генераторGitHubbodyKeenetic (RED→GREEN,8+13tests,canonical18/source20PASS). Public4SHA/server4SHA/Pages4/adminHTTP200identitiesPASS, otherplatforms+Keeneticassets preserved, WDTTactive/NRestarts0/health200. Landingmetadata3804b56, sourcecommit/pushне выполнялись.

- [x] 2026-10-30: исправить подтверждённое неполное выключение OpenWrt: cleanup RU/DNS, запрет OFF worker/fw reload reapply, передача ошибок восстановления до CGI500. 6runtime RED→GREEN/Windows+Linux,26policy+21path+4catalog+4CGI+16Linux uninstall PASS; Keenetic10network PASS, production Keenetic без изменений. Linux bash suite192:167PASS/25missingtools skips; Windows192:174PASS/17skip/1старыйlogging parseFAIL, этотtestPASSнаLinux. 4CPU OpenWrt171 собраны локально, SHA/содержимое5production файлов проверены, без публикации/commit/push.
- [ ] 2026-10-30: аппаратно проверить симптом YouTube/новых соединений после OFF на исправленном OpenWrt; клиент уже удалён, LAN panel404, исходного сетевого снимка нет. Подтверждённые lifecycle дефекты исправлены, их причинность для конкретного YouTube доступа ещё не доказана.

- [x] 2026-10-29: ложная блокировка исправлена в детекторе: agent_tcp info, минимум2 разных источника, HTTPS timeout warning без вывода о DPI, readonly latest/history reclassification. Canonical18preflight,58+12+9deploy и2browserPASS,19critical source hashes/manifest verified. Live8HTTP consistentdegraded, online156/156/156,5wdttPID/NRestarts/MTU прежние,health200. LifecycleSSHdeploy fixed RED→GREEN; финальный guard без повторного restart.

- [x] 2026-10-29: по команде «деплой пуш» актуальная админка перепубликована canonical без restart API/VPN, source17/static443+2083/health5PASS; исходники main/android/pc/ios/keenetic/openwrt запушены и remote HEAD подтверждены. Коммиты и границы с чужим WIP записаны в Memory Bank; клиентские бинарные релизы не публиковались.
- [x] 2026-10-29: дашборд/старые контейнеры проверены: 8 live cycles fast/light/full online совпадают143–145, один API/17critical source/4agent versions актуальны. Таймауты служебного9100Соты2 подтверждены2RU/DEok, причина неизвестна; scoped UI-индикатор опубликован без restart, VPN alarms сохранены. Canonical deploy guard17/mounts/container/pre-post manifest+8testsPASS блокирует реальный drift, игнорирует CRLF/пустую конечную строку, позволяет recovery stoppedAPI. Исходники опубликованы main fb7f54b.
- [x] 2026-10-29: серверные профили ИИ/игровой всех узлов, включая Улей, опубликованы; rollback/concurrency/compatibility+live5nodes проверки PASS; Сота2 game actualMTU1420, wdtt PID/NRestarts неизменны. Клиентские исходники/локальные сборки готовы; исходники шести веток опубликованы, клиентские бинарные релизы не выпускались.

- [ ] 2026-10-28: завершить общийфиксadditivepolicy→cachedIPдляобоихроутеров. RED→GREEN, Go/LinuxDNS/vet/70OpenWrt/16Linux/40KeeneticPASS,11пакетовпостроены/проверены. ОсталисьsmokeCLI,commit/push/publish11,hardwarecheck; параллельноADBMAXэкранужеоткрытвладельцем. СвежийMemoryBankсодержитполныйhandoff.

- [x] 2026-10-28: по поручению владельца добавитьLKи проверитьREG/ОсколРАЦ. lk.oskolrac.ru добавлен canonicalsave_policy; обаAPIдаютправила. 4последовательныхHTTP200обоихприVPN+bypassON,60сбезDNSwarming; браузерреальноотрисовалобасайта/собственныеassets200; YouTube204. Отчётrouter-sites-final-20261028.json.
- [ ] Установить общий механизм пропуска/потериIPREGприDNScache/policy-refresh: маршрут восстановлен DNSquery, но первопричина общего lifecycle пока не доказана; не считать общий клиентскийcacheфикс реализованным.

- [x] 2026-10-28: удалить по просьбе владельца примечание об исправленной сборке171/обновлении той же версии из инструкции RU/EN; остальные тексты сохранены.

### Универсальная установка и обновление без удаления (2026-10-28)

- [x] OpenWrt manual stop/backup/rollback/auto-resume, конфигурация сохраняется; OTA bypass и атомарные ELF replacements, освобождение RAM до connect.
- [x] router-install.sh + совместимый openwrt-install.sh, одинаковые команды обеих платформ/обновления без удаления;16Linux+54Windows(+10finalarch)PASS;4CPU packages verified, source96c70b1 pushed.
- [x] Публикация4CPU server/admin/GitHub + landing842709d; publicSHA4/serverAPI4/Pagesmetadata и HTML/обаbootstrap exactmatch PASS. Browser390/1280px:17copy, обе update-команды одинаковы, без uninstall. Логи openwrt-install-{publication,verification}-20261028.log.

- [x] 2026-10-28: удалить перечисленные владельцем лишние пояснения из инструкции RU/EN; оба удаления Keenetic через wget, статический keenetic-uninstall.sh идентичен клиенту; landing4889bcb запушен.

### OpenWrt: удаление с сохранением данных и полное (2026-10-28)

- [x] Реальные --keep-data/--purge, старый default purge, безопасный отказ неизвестных аргументов; reinstall сохраняет config.
- [x] 6 изолированных Linux runtime +44 pkg/build/path/OTA PASS; 4CPU перепакованы, SHA/contents/identity проверены; source6e2fa08 запушен.
- [x] Опубликовать4CPU server/admin/GitHub и инструкцию с18копированиями; public bytes/SHA4+serverAPI4+Pagesmetadata PASS, browser1280/390px безoverflow; landing1598e88. Логи openwrt-uninstall-{publication,verification}-20261028.log.

- [x] 2026-10-28: обозначить существующее полное удаление OpenWrt в инструкции, кратко указать удаление локальных данных входа/настроек; RU/EN, landing e51c820 запушен.

- [x] 2026-10-28: по требованию владельца вернул старый текст памятиOpenWrt, краткийKeenetic60/32, удалил2лишниефразы; landing456c855.

### Роутерный каталог, память и iQOO Wi-Fi (2026-10-28)

- [x] Объяснить128МБ как запас; CPU sizes и временные peak/backup проверены, инструкция60/80Keenetic и40/30/40OpenWrt опубликована.
- [x] Проверить backend normal144/0/5 и merged1368/910/5, сохранить ручные правила/приоритетVPN.
- [x] Реализовать общую typed/exact policy в Keenetic и безопасный OpenWrt DNS-adapter с readiness/restore, старый режим standard доступен.
- [x] Go101/Python40/22routing/4catalog/7OTA PASS; Windowsстарый loggingtest подтверждён зелёным вWSL.
- [x] Собрать4OpenWrt+7Keenetic, SHA11 наGitHub+serverAPI, опубликовать иpush c7eddf3/e82f231/cdf1c40, public HTML/scripts exactmatch.
- [ ] Случайный обрыв VPN-сервисов только у iQOO17 поWi-Fi кOpenWrt:20 замеровбезсбоя, причинаНЕподтверждена. Следующий сбой пойматьдоWi-Fi reconnect; инструментdiagnose_wifi_client.py, телефонподключитьADBснова(вконцеужеотключён).
- [ ] Аппаратная приёмка нового объединённого режима/GoDNS/procd наOpenWrt и новогоNDMвхода наKeenetic, потериWAN/OTA/stop/uninstall.

### Одинаковая веб-панель OpenWrt / Keenetic (2026-10-28)

- [x] Основной .silent.vpn без порта и дополнительного admin; native private NDM proxy + DNS с ownership/rollback/cleanup.
- [x] LAN/Host/real-client/Origin/CSRF и DNS при VPN; legacy IP:8787 сохранён.
- [x] Go94, Python40, promo4, 14ELF/7CPU и OTA validator PASS; browser desktop/mobile + cross-platform UI parity PASS.
- [x] Загрузить7пакетов в admin/GitHub, push keeneticc95c9e7 и landing47e5138, одинаковые адреса в инструкции.
- [ ] Аппаратная приёмка на Keenetic с настоящим NDM: cold boot/HTTP proxy/x-real-ip/Origin/DNS, вход/сессии/VPN/WAN/OTA/uninstall; локальные fixtures этого не заменяют.

- [x] 2026-10-28: заголовок кнопки только «Роутер», спискиCPU подписаны ниже; landing b049372.

- [x] 2026-10-28: заголовок кнопки только «Роутер», спискиCPU подписаны ниже; landing b049372.

### Лендинг OpenWrt / Keenetic — уточнение владельца (2026-10-28)

- [x] Раздельные списки 4CPU OpenWrt / 7CPU Keenetic в общей кнопке роутеров.
- [x] Все шесть шагов: подписанные OpenWrt и Keenetic, самостоятельные поля команд с копированием; SSH22/222 и URL панели тоже копируются.
- [x] Проверить 17 копирований, RU/EN и мобильную ширину; push landing/main fa1574c.

### Keenetic + общий router installer (2026-10-28)

- [x] Сверить с текущим OpenWrt, перенести общие fixes, собрать и проверить 7 архитектур 1.0.171.
- [x] Добавить Keenetic в backend/admin; загрузить серверные пакеты, GitHub assets и Pages метадату; проверить реальные GET/SHA всех7.
- [x] Запушить keenetic1da49d0/openwrt79586ce/backendcf24232/landingfab0428; опубликовать общую инструкцию и bootstrap.
- [x] Проверить публичные файлы, admin publication и tunnel health; WDTT не перезапускался.
- [ ] Аппаратная приёмка на Keenetic+Entware: установка, включение/выход/переподключение, WAN/NDM-события, обновление и удаление; скорость/FastNAT/PPE. Сборки не считать проверенными на всех моделях.

### PC/Android: Google/Gemini и быстрый транспорт (2026-10-27)

- [x] По«пушсам»Androidauditc338bff,доп.тестыbd79a85,PC94dc1dd;remoteHEADвсехпроверены,постороннийWIPсохранён.
- [x] PCactualDispatcherRED→GREEN:кратно11неиспользовались10/11релeев;idleReadFromзависалShutdown. Fixбезсменыchunk8/quota/таймингов/MTU.
- [x] GoPC/Android+vet,ACK64/данные1200/26режимов+PCpool1..108+idleShutdownPASS;4platformcrossbuildPASS.
- [x] Историянамереннойплавности/ACKregressionизучена;csqttисследованагентомprimarysource,Noncommercialкоднекопировали,выводывpc/research/CSQTT-COMPARISON-2026-10-27.md.
- [x] PrivateWindowsZIP171networktestсновымnative/pinпроверен,manualHTTPSGET/SHA/sizePASS,OTA/сервер/активныйVPNсохранены.
- [ ] ПриёмкаСергеемнаегоОС/сети/сервере4:Gemini/ресурсыGoogle+видео;точныйсимптомвживуюещёнеподтверждён. НашPCбылнасервере3.


### Android: аудит и тестовая сборка (2026-10-27)

- [x] Logout/bootstrapactualmethodharnessRED3→GREEN4;identity/readinessgate/таймер/5сlogoutlimit.
- [x] Securityactualreceiver/integrityRED5→GREEN5;proof+asyncIO,backup/extractionoff,QR/API24compat,ProcessCompat.
- [x] JVM347/auth4/security5/tile18/LAN5PASS;Lint52→6остаточныхошибок;releasebuild/native28/4ABI/samecertPASS.
- [x] PrivateAPKcom.silent.vpn.audit171-audit-20261027установлена/запущенавэмуляторе,releaseintegrityOK;эмуляторзакрыт.
- [x] ManualHTTPSссылкаготова,полныйGET/SHA/sizePASS,OTAmanifestsunchanged,serverhealth/WDTTactive.
- [x] ПослеуточнениявладельцаTLSAPIнетронут;captchaSSLcancelОТКАЧЕН,вAPKпрежняякапча. Livecaptchaпроверканужнапередлюбымужесточением.
- [ ] Приёмканаустройствевладельца:вход/основнойVPN/выход/временныйVPN/таймер. Androidисходникизапушеныпоследующейкомандойвладельца27окт.


### Mac после перезагрузки (2026-10-26)

- [x] Подтвердитьlive:helperпослеребутаrunning,backupDNSотсутствует,Wi-Fi10.66.66.53.
- [x] ИсправитьpersistentDNSbackup/startuprecovery/legacyfallback;реальныйhelperRED2→GREEN6,scopedroute7/NodeMac21PASS.
- [ ] ОбновитьhelperнаMacипроверитьвосстановлениепослеребута;локальныйфикснепушился/несобирался. NumericIPconnectfailureотдельнонеподтверждёнисправленным.


### Выпуск 1.0.171 (2026-10-26)

- [x] BumpPC/iOS/OpenWrt/Keenetic171,Android171безbump;sourcepush4ветки/remoteSHAпроверены.
- [x] Собрать/опубликоватьAndroid/Windows/Linux/OpenWrt4CPU/Keenetic7CPU;14публичныхSHA/sizePASS,OTA170→171PASS,Mac170сохранён.
- [x] ВосстановитьпостороннийWindowsWIP;serverhealth/WDTTactivePASS.
- [x] ЖиваяGitHubPagesподтверждаетвсе5платформ171,Mac170сохранён.
- [ ] Mac/iOSсборкинаMac:версиия171,вWindowsнесобирались.


### Push персональных цен (2026-10-24)

- [x] По команде «пуш» commit/push шести веток: main 85f5000, android 13306b4, pc 1437914, ios ed8b6d9, openwrt f46155e, keenetic 4fab273; remote HEAD всех шести подтверждены.
- [x] Только целевые файлы, staged diff --check чистый, повторные Node-тесты 10 PASS; посторонний WIP сохранён, релизы/версии не менялись.

### Карточки с персональной скидкой / все клиенты (2026-10-24)

- [x] Android+PCWindowsMacLinux+iOS+OpenWrt+Keenetic:карточкатолькосвежаясервернаяquoteсpromocode,рублископейками,безкодабазоваяцена,послекодаrefreshprofile,expiry/accountguards,безредизайна.
- [x] Backendвалидныйpromo/checkвсегдаbindpending;invalidнеперетираетстарыйкод. Unit59PASS,canonicalselectedAPIdeploy/globalplansunchanged/WDTTunchanged/live7quotesrollbackPASS.
- [x] Android3unit+APKbuildPASS;PCrendererPASS/npm197PASS1SKIP;Nodeкарточки/роутерpayload10PASS;OpenWrtreleasepacking6PASS;Impeccablewebdetect0findings.
- [ ] Сборка/Swift-тестiOSнаMac(текущаясредаWindowsбезSwift/AppleSDK);исходники/testscriptготовы.
- [x] Исходники всех клиентов и backend запушены отдельной командой владельца, remote HEAD подтверждены.
- [ ] Пересборка/публикация пользовательских релизов отдельной командой, версии пока не менялись. TestAndroidAPK готов локально, на устройство не ставили.

### ЧЕЧИЛ: убрать лишние бонусные дни (2026-10-24)

- [x] Найтиунаследованныйextra_days1вреальнойБД(предыдущееутверждение0былонепроверенным),исправитьтолькоЧЕЧИЛна0подrowlock.
- [x] Проверить30%,firstonlytrue,лимит/счётчик/срок/активностьбезизменений;добавитьпроверкуextra_days0вproductioncampaignsmoke. Общийtrial3дня/старыйAPIконтрактнетронуты.

### ЧЕЧИЛ 30% / первая оплата (2026-10-24)

- [x] Уточнитьусловия:365дней,10000применений,все7тарифов,зарегистрированныебезуспешныхоплаттожеeligible.
- [x] Найтисуществующийнеиспользованныйкод(30/10000/0/0invoices),добавитьfirst_payment_onlyвмодель/DDL/adminAPI и eligibility/check→pending/checkout/reservations/counterrowlock/профильныеquotes.
- [x] Canonicaldeploy6appфайлов,health/kick/WDTT/4сотыPASS. Включитьусловиякодасexpiry24.10.2027 13:40MSK.
- [x] РеальныйprodSQLsmokeсоткатом:регистрация+check,все7скидочныхцен,платившему400/fullprice,smokeuser/paymentнеостались,use_count0,денегнепереводили.
- [x] Финальныйнабор58платёжных/промоHTTP/SQLиunitтестовPASS17.3с;отдельныйстарыйreferralMockStopAsyncIterationзафиксирован,неисправлялся. Commit/pushнеразрешались.

### Push ручного DIRECT-merge (2026-10-24)

- [x] Владелец подтвердил работу и разрешилpush;unit7+16PASS,commit22afc62ровно3целевыхфайла.
- [x] Pushorigin/mainуспешен,remoteHEAD22afc621432419844202e6fa888e2c9e572bc432совпадает;постороннийWIPневключён.

### sweb.ru / смысл whitelist-режима (2026-10-24)

- [x] Проверить liveAPI: normal sweb→суффиксru, catalog-test sweb/www/spaceweb отсутствуют;ya.ruвходит. ADBтелефоннеподключён.
- [x] По уточнению владельца объединить livecatalog с явным backendDIRECT;141ручнойдоменвошёл,1368suffix/910exact,VPNpriority сохранён,ru/su/xn--p1aiнеподмешиваются. Unit7+16/kickPASS,selectedserviceвыкладываетсяcanonical,afterverifyhealth/WDTT/globalpolicyunchangedPASS. СамswebвручнуювБДне добавлялся.

### Приёмка и push (2026-10-24)

- [x] Владелец подтвердил MAX/совместный режим; по просьбе убрать весь добавленный UI-текст, экран исключений byte-equivalent gitHEAD.
- [x] CleanUI build+17Androidunit/21backend PASS; удалить неиспользуемую UI-диагностику, не менять рабочую логику.
- [x] Commit d8636f8 Android и 98a3957 backend, только целевые файлы; AndroidpushPASS.
- [x] Оба push успешны: origin/android d8636f8, origin/main 98a3957; сверены remoteHEAD. Публичный релиз не выпускался.

### Изолированная Android-сборка каталога (2026-10-24)

- [x] После согласия владельца подключить opt-in `profile=catalog-test`, не меняя общий DIRECT: 910 exact / 1327 suffix, прежние 5 VPN-override.
- [x] Деплой только двух Python-файлов canonical deploy; health/kick/allowlist PASS, WDTT start и общая policy без изменений. Профиль проверен через живой encrypted relay телефона.
- [x] Изолировать package `.catalogtest`, кеш/asset, выключить release OTA; добавить native exact-match и видимую revision/число правил. Backend 5+16+5 PASS, native portable suite PASS.
- [x] Собрать APK 65337301 байт/SHA8ca9df98…32df, установить `.catalogtest`+test APK отдельно на Vivo. Release package/version/updateTime сохранены. Cache instrumentation1PASS; exact native тест на реальном AndroidPASS. Тестовое приложение открыто.
- [x] Владелец подключил тестовый VPN/RU: «список получен макс так и не работает». Live UI собственного test-пакета подтверждает «Подключено», 910exact/1327suffix/revision671b25815fe9 и «Список получен» (только после native ACK). Relay повторно PASS; native Android suite11PASS.
- [x] Владелец «ну так добавь совмесную работу»: реализовать в catalogtest сохранённые app-exclusions+RU, автоUID-exclude MAX, freeze редактирования и прежние bootstrap/overlay. Pure RED→GREEN17тестов, actual phone policy1PASS; APK65948897bytes/SHAcb3fba0c…700c6 установлен поверх test без очистки/смены версии. Release/server не менялись.
- [x] ЖивойVPN catalogtestOwnerUID10453, MAXUID10597 реально отсутствуетвUIDranges AndroidVPN;каталогчерезencryptedrelayповторноPASS. ПодтверждениепользователяпоработеMAXпослеперезапускаещёожидается,содержимоеMAXнеоткрывали.

### Серверные источники whitelist и автообновление (2026-10-24)

- [x] По выбору владельца реализовать только серверный source-catalog без SIM/телеметрии:2fixedGitHubисточника, exact/suffix/provenance, карантин/last-good/history/304/lock,6чобновление.
- [x] Unit16+routingpolicy5PASS, локальныйAPI401, realfetch/revisionstable; canonicalselecteddeploy4файла, чужойWIPнеснят/незагружен.
- [x] Проверить автоматическийлидерскийзапускнаУлье:2198имён/2237правил/5quarantine, protectedGETsources401, health200, WDTTбезрестарта, activepolicyexactunchanged;каталогНЕподключёнкбоевомуDIRECT.
- [x] Зафиксировать границы: источник не равен операторской доступности; предыдущий клиентский план после «стоп» не продолжать. Без отдельного согласования не публиковать каталог в действующую routing-policy.

### Улей: прочерки мониторинга 23 октября и жалобы на RU-обход (2026-10-24)

- [x] Подключиться read-only: все четыре cell-agent и их proxy health200, метрики доступны; WDTT active без рестартов. Три раунда чтения routing-policy на Улье и четырёх сотах дают одинаковую revision53945fdc…48e79, HTTP200.
- [x] Найти историческое окно: 25 отчётов unknown, внешних RU измерений0 (23окт08:07–21:17UTC), последние отсутствующие результаты pending, локальные пробы успешны. Прочерки отражают отсутствие данных Check-Host, не доказательство падения VPN.
- [x] Уточнение: MAX Android реально не работает, сейчас тоже; «последняя» Silent VPN, после полного отключения VPN работает. MAXmax.ru/oneme.ru уже DIRECT; точный номер версии/статусполучениясписка неизвестны.
- [x] Подключить VivoV2520AAndroid17 поUSB: Silentrelease171, MAX26.36.1; VPNactive/RUON/«Списокполучен», PrivateDNSoff, networkingMAXallow. Не отключатьVPN/неочищатьMAX, приватныеэкранынеснимать.
- [x] Получить текущий отказ: точный экран MAX«ОтключитеVPN/ЧтобыпользоватьсяMAX». WebMAX HTTPS200, nativeMAX→155.212.204.90 ипарныйSilent→физическийLTEESTAB; втомжеAPK разобран app-level VPNgate ChatScreen/delegate→getActiveNetworkCapabilities.hasTransport(4). DomainDIRECT не скрываетVPN-признакAndroid.
- [x] Владелец сам подтвердил контрольный GREEN: «при исключении все работает». Полное исключениеMAX устраняетэтототказ, app-levelAndroidVPNgateподтверждён; агентнастройкинетрогал/неоткатывал.
- [ ] Согласовать автоматическое UID-исключениеMAX при RUON и только затем реализовывать/проверять. Продуктовыйфикс, сборка, публикация и серверныеизменения не выполнялись.

### Публикация готовых Mac DMG 1.0.170 (2026-10-22)

- [x] Дополнить публичное описание GitHub Release v1.0.170 пунктом macOS: DMG для Intel x64 и Apple Silicon arm64; повторное чтение подтвердило изменение, файлы не затронуты.

- [x] Найти пользовательские x64/arm64 DMG в releases, проверить UDIF trailer и SHA256; без пересборки и смены версии.
- [x] Обе Mac170 архитектуры опубликованы в OTA/GitHub/Pages; backup /app/update/backups/mac-20261022T104812Z. Полные публичные SHA256/размеры, OTA169→170 по архитектурам, OTA170 без повтора, Pages/health/WDTT PASS; другие платформы сохранены, временные загрузки удалены.

### Mint: ошибка OTA168→170 «не Linux AppImage» (2026-10-22)

- [x] ВоспроизвестиDEBотказвреальномvalidatorиAppImage-onlylauncher,подтвердитьдистрибутивMint.
- [x] DEBvalidation/installчерезpkexecdpkg,legacyAppImageсохранён,success/cancel/quotePOSIXпроверены,Node194PASS1SKIP;push e2675b9/75b146e.
- [x] СобратьLinux170безbump119475052bytes/SHA490dd87d...bb8b8d,asar/version/integrityPASS.
- [x] ПубликацияLinux170/Pages119475052/полныйпубличныйGETSHA490dd87d...bb8b8dPASS,health200/WDTTactive;Mint168даныссылкаDEBиsudoaptinstallдляоднократнойручнойустановки.

### Mac: RU ON ломает все российские сайты (2026-10-22)

- [x] Получить подтверждение владельца: Mac, любые RU; OFF только обхода при живом VPN возвращает доступ, зарубежные работают и ON.
- [x] Получить Mac DNS signal: RUya.ru→SERVFAIL0мс,foreignexample.com→NOERROR130мс,curlRU→resolvefailure. RU DNSветкаотказывает;точныйOS/маршрутпоканеизвестен.
- [x] Mac physicalDNSprobe: bounden0→externalDNSerrno51, +LANsource→errno65; gatewayDNSrcode0. LocalAddrсампосебенеисправляет;нуженреальныйвнешнийDIRECTмаршрут.
- [x] LiveMac: scopedlookupnotintable→addscopeddefault→RU DNSNOERROR27мс иHTTPS302captcha безVPNrestart. Подтвержденаmissing physicalscopedroute.
- [x] Заменитьno-opMacprotectнаownedscopeddefaultlifecycle;realhelperPythonRED→GREEN7/Node190PASS1SKIP;pushd75d511,remoteHEADmatch,версии/Linux/serverбезизменений.
- [x] Приёмка Mac: после выдачи d75d511 владелец подтвердил «отлично все работает». Работа обхода подтверждена пользователем; отдельный live cleanup/смена сети не описаны, им PASS не присваивать.

### Linux/macOS: автоматический обход российских сервисов (2026-10-22)

- [x] Реализовать общий native RU-режим для TUN/utun, физический DIRECT, live policy ACK и возврат DNS/ручных исключений.
- [x] Проверить реальный kernel TUN + encrypted WG в изолированных Linux namespace: OFF/ON, foreign/VPN override, стабильный TCP и PID; Node/Windows Go/vet, cross-build Mac Intel/ARM.
- [x] Сохранить текущую 1.0.170, собрать Linux DEB119472972 байта; SHA256605b04717adbb788238717813f6e04966de9bb9b98b3fdc979d07cfacac98fe3. Файлы из пакета прошли kernel fixture.
- [x] Push pc: 9f1591b + b094e60 (Mac utun selection); чужие Windows Firewall WIP не включены.
- [x] Linux170 заменён в OTA/GitHub v1.0.170; Pages JSON119472972, полный публичный GET/SHA совпал, check170→availablefalse, health200/WDTTactive. Backup /app/update/backups/linux-ru-20261022T082835Z; Mac пользователь собирает сам, настоящий utun здесь не проверялся.

### Рекламный акцент: обход белых списков / технологии (2026-10-22)

- [x] По требованиювладельца добавитьобходбелыхсписков,WireGuard/VKTURN/DTLS в текст и анимированнуюполосу; пересобратьwhitelistZIP,сохранитькомпозициютекстсверху.


### Telegram: узкая полоса под текстом (2026-10-22)

- [x] Вместо квадрата сделатьанимированнуюполосу4:1какплашкаСергеева, готовыйZIP/превью/подпись и инструкцияперемещенияподписивверх,безпубликации.


### Собственная короткая реклама Telegram (2026-10-22)

- [x] По старому посту подготовить компактную анимацию12с, картинку и готовуюподписьсURL, объяснитькликабельностьTelegram; готовыйmarketing/Silent-VPN-Telegram-ad.zip,безпубликации/коммита.


### Реклама: исправление логотипа (2026-10-22)

- [x] Убрать растянутый знак126x184 и отдельный наборS, применить единый квадратныйSVGизконтуров во всех MP4/GIF/PNG/WebM/HTML; пересобрать и проверить новыйlogo-fixedZIP.


### Реклама: оформление как на сайте (2026-10-22)

- [x] По замечанию владельца визуально проверить сайт и полностью переделать медиапакет в бело-чёрном стиле: новый site-style ZIP и проверенные MP4/GIF/OBS.


### Рекламные материалы для Владимир Сергеев ТВ (2026-10-21)

- [x] Изучить доступные связанные публичные профили, подготовить предложение 1–2 аккаунта + 30% по промокоду блогера, тексты и реальные MP4/GIF/OBS материалы; ZIP в marketing/.
- [ ] После ответа блогера согласовать слово/срок/тарифы/продления скидки, срок и устройства бесплатных аккаунтов, объём интеграций и допустимость размещения; только затем активировать предложение и публиковать.


### Android 1.0.171 релиз (2026-10-21)

- [x] Bump 170→171, assembleRelease+verify native28, push origin/android 12cd264.
- [x] OTA deploy_release + GitHub v1.0.171 + releases.json (raw); APK SHA caef2130… verified; wdtt не трогали.
- [x] Pages rebuild через Hive token; `silentvpn3.github.io/releases.json` отдаёт android 1.0.171.

- [ ] ГосуслугиAndroidVPNwarning20окт:VPNНАтелефоне;владелецподтвердилwebбезпредупреждениясVPN+RUON,вappwarningесть. Базовыеhostgosuslugi/esia/epguпокрытыDIRECT,RUрежимоставляетTUN. ДалеефактическиеappAPI/маршрут/проверкаVPNименноеговерсии;adbdevicesпусто. Appvswebне доказываетсистемныйдетектор;данныенеменялись.

- [x]20окт: проверитьиобъяснитьобластьдействияAndroidRUсписка:сайтыиприложенияподоменам,нонескрытиесистемногоVPN;предупреждениенеподтверждаетнипотерюобхода,никонкретныйметоддетекта. ДлядальнейшейдиагностикинужныназванияappиVPNтелефон/роутер;измененийнет.

### Расширение серверного списка из whitelist GitHub (2026-10-20)

- [x] Проверить актуальнуюproduction112DIRECT/4VPN, найтипрофильные hxehex/kirilllavrov, сохранитьpinnedснимки/ограничения; готовыеblockedспискинеимпортировать.
- [x] Отобрать31недостающийсуффиксбезобщиххостингов/новыхтрекеров/удалённогоFlashscore;31DNSPASS, все4VPNoverrideипрежние112DIRECTсохранены.
- [x] Применить112→143черезsave_policy,rowlock/revisionguard,backup;publicHTTPSи3резервныхcellproxyexactmatchPASS,health0.003с/WDTTactive. Однаcell9100сПКURLError,неоснованиедлярестарта/переключения.
- [x] Заметка/provenance/receiptсохранены;пересборка/commit/push/изменениеверсийне требовались,клиентыполучаютобщийсписокпериодическимrefresh. Доступность конкретногооператораинекаждогоappне гарантировать.

### Huawei MatePad: вылет на Wi-Fi (2026-10-19)

- [x] Уточнить crashvsDNS и модельBAH4-L09/HarmonyOS2по фото; SDKневыдумывать.
- [x] Проверить SDKmetadata/docs: DHCPgetterAPI30, а в170/wifi-fixguardAPI29; actualcompiledloopREDWiFi/EthernetAPI29,cell/API28/API30PASS.
- [x] Минимально исправить guardQ→R; добавить android/scripts/test_lan_api_compat.py доfix.
- [x] originalloopGREEN5cases, JVM337/deviceAPI36 13PASS; signedreleasefix2/безbump/подпись4ABIпроверены; install-rPASS; отдельнаяручнаяHTTPSссылка с полнымGET/SHAverified, прежнийURLсохранён, OTAmanifestнетронут.
- [x] Владелец подтвердил: fix2заработал на проблемном планшете; livecrashstack не получен, приёмка со слов владельца.
- [x] По явному «запушь» origin/android2d10b94:5целевыхфайлов, remoteSHAсверен, WIPсохранены, безOTA/новойсборки.

### Android 1.0.170: жалобы на Wi-Fi (2026-10-19)

- [x] По запросу дать внешнюю ссылку: отдельный /update/manual APK, полный HTTPSGET/SHA256PASS, OTAmanifest неизменен.

- [x] Сопоставить релизный APK SHA с кодом: DNSprepend router/gateway и непереданные LANexclusions введены ea228d5, отсутствуют в169baseline.
- [x] Проверить existing REDартефакты3mainVPNtests и повторить GREENна API36/чистом emulator5592:3PASS, build+JVM PASS. Сохранить verified-findings.json; existing WIPнеперетирать.
- [ ] Отдельная приёмка на проблемном Wi-Fi/Huawei/Дом.ру: скриншоты не показывают DTLS/UIошибку; не объявлять исправленными все жалобы без trace.
- [x] По отдельной просьбе собрать releaseбезbump: releases/SilentVPN-release-1.0.170-wifi-fix-20261019.apk,43293903bytes,SHA bf43ccfe…; подпись/native/4ABIпроверены, установкаповерхстарого170/API36PASS. Для ручной рассылки владельцем, безpush/OTA.

### RU-обход приложений (2026-10-19)

- [x] Уточнить scope по явной поправке владельца: только автоматический RU-режим/серверная политика; ручной ЧС не является решением и больше не запрашивается.
- [x] Записать4точных Android packageID из фото; сверить официальные сайты приложений с production policy (9/9 проверенных основных hostDIRECT, revision81d97fcc...).
- [ ] Получить ответ о зелёном «Список получен» и точном сообщении Госуслуг в RU ON; проверить доставку/применение актуальной политики либо фактические вспомогательные endpoint. Подключённого adb нет.
- [ ] Воспроизвести отказ автоматического режима и исправить подтверждённую причину, сохранив VPN/старых клиентов/пользовательские overrides. Текущий coverage не доказывает работу приложений; код/сервер/APK пока не менялись.


### Онлайн сессий одного admin-аккаунта (2026-10-18)

- [x] По новому «пуш» commit+push backend origin/main21e5d58:8целевыхфайлов, regression PASS, посторонние WIP сохранены.

- [x] Воспроизвести: Android API8сессий/allfalse, реальный PC WG handshake на соте4; точный GETCONF ref совпадает с admin PC.
- [x] Причина: wdtt соты4 без online backendURL/secret, DB статус false и старый livepub; не клиентский фильтр списка.
- [x] Unit RED→GREEN для профиля/config bundle, точных refs, legacy keys, stale/bootstrap, кеша/concurrency/failure.
- [x] Полный preflight15наборов; canonical selected deploy4Python+agent source; все4агента build52640c61818b71f9. Android native GET → PConline/count3/8rows, MainViewModel count3; health/DNAT/WDTT PASS, kick0.
- [x] Live GREEN записан, память/API обновлены. Новые commit/push/пакеты не делались.

### Android: после установки видна одна сессия (2026-10-18)

- [x] Read-only сравнить USB MainViewModel, фактический authenticated native VPN GET и DB:1/1/1, один и тот же аккаунт.
- [x] Сверить ПК:8сессий у другого аккаунта (masked v6***@gmail.com против si***@bk.ru).
- [x] Владелец подтвердил проблемный аккаунт v6***@gmail.com. Единственная запись Android создана12.10, до нового APK18.10.
- [ ] Уточнить конкретное другое ожидаемое устройство и вход на нём в v6***@gmail.com; проверить его фактическую регистрацию/свежий профиль. На доступном USB потери строк между API и UI не обнаружено, код/транспорт не менялись.


### Сессии всех клиентов и белые списки (2026-10-18)

- [x] По «пуш» опубликовать только сессии: android d0942b5, pc e8606bc, ios c6cbc2f, openwrt 54f4cbe, keenetic 833b00f; remote HEAD всех5 проверены, без OTA/deploy.

- [x] Воспроизвести native403 для методов сессий и гонки/откат к кешу PC; исправить Android native relay, PC и обе панели, сохранить main VPN.
- [x] iOS: tunnel-first API, обновление списка/ошибки/rename/delete/self logout; Swift harness для Mac подготовлен, сборка на Windows не проверена.
- [x] OpenWrt/Keenetic: восстановление истёкшего access по refresh для сессий, без стирания входа при временном сбое и без восстановления после logout.
- [x] Проверить encrypted WG+TCP, Kotlin Retrofit на отдельном эмуляторе, JVM/PC/router tests, desktop/mobile панель. Без push/OTA/деплоя.
- [ ] Приёмка на физическом Android в мобильном whitelist: два клиента видят друг друга, rename/delete доходят через основной VPN без его перезапуска.
- [ ] Собрать и проверить iOS на Mac; Windows/Linux/macOS и роутерные установочные пакеты с этим исправлением ещё не публиковались.


### После публикации Android: уточнить RU-обход (2026-10-17)

- [x] Android e84766a запушен,remoteHEAD совпадает; Flashscore работает после удаления DIRECT — подтверждение владельца.
- [x] Сервер уже содержитru/su/xn--p1ai,FlashscoreDIRECTнет,пользовательскиеVPNoverrides сохранены.
- [x] Владелец ответил «отбой вроде работает»: возврат правил отменён, дополнительных изменений сервера/кода/APK нет. Сохранить рабочее состояние, продолжение завтра.

### Android: получение списка обхода через VPN и зелёный статус (2026-10-17)

- [x] Загрузка по существующему native WG relay после готовности VPN; без overlay/нового peer, обновление stdin/ACK.
- [x] «Список получен» только после загрузки + применения; ошибка/ожидание/старый кеш различаются, OFF отменяет поздний ответ.
- [x] RED→GREEN loader при блокировке public URL; реальный native ACK без смены PID;25 native и12 device регрессий PASS.
- [x] Финальный debug APK73921310 байт,SHA256 fde110ba488772211dbb2511fa24053ff85b3e4799105a0ee9bc1cf4169b1d78:4ABI/подписьv2,public HEAD+полный GET/SHA PASS. Отдельная ссылка https://89-125-188-100.nip.io/update/debug/ru-policy-vpn-20261017-fde110ba4887/SilentVPN-debug-1.0.169-ru-policy-vpn-20261017.apk;OTA/списки/серверные сервисы не менялись,пуша нет.
- [x] GDZ заработал после нового APK — подтверждение владельца2026-10-17.
- [x] Flashscore заработал после самостоятельного удаления его доменов из DIRECT — уточнение владельца2026-10-17.
- [ ] Проверить восстановление при смене сетей на физическом телефоне в мобильном whitelist.

### Аудит доставки обхода при мобильных whitelist (2026-10-17)

- [x] Подтвердитькод/реальныеклеточныеproxy:3cell200сrevisiond0868f2a...,1timeout;hive200. Этиhostпробынеmobileproof.
- [x] AndroidреальныйrefreshподсимулированнымblockedWAN→RED,oldcacheнесменилсядажепридоступномVPNrelay. opt-inRussianPolicyDeliveryProbe,logru-policy-delivery-20261017/android-blocked-wan-red.log.
- [x] NativeotaHandlerpolicyGET→403доupstream,отдельныйGoRED. Routerfallback/cache2shellPASS;VPNpriority2nativePASS;PC/iOS/Keenetic/staticselectionаудит.
- [x] Учестьтекущийserver:ruсновавDIRECT,VPNтолькоrdp-onedash.ru,GDZ/Flashscoreoverridesнет;непереписыватьпользовательскиеправила. Сохранитьfindings.json;ownedemulatorзакрыт,productionне менялся.
- [ ] Исправитьcontrol-planeдоставкучерезсуществующийVPNrelay/выбраннуюсоту+WANfallback;retryпослеtunnelready ивидимыйsource/revision/ошибка;проверитьRED→GREEN/ACKбезсменыWG/TUN.
- [ ] Проверитьactivepolicyrevision/реальныйGDZиFlashscoreнателефоне,только затемобъявлятьживойсбойисправленным.


### Удалённые сервисы всё ещё частично DIRECT: мобильные whitelist (2026-10-16)

- [x] Учесть, что ПК не воспроизводит мобильные белые списки.
- [x] Свежий serverpolicy + реальный Go russianDomain: GDZ→DIRECT из-заru;Flashscore root→VPN,lsapp.eu/медиадомены→DIRECT. Артефакт .playwright-mcp/ru-effective-policy/result.txt.
- [x] Убраны3общиезоны+4FlashscoreAPI/mediaчерезsave_policy+rowlock/revisionguard;DIRECT106/VPN2,revisionf51aaacb133a89267e978df86cd2018accef980737a98c2ae13fb94c5091d753;backup/PublicGET/health/WDTT PASS. matcherRED→GREEN,5backend+3NodePASS;fallbacksource3клиентов+backendобновлён,новыхAPK/pushнет.
- [ ] ПроверитьполучениеновойrevisionнаAndroidвмобильнойwhitelistсети;необъявлятьliveGDZ/Flashscoreисправленнымибезпроверки.


### Реальный отказ RU ON остался после v3 (2026-10-16)

- [x] Признать v3 неуспешной для GDZ/Flashscore; shared-IP/kernelGREEN не считать основным livefix.
- [x] ADB пуст, задан USB-вопрос; publicpolicy/directзависимости иhostbaselineGDZ200 записаны. Сервер не менялся.
- [x] Локально откатить v3aliasrouting кv2baseline, сохранитьv3snapshot; iOSdiffубран. Полная компиляция AndroidGo testbinaryPASS, новыхAPK/install/pushнет.
- [ ] Снять реальный ON/OFF сбой на телефоне: DNS/соединения, activepolicyrevision, UID/appmanualполитика. Ответ наUSBвопросожидается.
- [ ] Только после liveRED: откатить виновную часть и проверить реальную замену, затем APK. V2иV3невыдаватьзаисправление.


### Android RU candidate3: shared-IP kernel RED→GREEN (2026-10-16)

- [x] Удалить IP-only классификатор, заменить domain fake-IP198.19/16, defaultrealIPWG, CNAMEflatten, VPNproxycachedaliases на том жеWG, ручныеbrowserUIDправилапослеOFF.
- [x] Private durablealiascache0600/noBackup,неблокироватьroutingstorageIO;cachefull/errorfallbackWG;тумблербезсамостоятельнойзаменыTUN;healthsentпофактическомуVPNproxy.
- [x] 332JVM/31native+workerSKIP/17device,7portableiOScompat;финальныйkernelнаAPK1.181/1.642secPASS;4ABI/signaturev2;APK73950638SHAad7a69085f041e8ce4d81c41b0f38cec4639fc1ac155ab3065ad4c7b20d427f3.
- [x] Повтор17нафинальномAPK51.622secPASS,uploadv3serverSHA/HEAD200/полныйpublicGET73950638/SHA PASS;провереннаяссылка https://89-125-188-100.nip.io/update/debug/ru-domains-v3-20261016-ad7a69085f04/SilentVPN-debug-1.0.169-ru-domains-v3-20261016.apk . Ownemulator/fixtureзакрыты,OTA/серверкод/commit/pushне менялись.
- [ ] ЖиваяпроверкаFlashscore/gdz/ChatGPT/2G/3Gнафизическомтелефоне:USBнет,невыдаватьkernelGREENзафактполногоисправленияреальногосбоя.


### RU ON ломает foreign/Flashscore/gdz.ru: проверка реального Android data path (2026-10-16)

- [x] Новый отчёт: при RU ON ломается связь с ассистентом, Flashscore и gdz.ru даже после server VPN override; OFF восстанавливает без ручного VPN reconnect. Physical adb отсутствует; async-вопрос про место редактирования правил пока без ответа.
- [x] Public policy уже VPN7 (Flashscore4/gdz-raketa.ru/gdz.ru/rdp-onedash.ru), revisionc61fbe1c1faff044cf814cdc77435cf19664fc537159d9259834d8cc6fba896f; DIRECT113.
- [x] Создан KernelRoutingDeviceTest: отдельный package UID10090, Android libc DNS, реальный TUN/WG и host DNS/HTTP fixture. OFF baseline/WGforeign/RUDIRECT/explicitVPN проходят; неизвестный foreign на том же IP что RU уходит DIRECT (REDroute=direct вместоVPN). Прежний IP-based classifier подтверждённо нарушает defaultVPN. .playwright-mcp/ru-kernel-baseline-red.log.
- [x] IP-классификация заменена domain alias198.19/16 с VPNproxyдляcachedalias;policy/toggle/restartkernelGREEN. Candidate3APKсобран иpublicdownloadпроверен,см.верхнийблок;candidatev2backupсохранён.

### Candidate2: VPN/DIRECT recovery пересекаются; Flashscore на лого (2026-10-16)

- [x] Зафиксирован реальный отказ candidate3ef1a8eb на2G/3G; заданы RU-mode/USB вопросы, физического adb нет.
- [x] RED на missing ACK блокирует VPN; RED на второй callback повторно сбрасывает DIRECT во время WDTT restart. Прежняя последовательная ветка сервиса откатана, новая независимая bounded задача с Process/session/Network+одним epoch на retry; дедуп pendingrestart, реальный новый RAT/link/gap не глушится.
- [x] DNS RED: задержка1.8с, игнор carrier DNS, timeout/queuefull без ответа. Исправлена Android DNS-реализация: текущий LinkProperties DNS+fallback,4с/12с, cancellation, SERVFAIL вместо молчания; native suite25PASS.
- [x] Финальные 332JVM/25native/16device PASS,4ABI/signature, temporary DEBUG удалён. В общем fixture была реальная смена default Network101→100 после предыдущего TUN: тест теперь ждёт стабильную сеть для своего сценария, productionguard/6с не ослаблены. APK releases/SilentVPN-debug-1.0.169-ru-recovery-v2-20261016.apk, SHA25639010f3e0f7a88cf8bf84ce59dc2dc33600c50fbf37141916a5f684254ffce33.
- [x] По «где пересобранный APK» отдельный v2 загружен в `/update/debug/ru-recovery-v2-20261016-39010f3e0f7a/`; serverSHA/HEAD200/полный publicGET73921166 байт/SHA совпали, MIMEAPK; receipt .playwright-mcp/ru-debug-v2-download-receipt.json. Старый файл/OTA/manifest сохранены. Свой эмулятор закрыт, commit/push не выполнялся.
- [ ] Проверить actual Flashscore/2G/3G при появлении USB, полную реальную исправность пока не заявлять.

### Прямая ссылка на debug APK для телефона (2026-10-16)

- [x] По явному запросу «куда-нибудь залить для скачивания» проверен локальный APK 73917996 байт / SHA2563ef1a8eb069edca50c607748e7aa8025030df1e64e067922e319dc0922e41d41.
- [x] Загружен отдельный файл в существующий public `/update/debug/ru-recovery-20261016-3ef1a8eb069e/` через SFTP `.part`→rename; серверный SHA256, публичные HEAD200/полный GET73917996 байт/SHA256 совпали, MIME application/vnd.android.package-archive. Receipt .playwright-mcp/ru-debug-download-receipt.json. Manifest/OTA/сервисы/исходники не менялись, commit/push не делался.

### Android сначала: восстановление RU DIRECT после физического обрыва (2026-10-16)

- [x] Реальный native subprocess + TUN FD + WG: RED на зависшем DIRECT после physical blackhole, GREEN после смены network context; WG/TUN/свежий DIRECT/повтор epoch/refresh сохранены.
- [x] Локальный private network_epoch/ACK, отмена физических TCP/UDP/DNS, сохранение targets; confirmed network→service bridge, VALIDATED/VPN-only failure не сбрасывают DIRECT.
- [x] Полный Android Go suite, JVM и первая сборка PASS.
- [x] Финальный service→живой native PASS; 332JVM/21Go(+служебный worker SKIP)/15instrumentation PASS, UDP приложения после reset получает новый физический сокет. Подпись v2/4ABI raw→merged/stripped→APK проверены. APK releases/SilentVPN-debug-1.0.169-ru-recovery-20261016.apk, SHA2563ef1a8eb069edca50c607748e7aa8025030df1e64e067922e319dc0922e41d41. Свой эмулятор закрыт.
- [ ] Проверка на физическом Vivo: сейчас не подключён, исходный отчёт «всё» пока не подтверждён как полностью устранённый; особенно потеря без Android network event остаётся предметом живой диагностики.
- PC/роутер пока только план диагностики, исходники/пакеты/сервер не менять; push текущего исправления не запрошен.

### Обход RU: пользователь сообщает полное зависание доступа (2026-10-16)

- [x] Уточнено: перестают работать «все» приложения/сайты; помогает выключение только RU-тумблера. Конкретные имена и связь со сменой сети не уточнены; не переспрашивать то же самое без новой необходимости.
- [x] Проверен переносимый фактический core Android router/Direct/OTA: изолированный реальный WG blackhole ломает WG-запрос, но сохраняет старое и новое DIRECT TCP; возврат того же WG работает. Команда/лог: .playwright-mcp/ru-server-loss-probe.log. Это не воспроизведение пользовательского зависания на Android/OEM.
- [ ] Поймать реальный сбой и отдельно проверить DNS, физические DIRECT-сокеты/событие смены сети и общий TUN. Сейчас adb devices пуст, подтверждённой первопричины нет.
- Пользователь обсуждает идеи «обход внутри VPN». Рекомендация: один интерфейс и независимые WAN/VPN пути, восстановление DIRECT/DNS на смене сети и по активному застрявшему трафику; не переносить RU на тот же зарубежный сервер как универсальное решение. Производственные файлы/сервер/сборки/push в этой диагностике не менялись.

### Общий приоритетный режим российских сервисов (2026-10-16)

- [x] Android/Windows и исходники iOS: первый тумблер, глобальный приоритет, сохранение и возврат обоих ручных списков/режимов; bootstrap/overlay сохранены
- [x] Validated server/cache/fallback117/1, VPN override выше DIRECT; native DNS/WAN и ACK без замены WG/TUN, стабильные длинные соединения; роутеры не менялись
- [x] Проверки331JVM/18AndroidGo/14device,176Node+1skip/30WindowsGo/20finalintegration,7portableiOS; PC UI265px ON/OFF; финальный APK проверен на отдельном эмуляторе
- [x] Debug APK3a1a1934 и Windows ZIP153d3103 готовы в releases; подпись4ABI/asar/native/integrity PASS; emulator/logcat/Vite закрыты, Vivo не менялся
- [x] По «запуш всё»: Android2696f48,PCd3ce7cf,iOSa69fb3c; exactremote=HEAD для всех3, LF/noBOM/diffcheck; посторонние Android/PC WIP сохранены, iOS с необходимой локальной основой проекта
- Ограничения: iOS Xcode/iPhone требуют Mac; Linux/macOS native-режим пока не подключён и тумблер скрыт; DoH/DoT/hardcoded IP остаются в VPN. Сервер/OTA/release не публиковались.

### Android: регрессия восстановления после a54004c (2026-10-16)

- [x] Проверить установленный debug APK на Vivo: SHA256 совпадает с выданным APK; записать live logcat без изменения сети
- [x] Воспроизвести реальным SilentVpnService ложный STOP по одному validated_after_gap: 2 device tests,1 FAIL
- [x] Откатить нерабочую сетевую реализацию a54004c локально, сохранив плитку и прежний WIP
- [x] Проверить цепочку сервиса и данные: service→STOP RED, обратный RED на f7e94c4, реальный encrypted-WG blackhole; на Vivo разрешённый обрыв10с, новое восстановление автоматически одним WDTT restart с сохранением WG/TUN
- [x] Новый network/data recovery: 331JVM,18tile,10native,11device PASS; Vivo candidate установлен и проверен, финальное обновление c97d79 отменено системным установщиком (владелец готов подтвердить следующий запрос)
- [x] Устранить дополнительно пойманное пересоздание WG/TUN фоновым DNS site-bypass refresh: реальный native RED→GREEN, private stdin/ACK, прежняя TCP-сессия сохранена; повторная callback setup также RED→GREEN
- [x] Финальная сборка: 331JVM/18tile/12device/11native PASS,4ABI/signature; APK32223262 установлен на Vivo и повторно считан с совпадающим SHA
- [x] Владелец включил VPN вручную после tool-policy отказа am start; финальный data-off10с: авто-восстановление одним WDTT restart, WG/TUN23065 сохранён, upstream ответ0.338с; до11:47:38 повторов нет. Реальная поездка между вышками не выполнялась
- [x] Commit+push Android901f98a по исходному разрешению; точный remoteSHA=HEAD0/0,33filesLF/noBOM, прежние version169/app.zip/logs сохранены; emulator/logcat закрыты, VPN оставлен включённым

### Применение дополненного DIRECT-списка (2026-10-16)

- [x] Проверить45кандидатов; отсеять4спорныхзаписи, заменить storage-root на3конкретныхbucket-hosts:44добавления.
- [x] Сохранить серверную политику72→116 под row-lock/revisionguard с backup; все ручные записи иVPNoverrideGDZ сохранены, publicGET/health/WDTT PASS.
- [x] Применить на нашем роутере без отключенияVPN и без потери151learnedDIRECT-IP/1VPN-IP; revision116получена, DNS/nft/WAN дляVK/Okko/Ozon PASS, policydaemonработает. Пересборка/commit/push не делались, автоимпорт не включён.

### Готовые GitHub-списки российских сервисов (2026-10-16)

- [x] Найти DIRECT-источники и сравнить с production72: kyoresuas ru-standard1638,1511уже покрыто,45дополнительных суффиксов-кандидатов; существующие ru/su/рф иVPNoverrideGDZ учитывать.
- [x] Проверить ограничения plain suffix/2000 записей, сохранить pinned snapshot/сравнение/заметку с источниками; без импорта в боевую политику, сборок, push или deploy.
- [x] По «делай» проверить спорные shared-cloud/Habr/рекламные записи и применить44добавления на сервере/роутере, сохранить ручные правила иVPNoverrides; без пересборки клиентов.

### Публикация исправленного OpenWrt170 (2026-10-16)

- [x] Установить исправление на наш роутер с backup/rollback и сохранением аккаунта/VPN; сверить33 файла с пакетом, проверить реальный fw reload и сохранение обоих nft sets, очистить staging.
- [x] Push исходников footballpredictions/Silent: OpenWrt b88a027 и Keenetic bc61fe2; Keenetic не собирать/не публиковать.
- [x] Полная сборка четырёх OpenWrt170, 146 tests/upload validator4 PASS; публикация server update + GitHub Release, Pages6371761, production4/publicSHA4/PACKAGEidentity4 PASS. Версия не менялась, другие платформы сохранены.
- [ ] Наблюдение на телефоне после смены сервера: Flashscore без ручного переключения обхода; если повторится краткая пауза, зафиксировать время и транспорт/маршрут. Установка и автоматические проверки завершены, отсутствие всех пауз не утверждать.

### Обход после смены сервера и краткие паузы (2026-10-16)

- [x] Уточнить Flashscore; воспроизвести потерю learned IP, ложный connected при ошибке обхода и блокировку writer сетевым fetch.
- [x] Локально исправить OpenWrt: snapshot/restore при fw reload и reconnect, кеш без лишнего network wait, проверка ошибок, уникальный tempfile для параллельных загрузок. Перенести применимое сохранение/restore в Keenetic без сборки/публикации.
- [x] OpenWrt полный suite145 + финальный policy22 PASS; Keenetic Go tests/Linux vet/9 network tests PASS. Старый dist Keenetic не обновлялся, artifact/source mismatch зафиксирован.
- [ ] После разрешённой установки проверить Flashscore после смены сервера на устройстве; отдельно поймать паузу на несколько секунд и проверить маршрут/транспорт. Сейчас HTTPstatus стабилен, роутер не изменён. Push/release/deploy не запрошены.

- [x] Okko: уточнено, чтосбойувладельца(телефон+ТВ); найденыexactлоготипыАстонВилла/Фенербахченаstatic.okko.tv,обаGET200;2CDNedgeIPтакже200,локальныйроутер170VPN/обходON.
- [ ] Проверить2конкретныхpublicimageURLнабольномтелефонечерезWiFi;дальшедиагностироватьпоHTTP/DNS/route илиappcache,безновыхдоменныхсписковнаугад(2026-10-14).

- [x] Okko: футболзаработалсновымидоменами; проверитьwebкартинки/static.okko.tvиактуальнуюproductionполитикуread-only — прямоймаршрутвспискеесть,14imageHTTP200наweb.
- [ ] УточнитьустройствоивосстановлениекартинокпослеполногозакрытияOkko;еслисбойостаётся,получитьдомен/ошибкуконкретногопотокаизображений.Дополнительныедоменыбезданныхневыдумывать(2026-10-14).

- [x] OkkoSport: проверитьофициальныйсайт/егоhostnamesиDNSlive-sport;датьokko.tv+okko.sportдлясуффиксногопрямогосписка,безизмененияbackend; не обещатьполныйсписоквсехвидеопотоковбезихлога(2026-10-14).

- [x] По«пуш»опубликоватьТОЛЬКОSSLfallbackинструкции:landingmain9a44348,6additions;9прежнихKeeneticadditionsсохранитьлокальнонепубликуя(2026-10-14).

- [x] Лендинг: добавитьвшаг03условнуюSSL/сертификатподсказкуископируемуюHTTPкоманду,помогшуюСергею;RU/EN/desktop/mobile/diffPASS. Локально,безpush;прежняянеопубликованнаяKeeneticзаметкасохранена(2026-10-14).

### Публикация исправления Cudy/WWAN (2026-10-14)

- [x] Source OpenWrt0e25e63 pushed; полнаяканоническаясборка4CPU170, uploadvalidator/совпадениеfixв4архивахPASS.
- [x] По уточнениюKeeneticТОЛЬКОисходники:6ba8a7b committed/pushed, OTAURLисправлен/testPASS. НЕсобирать/НЕпубликоватьпакетыKeenetic.
- [x] Завершить публикациюТОЛЬКО4OpenWrt170: servercheck/download4PASS,publicPages/4SHA256PASS,landingmain93f4b5a; прочиеплатформы/landingWIPсохранены,keeneticentryнет.

- [ ] После повторной установки исправленного170 Сергеем получить проверку российскихсайтовсобходомчерезегоwwan0. На170новойOTAкнопкинетиз-затогоженомераверсии; роутерыавтоматическинеобновлять.

### Cudy WWAN: подтверждённый обход через выключенный eth0 (2026-10-14)

- [x] Получить включённый snapshot: rule162 есть, defaulttable162eth0linkdown против mainwwan0; причина найдена, повторные диагностическиезапросы ниже больше не нужны.
- [x] Локально исправить динамическийWAN/шлюз, ошибкиroute/rule и rollbackUCI+CGI503; red→green16целевыхtests.
- [x] ПроверитьKeenetic: nativeNDMdirectRETURN уже не имеетOpenWrtпредположенияwan; добавленregression,12networktestsPASS, productionкодсохранён.
- [x] ПолныйOpenWrtпрогон на корректномGit/bin/sh:137PASS/0skips; Keenetic12networktestsPASS; целевыеdiff-checkPASS.
- [ ] Доставить подготовленноеисправлениеСергею черезотдельнозапрошеннуюпубликацию/обновление и проверитьегоWWANсвключённымобходом. Сейчасбезcommit/push/сборки/деплоя.

- [x] Уточнение Сергея: предыдущийsnapshot снят при ВЫКЛЮЧЕННОМ обходе; пустаяtable162/нетmarkrule/chainrules — норма, не ошибкаapply.
- [ ] Дождаться snapshot с включённойгалочкой: uci ru_direct, iprule,table162,nftsilent_ru_mark; доэтого причину сбоя не считать подтверждённой.

- [x] Sergey/Cudy: разобрать snapshot — реальныйWANwwan0, именованныйwanDOWN/eth0, кодвыбираетeth0; DNSozonработает, но markrule/table162/chainпусты.
- [ ] Уточнить ru_direct=1 и снять rule/table162/chain при включённойгалочке; определить ошибку apply/фактическийневерныймаршрут, затем исправлять динамическоеопределениеWAN/проверкуошибок без привязки к адресуСергея и с учётомKeenetic.

### Sergey/Cudy: ru_direct блокирует сайты (2026-10-14)

- [x] Разобрать переписку и изолированно проверить route setup: подтверждены жёсткое имяwan и ложныйуспех при missingWAN/ошибке ip; это не диагноз Cudy.
- [ ] Получить модель/типWAN/работубезVPN и read-only iprule/main/table162/ifstatuswan/nftmark/DNS с Cudy при включённомобходе, подтвердить конкретную причину. Владелец уточняет; общие фиксы переносить в обе роутерныеплатформы. Пока без правок/публикаций.

- [x] В локальной пометке Keenetic указать SSH-порты22 или222 и журнал установки, RU/EN; без публикации (2026-10-14).


### Локальная общая инструкция: пометка Keenetic (2026-10-14)

- [x] Сохранить одну инструкцию OpenWrt, добавить пометку Keenetic/Entware/SSH и будущего автоопределения; отдельную инструкцию пользователь отменил до правок.
- [x] Только landing/index.html,9 добавлений RU/EN; все6 шагов/команды сохранены, desktop/mobile/i18n/overflow/diff checks PASS; локальный предпросмотр и скрин подготовлены, без commit/push или изменения установщика.


- [x] По «пуш» опубликовать удаление дублирующей версии в заголовке инструкции: silentvpn3/silentvpn3.github.io/main24e0932, один файл/одна строка, локально clean (2026-10-14).

- [x] Лендинг: убрать версию Silent VPN из верхней строки инструкции OpenWrt, оставить только OpenWrt23.05+; локально, без нового commit/push (2026-10-14).

### Правило синхронизации роутерного клиента (2026-10-14)

- [x] По просьбе пользователя закрепить в начале Memory Bank постоянное правило единого клиента OpenWrt/Keenetic: общие изменения и запланированные версии переносить в обе платформы в одной задаче, с адаптацией и проверками.


### Keenetic: сверка с сегодняшним OpenWrt и пересборка (2026-10-14)

- [x] Перенести применимые исправления API/failover/shared policy/network recovery и панели, адаптировать OTA под Keenetic с сохранением аккаунта/rollback/RAM/cleanup/reconnect.
- [x] 55Go cases/Linuxvet/31Python/7настоящихархивов в GoOTA-validator PASS; 14ELF/7CPU/8архивов пересобраны, checksum/источники/метадата проверены. Исправлен TAR-padding; BUILD.md обновлён.
- [x] Версия169 сохранена; локальные исходники/архивы, без commit/push/server/router. Hardware и публичная Keenetic OTA-публикация остаются отдельными шагами; единую инструкцию/Entware-bootstrap пользователь отложил.


### Лендинг: обновление OpenWrt двумя способами (2026-10-14)

- [x] После удаления добавить шаг06: SSH удаление+установка с копируемыми командами; кнопка панели начиная с170, временная пауза и автоматическое восстановлениеVPN, сохранение настроек/входа.
- [x] RU/EN и desktop/mobile проверены; push только landing/index.html в silentvpn3/silentvpn3.github.io/main a02ccb7, checkout clean, publicPages byte-identicalPASS.
- [x] Пользователь подтвердил успешную чистую переустановку170 после успешного OTA.

### OpenWrt: итог проверки OTA и навигации (2026-10-14)

- [x] Исправить запуск без nohup, возврат стрелок в меню и OTA при занятой VPN оперативной памяти; тесты и безопасный launcher probe PASS.
- [x] Source openwrt4a6155b pushed, полная сборка4CPU170 и публикация; серверные проверки и4публичныхSHA256 PASS, landing/mainfaa2046 синхронизирован.
- [x] Поставить backport с169, сохранив аккаунт/VPN, очистить staging; реальное OTA агент не запускал.
- [x] Пользователь самостоятельно запустил169→170 во время финальной проверки: done, version170, connected/session=true, временные каталоги0. Предыдущие пункты ожидания ручного теста ниже закрыты этим результатом.

### OpenWrt: старт OTA без nohup и назад в меню (2026-10-14)

- [x] Воспроизвести отсутствие запуска/зависшую блокировку и page-back; заменить launcher, добавить acknowledgement и retry, изменить навигацию.
- [x] Safe probe на настоящем OpenWrt: один фоновый worker, переживает CGI exit/HUP, очищает lock; реальное OTA не запускалось.
- [x] Применить исправление к роутеру169, запушить в source и пересобрать/опубликовать исправленные4пакета170; пользователь повторил OTA сам, done170/VPN восстановлен.

### OpenWrt: версия и обновление кнопкой (2026-10-14)

- [x] Кнопка только home/dock как PC, X меню/стрелки назад; live backport VERSION169, source push и публикация новых4 пакетов170. На живой панели проверено; update-start не нажимался.

- [x] Read-only SSH: действительно установлен169; текущие public installer/metadata указывают170. Историческая причина старой установки пока не доказана.
- [x] Версия из установленного VERSION/status вместо статического текста; проверка VERSION в bootstrap, сохранение настроек при OTA.
- [x] Реализовать кнопку/worker с CPU/SHA/местом/rollback/reconnect/cleanup, LAN/session/POST/Origin и блокировкой параллельных изменений.
- [x] Реальные сценарии tar/shell 4CPU + ошибки + резервный API/Pages; browser desktop/mobile без overflow.
- [x] Новые4 архива170 проверены серверным валидатором и публичными SHA, опубликованы; source666ae2a/main5b3b4ca, site27918bd+eebf116. Runtime169/offer170/VPN работает/OTAidle/временные каталоги0.
- [x] Пользователь сам проверил обновление169→170 кнопкой: done170, VPN и сессия восстановлены; автоматически агент не запускал.

### Лендинг: пояснение адреса панели (2026-10-14)

- [x] По «пуш» отправить правки инструкции в silentvpn3/silentvpn3.github.io/main: 74928a8; push успешен, checkout чистый.

- [x] Сделать адрес панели кликабельным в шаге 04; локально, без commit/push.

- [x] Локальнозаменитьшаг04науказанныйтекстсо скобками/IPроутера,обновитьENфрагменты;целевойdiff/LFбезшума,безcommit/push

### OpenWrt 1.0.170: четыре сборки и публикация (2026-10-14)

- [x] Уточнитьобъём:пользовательподтвердилТОЛЬКО4OpenWrtсборки; другиеплатформыне менять
- [x] Поднять6versionфайлов170,114тестовPASS,sourcepush64b66afвветкуopenwrt,remoteSHAсовпал
- [x] Каноническаяполнаясборка4CPU;реальные4ELF/metadata/runtimeUI170/SHA/build_idчерезbackendPASS
- [x] 4пакетавserverupdatesиReleasev1.0.170/metadata/бейдж170лендинга,c8a6d81,остальные169сохранены
- [x] Public4скачанныхSHA/PagesPASS,productioncheck169→170/downloadвсех4PASS,legacyavailablefalse,health0.003с/wdttactive;старыйRelease169сохранён,SSHзакрыты

### Лендинг: совпадение подсказки с выводом проверки (2026-10-14)

- [x] УказатьреальныеназванияAvailable,/tmp,overlayfs:/overlay; вывестиRAMavailableявновМБчерез/proc/meminfo,проверить143312kB→140.0MB
- [x] Pushтолькоindex.htmlRU/EN+manualкомандаврепозиторийлендинга:653d264; командыустановки/клиент/релизне менялись
- [x] PublicPagesполныйHTML/подписи/разделениедвухшаговPASSпослеобновления

- [x] Объяснитьпользователюзамену/overlayна/usrвdf:путьустановкипрежний, проверяетсяфайловаясистемацелевогокаталога; исходники/официальнаяOpenWrtWikiсверены, новыхправокнет(2026-10-14)

### Лендинг: исправить назначение шагов проверки/установки (2026-10-14)

- [x] Шаг02—только df/free и30МБ/tmp,25МБ/usr,30МБRAM; шаг03—автоматическиепроверка/выборпакета/очистка; RU/EN, командысохранены
- [x] Исправлениепредыдущегопушаопубликовановsilentvpn3/silentvpn3.github.io/main:b006125, remoteSHA иpublicPagesполныйHTML/содержаниеобоихшаговPASS

### Лендинг OpenWrt: свободное место (2026-10-14)

- [x] Толькоописаниешага02+EN:30МБ/tmp,25МБвнутренняя(/usr),30МБсвободнаяRAMдляустановки; округлёнопровереннымразмерам4архивов, автоматическаяпроверкаскриптом
- [x] Команды/клиент/версияне менялись; локальнаяправкабезcommit/push(не запрошены)
- [x] По последующему «запуш» опубликоватьтолько index.html вsilentvpn3/silentvpn3.github.io/main:3e76bae; stageddiffcheckPASS

### OpenWrt: общий скрипт удаления (2026-10-14)

- [x] Проверитьодинаковыепутистарой/новойустановки, совпадениеканоническогоудаляторавовсех4архивах, shellsyntaxPASS
- [x] ИсправитьустаревшуюотдельнуюPagesкопию(новаяpolicyслужба/правила), pushтолько1файлаврепозиторийлендинга: f91ed2d
- [x] PublicGitHubraw+Pages SHA256 совпали; реальноеудалениероутеране запускалось,4архиване менялись

### OpenWrt: запрошенный деплой и пуш (2026-10-14)

- [x] Canonical selected deploy5Python+adminUI,14preflight иproductionhealth/kick/active/no-store/4cellallowlist PASS
- [x] Push footballpredictions/Silent main0b7eb2a иopenwrt916f0b9, точныеremoteSHA совпали
- [x] Опубликовать4OpenWrtархива169+pairedbootstrap+releases.json черезключ silentvpn3 наУлье, сохранивостальныеклиенты иlegacyархив; production4archcheck/downloadPASS
- [x] Опубликоватьинструкцию вsilentvpn3/silentvpn3.github.io main26106be; чистыйlocalcheckout синхронизирован, publicPages+4скачанныхSHA256 PASS
- [x] По дополнительному «ещё раз пуш я подтвержу» повторный обычныйgitpush именноsilentvpn3/silentvpn3.github.io HEAD:main EXIT0/Everything up-to-date; session45966закрыт, local/origin0/0

### OpenWrt: отдельные пакеты aarch64/ARMv7/mipsel/x86_64 (2026-10-14)

- [x] Выбрать единый контракт пакетов/архитектур; записать каноническую команду сборки в Memory Bank
- [x] Добавить сборку четырёх архивов, проверку ELF, метаданные/контрольные суммы
- [x] Изменить установщик: выбор GitHub файла, проверка ресурсов/SHA256/ARCH, очистка рабочего каталога; убрать промежуточную копию транспорта на flash
- [x] Добавить четыре слота админки и серверные upload/download/delete/publish с проверкой полного комплекта одной версии
- [x] 114 OpenWrt tests/15 backend update+Mac/5 policy/6 UI unit и build PASS; реальные4 архива4.2–4.6МиБ через серверный контракт проверены, общийbuild_id совпал
- [x] Browser desktop/mobile4upload/download/empty+complete+mixed gates/nooverflow PASS; память/cleanup success+failure/SHA и неподдерживаемые ABI проверены
- [x] Финальные README/INSTALL/APIS и Memory Bank: канонический build_release.py, особенности ARMv7/mipsel, ресурсы/четыре файла/legacycompat; версия169

Публикация исходников/Release/Pages, deploy админки и установка на живой роутер не запрошены и не выполнялись.

### OpenWrt: периодические отказы Telegram/YouTube/панели (2026-10-14)

- [x] Снять состояние роутера и проверить3прохода PC HTTP204/200/200 через WiFiроутера, без VPNПК
- [x] Проверить актуальность LANCGI, разрешение Neo11/ПК, nft/IPмаршруты, память/handshake/worker
- [x] Сверить время WiFiразрывов: пользователь подтвердил ручные переподключения, не считать причиной
- [x] Проверить Hive/выбраннуюсоту read-only: active/NRestarts0, без ошибок с идентификаторами роутера; сохранить диагноз/снимок, закрыть SSH
- [ ] Поймать фактический отказ до переключения VPN/WiFi: текущие проверки проходят, первопричина не установлена
- [ ] Для повторного отказа панели получить точныйURL/HTTPответ: старой wired-only строки в установленномкоде нет

### Android: восстановление сети и состояние плитки (2026-10-13)

- [x] Проверить историю2289e52/f9f354b; actual policy1RED, native same-keyRED, QS4RED иcaptcha4RED
- [x] Исправить blackout/Wi-Fi↔LTE/NetworkID/IP/RAT/queue/liveness и boundedwake без постоянного CPUlock; shortvalidationblip3.5с/actualpause8с
- [x] Исправить lifecycle, индикацию/клики и trailing обновление Quick Settings; captcha event updates/exception cleanup
- [x] 353JVM PASS/0SKIP, QS18/captcha4/nativeharnessPASS; финальныйAndroid12native+PowerManager+network5PASS; debug1.0.169 вreleases/SilentVPN-debug-1.0.169-network-tile-20261013.apk
- [x] По запросу push+«доделывай» опубликовать27Androidfiles:a54004c51dbb64064ef6fb843191ba727b0133dd вfootballpredictions/Silent/android; remoteSHA совпал, LF/noBOM; старыеversion169/app.zip/logsWIP сохранены
- [ ] Пользовательская приёмка на телефоне: реальныевышки/слабыйсигнал/Wi-Fi↔LTE/длительныйэкранoff/плитка; emulator не доказываетcarrier/OEMDoze/ночнойdrain

### Общая серверная политика обхода + OpenWrt (2026-10-13)

- [x] Добавить серверную настройку прямых доменов и приоритетных VPN-исключений, перенести существующие списки
- [x] Добавить редактирование в «Доп. настройки», убрать описание рубильника OpenWrt
- [x] Добавить проверку ответа, fallback через соты, последнюю рабочую копию, фоновое обновление и восстановление наборов/маршрута без рестарта VPN
- [x] 104 OpenWrt tests,5 policy/4 selection tests,14 preflight, UI build/browser PASS; задеплоить4Python файла и UI, production public/admin save/validation PASS
- [x] Применить7малых файлов с backup, native cell fallback/nft/fw4 PASS; оптимизировать876IP в пакет1сек, lost-rule RED→recovery PASS; VPN9064 сохранён
- [x] Пользователь подтвердил GDZ/сервисы; WB картинки в итоге все загрузились,25/25 проверенныхPC images PASS
- [x] Запушить backend main:de2b3b6 и OpenWrt openwrt:e421474 в footballpredictions/Silent, remoteSHA совпали; версия169, без публикации Release
- [ ] При повторе длительного сбоя собрать конкретный URL/IP/состояние правил до переключения: единственная первопричина всех прежних сбоев не доказана

### OpenWrt: gdz-raketa.ru при включённом обходе RU (2026-10-12)

- [x] Воспроизвести WAN timeout и VPN HTTP200 на одном текущем IP155.212.160.137; временное точечное правило ПК удалено
- [x] Добавить отдельный список VPN-исключений и приоритетный nft-набор, DNS suffix + заполнение старых кэшированных адресов; очистка при отключении/удалении
- [x] 3 RED до исправления → 98 PASS; diff-check и нативные nft/fw4 проверки PASS
- [x] Применить три малых файла на роутере с backup, только dnsmasq restart; VPN PID9064 сохранён, HTTP200 и подтверждение пользователя, SSH закрыт
- [x] По запросу «пуш» опубликовать только исходники footballpredictions/Silent/openwrt:47a4296; remote SHA совпал, версия1.0.169
- [ ] Релиз с новым GDZ fix и LAN Wi-Fi guard пока не пересобран: текущий запрос разрешал только source push

### ПК: имя панели при Wi-Fi (2026-10-12)

- [x] Уточнить: на телефоне работает, отказ только наПК
- [x] ВоспроизвестиNXDOMAIN и найтистарыйstaticWiFiDNS192.168.31.1 приLAN192.168.1.x
- [x] ВернутьтолькоIPv4DNSWiFiнаDHCP192.168.1.1, backupсохранён, VPN/сетьбезперезапуска
- [x] SystemDNS+HTTP200+настоящийбраузерpanel/accountPASS; временныйhelper удалён
- [x] Пользователь подтвердил «всё работает»; повторный sourcepush1bcc48d up-to-date, новых кодовых изменений нет


### OpenWrt: панель для Wi-Fi устройств в той же LAN (2026-10-12)

- [x] Подтвердить намеренный wired-only отказ: Neo11 guardEXIT1 и оба CGI RED403
- [x] Разрешить WiFi/cable по фактическому прямомуLANмаршруту, закрыть WAN/guest/VPN/routed сети; IPv6/mappedIPv4/loopback
- [x] 7runtime tests/93fullPASS; native CGI LAN200 иWAN/VPN403, HTTP сПК200
- [x] Применить3smallfiles на роутер с backup без рестартов, PID9064 сохранён; SSH закрыт
- [x] Пользователь подтвердил WiFi доступ по прямому адресу; имя не открывается
- [x] По запросу «запуш изменения» опубликовать исходники WiFiLAN+remember:1bcc48d в footballpredictions/Silent/openwrt
- [x] Пользователь уточнил: имя на телефоне работает; наПК исправленстарыйstaticDNSWiFi, HTTP/browser200PASS
- [ ] Обновлённый релиз сWiFiLANguard пока не запрошен; текущий public169 содержит толькоremember


### OpenWrt: запоминать поля после «Выйти» (2026-10-11)

- [x] Уточнить поведение: логин и пароль должны сохраняться после явного выхода
- [x] 3RED→86PASS; checked/unchecked/logout/reopen/failed-login и реальный UI PASS
- [x] Применить2файла панели на роутер без перезапуска VPN, PID9064 сохранён
- [x] Перепаковать1.0.169 с исправлением и обновить silentvpn3 Releases + site main6ff5edb
- [x] Pages38173863345 SUCCESS; финальный публичный TGZ18179578bytes/SHA5e5d3f… совпал с source build и Release digest
- [x] Опубликовать3remember sourcefiles вместе сLANWiFi:1bcc48d в footballpredictions/Silent/openwrt


### OpenWrt: аккаунт и онлайн-сессии панели (2026-10-11)

- [x] Воспроизвести прочерки после открытия: /status session=true без profile, запрос /profile отсутствует
- [x] Исправить восстановление аккаунта, повтор при временной ошибке, галочку входа и обновление онлайн-сессий
- [x] Показывать собственную сессию по живому локальному туннелю и device_id; не менять серверные статусы других устройств
- [x] Закрыть гонки ответа профиля после logout и переключения VPN; очищать временный CGI/profile response
- [x] 84 теста PASS; браузерные проверки boot/reload, online и обеих позиций галочки PASS
- [x] Применить5малых файлов на роутер без перезапуска VPN; PID2470 сохранён, backup /root/sv-panel-backup-20261011; версия1.0.169
- [x] Опубликовать исходники OpenWrt в footballpredictions/Silent/openwrt:470bea1; новый запрос «пуш код» подтверждён, повторный push up-to-date
- [x] По предыдущему запросу пересобрать1.0.169 и загрузить архив в silentvpn3/silentvpn3.github.io/Releases; установочную копию +size опубликовать вmain:5dc3939
- [x] После нового release/site запроса возобновить публикацию: main351b5d7 PagesSUCCESS и публичный SHA4913629… совпал; дополнительное исправление remember — см. новую задачу выше
- [ ] Повторить диагностику связи при воспроизводимом сбое; сейчас пользователь сообщает, что всё работает. GDZ исправлен по новому контролю 2026-10-12; прежний OOM остаётся нерешённым

### OpenWrt: gdz-raketa.ru и нехватка RAM (2026-10-11)

- [x] Проверить обход: runtime .ru/DNS84.201.187.176/nft/WANroute подтверждены; сайт всё равно TCPtimeout наПК
- [x] При сообщении «роутер повис» остановить диагностику, удалить временный probe без запуска/маршрутных правок; закрыть SSH, сохранить прежние VPN/config
- [x] Выявить kernelOOM/spass147MBRSS; routerбезreboot, VPN автоматически восстановлен32049
- [x] Проверить точечный VPNoverride дляgdz: 2RED->73PASS, liveDNS/nft/WGroute/conntrack подтверждены, сайтнеоткрывается; полностьюоткатитьsource+live, VPN32049сохранён
- [x] Уточнить: mobile+Silent4 открывает, WiFi+Silent4 не открывает; IPv4Cloudflareсовпадает/AAAAнет; временныйNeoWANrule149 снят, SSH закрыт
- [x] Новый контроль 2026-10-12 подтвердил WAN timeout / VPN200 на текущем IP; GDZ исправлен на роутере и подтверждён пользователем, source47a4296 опубликован
- [ ] Отдельно выяснить причину роста памяти spass/OOM; исправление GDZ не считать исправлением памяти

### Лендинг: адрес роутера в инструкции OpenWrt (2026-10-10)

- [x] Заменить пояснение в пункте 04 на «Укажите IP своего роутера», обновить EN перевод; diff --check PASS
- [x] По запросу «пуш» опубликовать 1088a0c в origin/main; Pages run38066007435 SUCCESS, landing чистый

### Keenetic: отдельная папка и сборка для архитектур (2026-10-10)

- [x] Создать keenetic/; исследовать пользовательскую тему4PDA и первичные Entware/NDM/TUN docs
- [x] Реализовать автономный агент/panel/transport/WG, LAN policy/DNS exclusions, NDM hooks, lifecycle/installer/rollback/uninstaller без изменения серверов/OpenWrt
- [x] Собрать14staticELF для7CPU, universal1.0.169 +7individualarchives/checksums; 25Go cases/Linuxvet/8Python checksPASS, archivedbytesMATCH
- [x] Документировать requirements, IPv4/IPv6, DoH, FastNAT/PPE, fail-open и непроверенность устройства; оставить локально безpush/deploy
- [x] По следующему запросу опубликовать37source/docsfiles в отдельную origin/keenetic: c2415d5, HEAD/remote0/0, рабочее дерево чистое; архивы осталисьлокально
- [ ] После предоставления доступа/реального устройства проверить Keenetic LAN traffic/TUN/NDM/PPE/RAM/CPU/supervisor; до этого не объявлять поддержку всех моделей подтверждённой

### OpenWrt: Flashscore мимо VPN (2026-10-10)

- [x] Проверить first-partyдомены: сайты/redirect/данные/картинки; researchnote сохранена
- [x] Добавить8suffixes source+роутер сbackup, DNSupdateбезрестартаVPN; DIRECTaddresses/WANroute, YouTube/TelegramVPN, PID23529 прежний
- [x] Сообщить подтверждённую TLSselfsignedошибку припрямомподключении; по следующему запросу опубликовать f845976 в origin/openwrt без пересборки
- [ ] Проверкаприложенияпользователем: native-onlyAPI и реальныйдоступнапрямую пока не подтверждены

### OpenWrt: периодическая блокировка Школково (2026-10-10)

- [x] Воспроизвести истечение nftIP при DNS-cache в isolated3s probe, REDexit42; определить missing CDN
- [x] Убрать expiry, атомарно сохранить legacyIP при миграции, добавить exactCDN/alias; 2regressionRED->GREEN/full71PASS
- [x] Применить на роутере с backup без рестартаVPN/WAN/firewall; 16IP+CDN DIRECT, YouTube/TelegramVPN, fw4checkPASS/PID23529 прежний
- [x] Очиститьprobe/staging/SSH; push13d136f вopenwrt без пересборки1.0.169
- [ ] Дождаться проверки страницы/урока пользователем; отдельная CDN TLS SAN mismatch подтверждена, router bypass её не исправляет

### ПК: подключение VK через4G с белыми списками (2026-10-10)

- [x] Воспроизвести точное сообщение скриншота в MainScreen с недоступным public API и отсутствующим конфигом; полный кеш работает
- [x] Добавить временный VK bootstrap для загрузки конфига, cleanup/отмену/защиту новой сессии; сохранять402/403 как отказ доступа
- [x] Проверить12новых regression tests, full173PASS/1SKIP, собратьrenderer; оставить исправления локально, предыдущий WIP сохранить
- [x] По следующему запросу запушить исправление и12regression tests: bbc420c в origin/pc,4старыхWIPфайла сохранены локально
- [ ] В отдельном релизном запросе собрать обновлённый ПК-клиент и проверить на реальном4G пользователя; installer пока не запрошен

### OpenWrt: Школково мимо VPN (2026-10-10)

- [x] Добавить shkolkovo.online в исходный список, commit/push b83a08f в openwrt
- [x] Применить на роутере с backup без остановки VPN; DNS10IPv4 DIRECT, WAN route PASS, PID неизменен
- [x] Оставить версию1.0.169 и релизы без пересборки; правило выйдет в следующем обновлении

### Лендинг: разделить прежнюю анимацию бонусов (2026-10-10)

- [x] По уточнению вернуть прежний вид и описание, разделить на копирование реферальной ссылки и проверку промокода
- [x] Убрать «стриминг» на главной в RU/EN; проверить обе анимации и мобильную ширину, JS/diff PASS
- [x] По следующему запросу «пуш»: landing d5cb2fd опубликован в main, пользовательский Mac commit сохранён; Pages SUCCESS, публичные файлы совпадают

### OpenWrt1.0.169: MAX, российские зоны и публикация (2026-10-10)

- [x] Расширить обход на .ru/.su/.рф, MAX и российские CDN; WBstatic liveRED->GREEN,69testsPASS
- [x] Применить список к живому роутеру без остановки VPN, проверить MAX/WB WAN и YouTube/Telegram VPN; пользователь «теперь лучше»
- [x] По уточнению сохранить1.0.169; реально пересобрать4ELF/архив, обновитьchecksums/CHANGELOG/BUILD
- [x] Pushsource24392a1/landingd01d75d, заменитьТОЛЬКОOpenWrtassetv1.0.169; PagesSUCCESS/обаpublicarchivesSHA48d459...MATCH

### OpenWrt: картинки Ozon/Wildberries и российский обход (2026-10-10)

- [x] Воспроизвести DNS->nft отсутствие CDN-IP при рабочем WAN обходе основных доменов
- [x] Добавить ozone.ru/wbbasket.ru, убрать CRLF из UCI и релизного списка; regression RED->GREEN,69testsPASS
- [x] Backup и точечный фикс на роутере без остановки VPN, live DNS/nft/маршруты PASS; пользователь подтвердил магазины работают
- [x] Закрыть SSH/очистить staging; изменения и проверочный архив оставить локальными безpush. Полный список показать пользователю, ВК есть/MAX нет

### Лендинг: текст оплаты (2026-10-10)

- [x] Заменить «ЮMoney» на «платёжная система» в инструкции, демо и переводах; проверить JS и diff; по отдельному запросу «пуш» отправить landing ba9eb3d в main, сохранив новые коммиты пользователя по Android

Формат: `[ ]` — не выполнено, `[x]` — выполнено.  
Agent приступает к **первой невыполненной** задаче.  
Статус сверен с коммитами `origin/main`, `origin/pc`, `origin/android` (2026-06-20).

---

### Клиенты 1.0.169: локальные релизы для самостоятельной публикации (2026-10-10)

- [x] По запросу пользователя обновить Android169/1.0.169 и общийPC/Windows/Linux/Mac1.0.169; iOSproject1.0.169/build3
- [x] Подготовить простой пользовательский CHANGELOG-1.0.169.md/.txt по изменениям после1.0.168
- [x] Собрать и проверить подписанный AndroidAPK, WindowsNSIS и LinuxDEB; hashes/versions/native/productionflags, положить в releases/: Android321PASS/PC161PASS1SKIP
- [x] Записать BUILD/checksums/простойCHANGELOG; Mac собирает пользователь, commit/push/публикацию выполняет пользователь — агент их НЕ делал, PCnative9248 сохранён

### OpenWrt: туннель умирает после ответа CGI (2026-10-10)

- [x] Manual install ENOSPC: read-only /tmp100%/agenttmp64MB, признана причина; selectiveexactBusyBoxextract11MB, private stage/trapcleanup, localinstaller обновлён
- [x] Пользователь сам повторил установку после ENOSPC и сообщил «теперь все хорошо»; агент установку/удаление не выполняет
- [x] Добавить df -h /tmp /overlay перед установкой, ориентиры 50/35 МБ и объяснение источника GitHub Pages; локальный preview явно обозначить сервером ПК
- [x] Подготовить в landing свежие install/uninstall scripts и архив; проверить canonical/local guide и SHA
- [x] По прямому запросу: версия OpenWrt1.0.169, реальная сборка4ELF и архив, короткая инструкция без адресаПК; source8d3d19b и landingfe4a650 опубликованы
- [x] Pages deploymentSUCCESS; script/uninstall/archive/site/JS/CSS HTTP200 byteMATCH, VERSION1.0.169/SHA55c436...; public browser five stepsPASS
- [x] Уточнение: отключитьproductionлоги/кнопки/автооткрытие, пункт4RUbeforeVPN, карточка«Роутер OpenWrt23.05+»/blackbadgev1.0.169; 68testsPASS
- [x] Обновлённая1.0.169 archiveSHAe52b3c... опубликована/source3a38798/landing984a4f3; Pagesbuilt/public6byteMATCH/actualarchive loggingOFFPASS

- [x] Пользователь подтвердил обычное включение общим тумблером после завершения phone-only probe: «да все работает»
- [x] RU bypass Ozon: no-nftset/unread snippet/emptychains RED→GREEN; dnsmasq-full+UCI+markrules+fwreload, пользователь Ozon/YouTube/Telegram PASS
- [x] 64unit PASS, freshinstaller DNS variant guard, uninstall ownedRULE/DNS cleanup и BusyBox ip restore, localarchive updated
- [x] Начало полного цикла: пользователь включил PC VPN/PID9248; privatebackup, fresharchiveSHA, actual uninstall EXIT0/обычныйWAN HTTPS PASS
- [x] Чистая установка EXIT0, freshloginrequired, dnsmasq-full nftset и имяпанели проверены; bareIPHTTPprobeEXIT8 требует проверки через инструкцию
- [ ] Пользователь сам выполняет удаление/установку/вход/включение/обход/выключение по инструкции; автоматические действия остановлены по уточнению, агент только принимает результаты и чинит найденные проблемы
- [ ] После RU проверки: удаление Silent VPN → чистая установка → вход/включение → сайты/RU bypass → выключение → удаление и проверка восстановления DNS/интернета; ПК VPN сохранить

- [x] Новый лог Neo11: handshake есть, single gateway ping abort до LAN policy; bounded retry и permanent-failure regression, 61test PASS, installed path и local archive обновлены
- [x] Phone-only live probe Neo11: пользователь подтвердил YouTube/Telegram; conntrack ESTABLISHED/replydst10.66.0.84, nft reply5.86MB; probe убран, routerVPN OFF, PCVPN сохранён

- [x] После пользовательской переустановки: YouTube NXDOMAIN от ISP; выбранный DNS применить к dnsmasq и направить router-origin DNS в VPN
- [x] Restore DNS при disconnect/reboot, BusyBox IPv4 validator, 60 unit PASS, installed limited DNS+HTTPS YouTube/Telegram PASS; архив и локальная страница обновлены
- [x] Neo11 по Wi-Fi: пользователь подтвердил YouTube и Telegram при сохранённом PC VPN

- [x] Сверить историю 06.10, установленный AX6S/OpenWrt25.12.5 и локальный WIP; аккаунт/API200, бинарник совпадает
- [x] Реальный BusyBox+spass: возврат CGI меняет parent PID, transport0; явный child+wait RED→GREEN, stop удаляет child/wrapper
- [x] Маршрут API gateway /32, abort/cleanup при ошибках, оба forward, порядок nft fallback, сохранение/restore sysctl
- [x] API mock -qO/-O исправлен; 57 unit PASS, 16 archive shell syntax PASS, 4 ELF прежние, архив1.0.168 пересобран
- [x] Установить только3script с backup, сверитьSHA, installed native parent regression PASS; текущий ПК VPN/PID7508 сохранён
- [x] Открыть локальную страницу8765/#openwrt со свежим архивом/local installer; сохранитьПКVPN в preview-инструкции
- [ ] Физический LAN/Wi-Fi: HTTPS/DNS/egress после возврата CGI и восстановление при выключении; ПК VPN не отключать до проверки

### Нет нагрузки на Сотах 1/4 (2026-10-10)

- [x] Production HTTP/local SSH diagnosis: FD1024/1024, входящие idle TCP9100, EMFILE; C2 тоже растёт
- [x] TCP regression RED→GREEN, deadline15с/cap256, сохранить complete requests/body/response и старый HTTP/bootstrap
- [x] SHIPPED/build_id/install/upgrade единый guard entry; canonical --with-cell-agent-source и mandatory TCP preflight
- [x] 12 preflight + auto/status/standby units PASS; narrow backend+source canonical deploy health0.045с/kick0
- [x] Linux TCP regression, agent-only upgrade4 ID58efb6e962ed07fa, WDTT PID before/after прежние, API-load/history на5нодах, real idle expiry/FD23–25 без роста
- [x] Bootstrap403 Соты4: Nginx allowlist исправлен, 13 mandatory preflight + runtime DB/IP check; canonical deploy health0.042с/kick0, health/theme200 на4сотах
- [x] Итог записан, backend e358ba4 опубликован; git ls-remote origin/main совпал с HEAD

### Админка: старый дизайн после повторного открытия (2026-10-09)

- [x] Production SHA/header audit: один новый index, отсутствует Cache-Control; route regression RED5
- [x] no-store SPA/version; guard запуска/restore/resume с bounded reload, no auth reset
- [x] Actual routes GREEN; build+6 guard tests, browser close/reopen/restore/offline/mismatch PASS; 11 preflight scripts PASS
- [x] Правило admin-ui-publication.mdc, Memory Bank и mandatory runtime postflight SHA/cache/assets/HTTPS443/2083
- [x] Canonical narrow deploy app/main.py + UI; production no-store/version/SHA/HTTPS443+2083/browser reopen PASS, PID764 прежний, RTT0.063с/kick0
- [x] Commit/push изменений админки c9ec598; git ls-remote origin/main совпал с HEAD

### Исправление онлайн-лимитов всех серверов (2026-10-09)

- [x] Пользователь разрешил исправление и push: пример «30 онлайн / лимит 17»
- [x] Единый DB/WG online для карточки, sampler и live capacity; убрать повторные active-share/network коэффициенты
- [x] История v2 с индексом: старые замеры сохраняются, но не участвуют в обучении; фильтр железа применяется и к live baseline
- [x] Итоговый лимит равен минимуму CPU/RAM/сети; ручной cap и настоящий overload не маскируются
- [x] 10 регрессов PASS; replay всех 5 production snapshots PASS; 10 mandatory preflight и slots/GC/standby/subscription PASS
- [x] Узкий canonical deploy, новая история/лимиты всех 5 нод, прежние WDTT PID; health0.047с/kick0/source/schema PASS
- [x] Commit/push backend ba6620b и проверка origin/main — совпадает

### Проверка онлайн-лимитов, истории и WG (2026-10-09)

- [x] Read-only API/DB/runtime snapshots всех5 нод; разница shown online против sampler DB подтверждена
- [x] Пять RED-регрессов actual sampler/profile: source, active-share, network scaling, hardware history, blend consistency
- [x] Расшифровать assigned/history/WG и проверить known/extras, память, retention; GC/safety units PASS
- [x] Записать findings; production VPN/расчёт/история не менялись, deploy/push не выполнялись

### Админка: онлайн после деплоя и простой Улей (2026-10-09)

- [x] Push предыдущего Android OTA: f7e94c4, origin/android совпадает
- [x] Реальная диагностика fast/full/light и source hashes; worker RAM против Redis RED3→GREEN
- [x] Единый shared snapshot для fast/full/light, правильное снижение/0, bounded Redis fallback
- [x] Сериализация запросов дашборда; delayed full/manual refresh против light проверены браузером
- [x] Улей: компактные серверы, добавление по кнопке, настройки/диагностика/журнал по раскрытию; убрать воду/дубли/справочник
- [x] Build и browser actions/error recovery, desktop/mobile/tablet без overflow; detector0
- [x] Mandatory preflight онлайн/fast/UI publication; узкий canonical deploy с UI без перезаписи production vpn_kick drift
- [x] Deploy и production SHA/Host200/online consistency; WDTT PID764 прежний, health0,043с/kick0
- [x] Push backend c4ffdb6 и проверить origin/main — совпадает

### Android: OTA через VPN на Wi-Fi/LTE и белых списках (2026-10-09)

- [x] URL/ready regression RED3; прямой Pages из excluded app и EPERM старого proxy выявлены
- [x] VPN-first discovery, public без VPN на Wi-Fi/open LTE, queued force retry после ready/sync
- [x] OTA-only userspace TCP на existing WG; main native router без изменения UID/site semantics, bootstrap прежний
- [x] Native10 PASS на Android12 emulator: encrypted WG metadata/APK + simultaneous app TCP, старые9 site/DNS/TCP/UDP
- [x] JVM321PASS/0SKIP, assembleDebug; native4ABI/Dex и исходный libclient сверены, APK установлен на тестовый emulator
- [ ] Пользователь: новый APK — VPN Wi-Fi и LTE whitelist, update banner/download/install, parallel app traffic, screen-off/network change
- [x] Push Android OTA разрешён и выполнен: f7e94c4; release/OTA автоматически не публиковать

### Android: лишнее энергопотребление и ночной нагрев (2026-10-09)

- [x] На устройстве подтвердить session-long silent:tunnel_cpu и повтор уведомления/плитки; ночной thermal spike отдельно не воспроизведён
- [x] Session wake seam RED5→GREEN: bounded acquire30с, конечный startup/recovery/traffic grace, idle/pause/stop release, monotonic clock
- [x] Notification cadence RED2→GREEN: без повторов неизменного содержимого, ready phase сразу; плитка по изменению состояния
- [x] Сохранить native transport/WG/keepalive/access-check, network callbacks/recovery, режимы сайтов и оплату; legacy debug RTC protection консервативно прежняя
- [x] 312 JVM PASS/0SKIP, debug и androidTest сборки; новый DEX и неизменённый libclient4ABI в APK проверены
- [x] Реальные service/PowerManager: emulator2PASS; Vivo/API36 short idle/transfer/pause1PASS; long timeout на Vivo заблокирован OEM freeze и не засчитан
- [x] Debug установлен без очистки аккаунта; Android2289e52 запушен и remote SHA подтверждён; тестовый emulator закрыт, остаточных silent lock нет
- [ ] Пользователь: обычный VPN/VK через LTE и Wi‑Fi — ночь с выключенным экраном, расход/температура; фоновая музыка/загрузка, сообщения, wake и Wi‑Fi↔LTE без потери функциональности

### Удаление аккаунта отзывает действующий VPN (2026-10-09)

- [x] Найти сохранённые WDTT identities вне Device и пропажу deny из manifest; queen/cell RED→GREEN
- [x] UUID-only tombstones в транзакции DELETE, queen full identity deny, старые соты через vpn_allowed=false; late S2S unknown UUID сохраняется один раз
- [x] Повтор отправки при недоступной соте: regression RED→GREEN; оплаченные/bootstrap/shared/protected IP сохранены
- [x] 8 новых регрессов и 6 mandatory preflight scripts PASS; large batch в isolated netns сохраняет стороннюю цепочку
- [x] Canonical python-only deploy; real admin DELETE/late online проверены, тестовые данные очищены, manifests synced4/total4
- [x] Production queen: 948 orphan IP заблокированы, paid/bootstrap denied0, health200; WDTT PID764 прежний, kick0/20с
- [x] Клиенты без изменений: debug пересборка не требуется; backend commit/push разрешён пользователем
- [ ] Пользователь: удалить тестового пользователя при открытом VPN, проверить прекращение трафика и отсутствие обхода reconnect/сменой соты

### Подписка обновляется до успеха оплаты и отключения временного VPN (2026-10-09)

- [x] Воспроизвести преждевременный COMPLETED/завершение poll при старом профиле; Android пропуск HTTP при LTE overlay установлен по исходникам
- [x] Android: свежий профиль/кеш/UI через API block подтверждения оплаты; повтор при ошибке, cleanup после обновления; основной VPN/предзагрузка сохранены
- [x] PC общий renderer: live profile до success, защита параллельных тиков/отмены, browser internet до возврата; OpenWrt тот же guard/retry без чужих WIP
- [x] Android300 JVM + assembleDebug; PC161PASS/1SKIP,8 actual poll regressions, renderer/package integrity,11старых type errors/0новых; OpenWrt6scopedPASS и staged poll PASS (full46PASS/4API transportFAIL); kick-stormOK
- [x] Commit Androidcb46c2a, PC10b965d, OpenWrtbbb3ee8 по явному запросу push; debug APK и pc/build-debug-payment-profile-20261009 готовы
- [x] Push Android/PC/OpenWrt выполнен, удалённые SHA совпали; журнал публикуется отдельным docs-коммитом main
- [ ] Пользователь: реальная оплата с временным VPN→возврат→главный экран с актуальной подпиской/лимитом без logout/restart; проверить продление и исходный main VPN
- [ ] Mac: проверить iOS локальную payment правку через Swift/Xcode вместе с прежним WIP перед отдельной публикацией

### Независимые списки ЧС и БС сайтов (2026-10-08)

- [x] PC: v2 хранилище двух списков + legacy active mirror; mode-only IPC, отдельные renderer caches, гидратация из main, кнопки восстанавливают свой список
- [x] Android: SharedPreferences store, атомарная запись режима/двух списков/active mirror, UI восстанавливает свой список, VPN/resolve читают согласованный active State
- [x] Миграция единственного старого списка только в текущий режим; очистка/редактирование/import/export не трогают другой, описания прежние
- [x] PC153PASS/1SKIP и настоящий React/Chrome UI прогон, renderer/debug package integrity; tsc11 прежних ошибок/0новых (полный check не PASS)
- [x] Android297JVM PASS + assembleDebug, APK4ABI/store проверены; debug Android и PC build-debug-site-lists-20261008-141442 готовы без push
- [x] iOS локальные source/store и Mac test добавлены в прежнюю переделку; OpenWrt меню без ЧС/БС sites, изменений нет
- [ ] Mac: выполнить Swift store тест и Xcode build; iOS не пушить до проверки
- [ ] Пользователь: Android/PC debug — разные ЧС/БС, import/remove, restart и live VPN; новый push только по запросу

### Пуш стабилизации ПК (2026-10-08)

- [x] По явному запросу пользователя закоммитить18 source/test/README файлов без BOM/CRLF-only шума и сборок: pc7c0504ac234ffb0d32d101e6f1bae33439683695
- [x] Push origin/pc выполнен, remote SHA совпадает с local HEAD; Android/iOS и серверный код не менялись
- [x] Зафиксировать накопленный Memory/TASKS журнал отдельным docs-коммитом main, не включая app.zip/logs и не выполняя деплой

### ПК: public API ошибки при запуске VPN и границы правил сайтов (2026-10-08)

- [x] Объяснить: поддомены общие, отдельные CDN пока только по связкам сервисов; YouTube bundle не универсальная browser dependency policy
- [x] Разобрать новый лог: EHOSTUNREACH/ConfigSync, DNS ENOTFOUND отсутствует; runtime health tunnel/public443/2083 сейчас200, точных времён API в агрегированном логе нет
- [x] RED→GREEN real IPC: in-flight public GET→готовый VPN и refused latch+publicfailure; отмена obsolete public chain, fallback to tunnel, POSTno replay, OLCRTC2 прежний, реальные dual failures видимы
- [x] npm149PASS/1SKIP, syntax/diff и упаковка integrityOK; debug build-debug-api-transition-20261008-135506/win-unpacked; без push
- [ ] Пользователь: новая debug, cold start/подключение и ConfigSync sync-state; проверить отсутствие повторных ошибок и полную работу сайтов/оплаты

### ПК: YouTube не полностью загружается в БС (2026-10-08)

- [x] Пользователь принял исчезновение API ENOTFOUND; Chrome воспроизвёл ERR_CONNECTION_CLOSED для yt3.ggpht.com при youtube.com/БС, сравнение через VPN дало200/картинка загружена
- [x] RED→GREEN расширение browser initial/live YouTube на googlevideo/ytimg/ggpht, static DNS seeds без вечного pendingDNS; сохранённый список/описание и приложения прежние
- [x] npm144 PASS/1 SKIP, Go test/vet PASS, JS→native DNS policy integration с обеими модами и удалением; debug build-debug-youtube-sites-20261008-134347/win-unpacked, ASAR/native/integrity checksOK; без push
- [ ] Пользователь: новая debug, БС youtube.com, открыть ролик заново — превью/аватар/видео/перемотка; проверить ЧС и независимые приложения. Ручной DoH/dynamic video cache остаются ограничением DNS/IP политики

### ПК: public API nip.io ENOTFOUND (2026-10-08)

- [x] Отличить DNS отказ отдельного public hop от общего VPN/API failure: actual DNS сейчасOK, tunnelhealth200
- [x] RED→GREEN real publicDirectRequest: fixed hostname подключается к известному hiveIP, сохраняет443/HTTPS Host/SNI, standby не подменять
- [x] Настоящий HTTPShealth поIP сoriginal Host/SNI200; npm143 PASS/1 SKIP, scopedAPI4/4
- [x] Debug build-debug-api-ip-20261008-133353/win-unpacked, package/source/native/Wintun/WDTT integrity; без push/deploy
- [ ] Приёмка нового запуска: отсутствует ENOTFOUND fixed public API; реальную авторизованную синхронизацию профиля проверить отдельно отhealth

### ПК: предупреждения профиля и восстановление tunnel API (2026-10-08)

- [x] Пользователь предварительно подтвердил работу сайтов; отделить штатный запуск от ConfigSync/public API warnings
- [x] Read-only tunnel HTTP: health200, users/me401 без auth; не объявлять общий VPN сломанным и не скрывать реальные warnings
- [x] RED→GREEN real main IPC: ECONNRESET transient, startup ECONNREFUSED retry, stable cell fallback30с затем tunnel recheck; focused3/3, полныйнабор141 PASS/1 SKIP до добавления третьего теста
- [x] Debug build-debug-api-recovery-20261008-132926/win-unpacked, package/source/native/Wintun/WDTT integrity; без push/deploy
- [ ] Приёмка новой debug: профиль обновляется после временного сбоя API, нет постоянного ухода на public при работающем tunnel; закрытие→другая сборка без destroyed-window

### ПК: VPN только после переключения режима, ошибка закрывающегося окна (2026-10-08)

- [x] Проверить новый лог: migration11 routes выполнена; при фиксированном БС настоящий Chrome2ip даёт VPN exit, другой сайт direct, итоговая политика не инвертирована
- [x] RED→GREEN startup JS+Go: pendingDNS не даёт выбранным сайтам уходить direct до IP snapshot; app exclusions сохраняются, unresolved retry15с
- [x] RED→GREEN real encrypted WG/TCP idle connection при SetTcpEntry failure: reverse RST в TUN по последнему ACK только изменённого flow; GREEN5/5, native22/22+vet
- [x] RED→GREEN second-instance destroyed window: пропуск при выходе/уничтоженном окне; npm139 PASS/1 SKIP
- [x] Debug build-debug-startup-live-20261008-132130/win-unpacked, package/source/native/Wintun/WDTT integrity; без push/deploy
- [ ] Приёмка: cold start без нажатия режима сайтов, live ЧС/БС/добавление/удаление при открытых вкладках, закрытие клиента→открытие другой сборки без JavaScript exception

### ПК: выбранный 2ip обходит VPN из-за старого global /32 (2026-10-08)

- [x] Получить симптом: сайты открываются, VPN выход неверен; проверить запуск native/UAC (child elevated клиента, отдельной службы нет)
- [x] Настоящий Chrome RED: выбранный2ip показывает тот же РФ IP, что сайт вне БС; найти physical188.40.167.81/32 metric1 ActiveStore, который обходит native
- [x] RED→GREEN policy seam: удалить совпадающие legacy site routes перед ACK, ограничить gateway/metric/ActiveStore/NetMgmt, сохранить PersistentStore и current API/peer/VK protected targets
- [x] Read-only реальный cleanup selection:11 кандидатов включая2ip; npm138 PASS/1 SKIP, syntax, debug build-debug-legacy-routes-20261008-130609 и package/integrity проверки; без push
- [x] Приёмка migration: elevated клиент удалил11 старых routes по присланному логу, при фиксированном БС новый Chrome2ip даёт VPN exit; дефект перехода/старта исправлен отдельно выше, его приёмка ещё нужна

### ПК: уточнить реальное поведение Chrome при рабочих DNS/HTTPS (2026-10-08)

- [x] Проверить сохранённые tunnel DNS и /1 маршруты, actual native ACK БС7/12IP/1app, DNS reply/internal API/HTTPS ordinary process200 и public egress IPv4
- [x] Проверить настоящий browser direct stack HTTPS через physical47 под активными /1:200; удалить диагностическую пробу, системную сеть не менять
- [x] Не считать SetTcpEntry warning установленной причиной: injection317 encrypted TCP test и на старом коде PASS; тестовый рефактор откатить. Actual site-router token elevated1
- [x] Получить точный симптом Chrome и воспроизвести нарушение: выбранный2ip показывает российский выход; причина stale physical /32, исправление и приёмка выше

### ПК: DNS доменов через VPN, policy ACK и Wintun warning (2026-10-08)

- [x] Уточнить Chrome; по логу отделить Wintun foreign rename0x490 от фактического native startup failure, wg-turn Up/read-only состояние подтверждено
- [x] RED→GREEN live snapshot: использовать переданные VPN DNS вместо прежнего LAN resolver; startup без DNS сохранить
- [x] RED→GREEN sendLog: Sites/Apps success и native ACK/counts сохраняются в main log, recoverable rename не красный, реальные native errors остаются видимыми
- [x] PC137 PASS/1 SKIP, syntax/diff;7 реальных правил→12 IP/unresolved0 за293мс; debug build-debug-vpn-dns-20261008-123703/win-unpacked и package integrity, без push
- [ ] Приёмка Chrome/исключений сайтов и программ на последнем debug; если повторится — сопоставить Sites native ACK/counts/changedFlows из нового лога

### ПК: DNS до старта site-router блокировал VPN (2026-10-08)

- [x] Повторная жалоба после close/start; воспроизвести реальный main prepare со stalled pre-VPN DNS: RED
- [x] Удалить DNS ожидание из initial policy, сохранить домены/literal IP/app rules; GREEN
- [x] Ограничить post-tunnel browser DNS snapshot общим2с/cancel/8domain workers; сохранять cache оставшихся доменов и удалять исключённые из списка
- [x] PC135 PASS/1 SKIP, JS syntax/diff; debug build-debug-dns-startup-20261008-122348/win-unpacked + ASAR/native/Wintun/WDTT checks; без commit/push и без воздействия на активный установленный клиент
- [ ] Проверить на новой сборке cold start и повторный запуск после полного выхода, затем live site/app исключения

### ПК: старт после подтверждения Windows (2026-10-08)

- [x] Проверить присланный workers63/traffic0/timeout лог; пользователь уточнил, что после подтверждения окна site-router всё заработало
- [x] Read-only подтвердить native process, wg-turn Up, адрес и /1 маршруты, successful main log; firewall path-specific rules присутствуют, точный тип окна пока не подтверждён
- [ ] Проверить именно live-редактирование списков из последней сборки — восстановление подключения после разрешения Windows не подтверждает этот сценарий

### ЧС/БС сайтов, live-исключения ПК, debug и push (2026-10-08)

- [x] Переименовать только кнопки сайтов в ЧС/БС на Android/ПК/iOS; описания сохранить, OpenWrt без таких кнопок не менять
- [x] Windows: RED→GREEN существующих site/app flows; пересчитать только изменившиеся маршруты, закрыть соответствующие direct-сокеты/TCP TCB без WG restart; сохранить DNS/CDN оставшихся доменов при редактировании списка
- [x] Android295/295 + assembleDebug, PC132 PASS/1 POSIX SKIP, native20/20 + go vet, renderer/package/integrity/diff проверки
- [x] Debug Android: android/app/build/outputs/apk/debug/SilentVPN-debug.apk; Windows: pc/build-debug-sites-20261008-120425/win-unpacked, SilentVPN-Admin.bat
- [x] По разрешению пользователя push только Android324ce5a / PCf8014a1; origin HEAD проверены, iOS переделку оставить локально до Mac
- [ ] Пользовательская проверка нового Windows live-обновления сайтов/программ при активном VPN; предыдущая сборка и оплата с main VPN уже приняты
- [ ] Проверить iOS переделку на Mac до отдельной публикации; browser-only Linux/macOS/экспериментальные PC olcrtc пути отдельно не перенесены

### Windows PC: сайты отдельно от программ, debug без push (2026-10-08)

- [x] Воспроизвести общий bypass от сайта регрессом RED; заменить Windows site/app host-routes на native per-process WG routing, GREEN
- [x] Сохранить приоритет программ, browser-only домены/IP, DNS/CDN и live policy без WG restart; owner PID/path/children, direct physical interface, startup/disconnect/exit guards
- [x] Проверить npm132 PASS + 1 POSIX SKIP, native15 PASS, go vet/JS syntax/renderer debug; собрать Windows x64 `pc/build-debug-sites-20261008-114204/win-unpacked` и проверить содержимое
- [x] Пользователь принял сайты/программы и оплату при main VPN; отдельно сообщил о необходимости ручного reconnect после редактирования исключений. Разрешил новый debug и push Android/ПК (см. следующую запись)
- [ ] Browser-only Linux/macOS и экспериментальные olcrtc пути отдельно не перенесены; в этой сборке исправлен Windows WG/WDTT

### Раздельный commit/push исправлений (2026-10-08)

- [x] По явной команде пользователя разделить Android сайты (`32445cc`) и оплату (`4e3f3f4`), backend trial — отдельный commit с 6 тестами и API-документацией
- [x] Обеспечить native build из чистого checkout для 4 ABI/API24/Go1.26.3 через Gradle; testDebugUnitTest+assembleDebug успешны, backend6/6 и kick-storm ok, staged diff без whitespace ошибок
- [x] Публикуются только origin/android и origin/main; PC переключатель уже запушен ранее, iOS/OpenWrt/архивы/логи не включать; release/OTA/deploy не выполнять

### Приоритет исключений сайтов и приложений (2026-10-08)

- [x] Проверить Android: режим сайтов ограничивает общие AllowedIPs всех участвующих приложений; трафик остальных назначений выходит напрямую, что на ограниченной сети выглядит как потеря доступа
- [x] Пользователь подтвердил: список сайтов только для браузеров, прочие программы по отдельному списку приложений
- [x] Пользователь подтвердил: после исправления crash вылетов нет; жалобу на все приложения уточнил — приложения работают
- [x] Исправить обнаруженное исключение при закрытии status stream: RED 1/2→GREEN 2/2, Android295/295, assembleDebug; старый reader не отключает замену, неожиданный выход текущего native очищает VPN
- [x] Пользователь установил crash исправление: вылетов при смене режима/удалении больше нет
- [ ] При повторной жалобе на город mail.ru сверить фактический внешний IP/соединения; отдельное сопоставление города с IP пока не проведено
- [x] Воспроизвести CSS/JS static.2ip.io ERR_CONNECTION_REFUSED через CDP; подтвердить carrier/VPN DNS mismatch (172.67.x /188.114.x), CSS через VPN IPv4 HTTP200; простое добавление static пользователь проверил без эффекта
- [x] Обрабатывать фактические WG DNS-ответы выбранных доменов/поддоменов только для browser UID; TTL/cap/boundary, VPN DNS warm-up и отдельный кэш сети; RED→GREEN, native9/9 на телефоне, Android295/295, assembleDebug
- [x] Пользователь установил APK с DNS исправлением и подтвердил полное оформление 2ip.io: «да теперь все хорошо»; обычные приложения работают, crash отсутствует. Native9/9 и Android295/295, без push
- [ ] Ручной DoH/DoT и прямые браузерные сайты отдельно не проверены; удаление временного static.2ip.io просили сделать, отдельного подтверждения нет
- [ ] Дополнительные сценарии browser-only и PC/iOS: там пока общие IP-маршруты. Пользователь принял Android и разрешил scoped commit/push, release/OTA не запрошены

### Проверка trial после верификации и реального VPN-трафика (2026-10-08)

- [x] Подтвердить по БД и реальному обработчику verify_email: 3 дня от подтверждения 8 октября, регистрация 17 сентября не сокращает срок; тесты 6/6
- [x] Проверить server5: GETCONF/handshake, manifest allowed, нет deny по IP, NAT/egress и DNS ответ исправны
- [x] Сопоставить Android с целевым device-id: сначала маршруты только списка сайтов, затем полный туннель; после переключения счётчики выросли до 3.7МБ ответов, HTTPS пакеты идут в обе стороны
- [ ] Получить от пользователя подтверждение открытия сайтов; вопрос о статусе подключения и всех/одном сервере пока без ответа. Production-код/даты/настройки не менять без установленной причины; push по-прежнему запрещён

### Критический trial: доступ одного аккаунта не зависит от других на устройстве (2026-10-08)

- [x] Воспроизвести профиль с активным trial и отказ VPN402; подтвердить причину в межаккаунтном fingerprint guard
- [x] По решению пользователя оставить один trial на аккаунт; убрать guard из config/register без изменения сроков, формата API, собственных проверок подписок и лимитов
- [x] Регресс RED→GREEN 5/5; проверить просроченную/отменённую историю и неизменность срока при повторном входе; пройти kick-storm и остальные preflight
- [x] Scoped stable deploy двух Python-файлов; DNAT/health/alt2083 OK, kick0/20с, wdtt PID764 сохранён; живые профиль и конфиг проблемного аккаунта HTTP200 и trial до 11 октября 09:28 МСК
- [x] Пользователь разрешил отдельный commit/push backend trial; стабильный деплой выполнен ранее, повторно не требуется

### Оплата при включённом основном VPN (2026-10-08)

- [x] Проверить Android init/preview/poll и остальные клиенты; выявить direct API из исключённого приложения при main/LTE и отсутствие рабочего браузерного канала в пользовательском сценарии
- [x] Использовать рабочий held-bootstrap при main, сохранить прежний сервер и восстановить после оплаты/возврата, отмены, ошибки или таймаута; ручное отключение отменяет восстановление, сохранение переживает пересоздание процесса
- [x] Ограничить подготовку оплаты общим дедлайном, не повторять init после отмены, сериализовать очистку/новую попытку и сохранить poll/cancel для созданного label
- [x] Регресс RED→GREEN, Android293/293 + assembleDebug, PC126/126; остальные клиенты/сервер/wdtt без изменений; commit/push не выполнять без новой команды
- [ ] Установить APK и проверить живые сценарии VPN выкл / main вкл → ЮMoney → отмена или подтверждение → прежний сервер; adb-установка не состоялась, телефон отключён

### Сайты: «Мимо VPN / Через VPN» (2026-10-08)

- [x] Android: переключатель режима для общего списка сайтов/JSON, сохранение и маршрутизация только выбранных сайтов через VPN, API/DNS/TURN и TV-focus сохранены
- [x] PC Windows/Linux/macOS: тот же UI и сохранение, live-маршруты, отмена/очистка при отключении и возврат прежних маршрутов при ошибке
- [x] Оставить описание прежним, меняя только «мимо VPN» на «через VPN»; добавить настройку и маршрутизацию в исходники iOS, OpenWrt без пользовательского списка не трогать
- [x] Android 282/282 + assembleDebug, PC126/126 + renderer build + типы изменённых файлов, browser mock режимов/reload/JSON/320px; без установки, сервера, commit/push
- [x] По команде пользователя запушить только эту задачу: Android `eaa9c06` → origin/android, PC `f4d7f27` → origin/pc, удалённые SHA совпали; iOS с зависимостями от прежнего WIP остаётся локально, версии/OTA без изменений
- [ ] Проверить новое поведение на физическом Android и PC; собрать и проверить iOS через Xcode на Mac

### Админка: скорость «Пользователей» и дашборда (2026-09-30)

- [x] Замерить действующие API против быстрых «Подписок»: Users 1232/815 КБ; dashboard 1232/2,28 МБ; холодное обновление онлайн ~2 с
- [x] Добавить совместимый постраничный API/поиск/сортировку Users и быстрый первый ответ дашборда, не блокируемый онлайн и VK-списком
- [x] Убрать дублирование плоских VK-хешей только в opt-in `compact=1`, сохранить старый формат; проверить браузером, unit и сборкой
- [x] Применить через неизменённый `deploy_stable.py`: preflight 5/5, health 47–49 мс, kick 0/20 с, wdtt PID 764 и DNAT стабильны; на живой базе Users 33,8 КБ/50, fast dashboard 1,5 КБ/173–247 мс, compact 1,20 МБ

### Админка «Пользователи»: тариф 3/5 и ручной лимит (2026-09-30)

- [x] Воспроизвести постоянное `/3` на платном тарифе `monthly_5` браузерным регрессом; найти жёсткое значение в UI и отсутствие поля в API списка
- [x] Показать тариф 3/5 и фактический лимит; добавить выбор 3/5/«По тарифу» в колонке без открытия сессий
- [x] Сохранить персональный nullable override через админский PUT и общий сервисный расчёт клиента/VPN, не меняя оплаченный срок/цену и действующие сессии
- [x] Проверить браузерный сценарий, серверный список/API, тарифные тесты, kick-storm и сборку админки
- [x] Применить через существующий `deploy_stable.py`: preflight/postflight, health200/41мс, kick0/20с, schema добавлена, SHA7 совпали, wdtt PID764 и DNAT прежние, админка200; живой активный `*_5` отображается как 5 (1/1). Реальные лимиты не переключались


### HTTPS по IP: диагностика и stable deploy (2026-09-30)

- [x] Считать живой отчёт и логи: доменный HTTPS 1/3 RU при TCP/DNS/ping 3/3, мир 2/2; московские ru1/ru2 timeout, SNI-блокировка не подтверждена
- [x] Воспроизвести ложный обрыв raw-IP `/api/health` после TLS из-за nginx `return 444`; разрешить только точный health, сохранить закрытие остальных raw-IP URL
- [x] Проверить контракт nginx 4/4, availability 58/58, admin-ui build и diff; применить неизменённый `scripts/deploy_stable.py` с 5 preflight, health200, kick0, сохранёнными wdtt PID/DNAT
- [x] После deploy проверить raw-IP health200, закрытые admin/прочий API по IP, доменные health/admin200; Check-host ru3/de1/de2 HTTP200, ru1/ru2 timeout; штатный отчёт 05:22:26 UTC теперь IP 1/3 и domain 1/3; 2083 даёт такой же результат
- [ ] Установить сетевую причину таймаутов двух московских точек; это отдельная реальная причина статуса `https_degraded`, кодом контроля она не устраняется


### Админка: снятие подписки с предоплатой (2026-09-29)

- [x] В профиле меню «Подписки» добавить «Снять подписку · N дн.» с остатком по expires_at, включая предоплату и тарифы 3/5
- [x] Подключить штатный revoke, обновлять профиль после снятия, показать ошибку и блокировать повторный запрос
- [x] Воспроизвести отсутствие кнопки; проверить 9 браузерных сценариев с подменённым API, сборку, kick-storm и diff; реальные подписки не снимать
- [x] По явному возобновлению выполнить существующий deploy_stable.py без изменений: 5 preflight, health200/45мс, kick0/20с, wdttPID764 со стартом19.09, HTTP200 и совпадение SHA опубликованных index/JS/CSS, nginx200
- При первой подготовке пользователь остановил ненужное расширение deploy_stable.py; оно полностью откатано. Реальные отзывы подписок, commit/push не выполнялись.

### Лендинг: обновление оплаты (2026-09-29)

- [x] Сверить действующие тарифы 3/5 и правила предоплаты; обновить текст, демо, RU/EN и описание лимита устройств
- [x] Проверить JS, diff/CRLF и RU/EN на широком/320px экране; устранить переполнение таблицы
- [x] Запушить только три файла лендинга в silentvpn3/silentvpn3.github.io main (8c79098); Windows Git/GCM silentvpn3, OpenWrt-коммит/stash не публиковать

### Mac-инструкция: пуш правки пользователя (2026-09-29)

- [x] Закоммитить и запушить только правку `index.html` с описанием Mac (`f4f7bd6`); OpenWrt не включать

### Mac-инструкция без воды, пользователь пушит сам (2026-09-29)

- [x] Уточнить пять шагов, подписи скачивания и пароль службы; синхронизировать RU/EN, проверить inline JS и diff без шума
- [x] Сохранить original main/e2ac6c4 и локальные OpenWrt/API-правки в stash; текущую свободную Mac-ветку довести до origin/main25af37f, оставить только index.html изменённым; commit/push не выполнять

### Лендинг: текст установки Mac (2026-09-29)

- [x] Переписать пять шагов установки Mac простым языком: кнопки Intel / Apple Silicon вместо меню Apple и «Об этом Mac»
- [x] Запушить `25af37f` в landing main, только index.html; OpenWrt не менялся

### Лендинг: карточка Mac напротив Linux (2026-09-28)

- [x] Убрать растягивание Linux на всю строку, чтобы Mac стоял справа от Linux в сетке 2×2; на узком экране карточки столбиком
- [x] Проверить позиции локально и запушить `b801c04` в landing main; OpenWrt не менялся

### Лендинг: только Mac (2026-09-28)

- [x] Запушить в `landing` только Mac-страницу (`455f247`: guide.css, guide.js, index.html, mac-applications-folder.png); OpenWrt-коммит и скрипты не пушить
- [x] На живой странице открывается «Установка на Mac», ссылки x64/arm64 на DMG 1.0.168; страницы OpenWrt в этом коммите нет

### Встроенный лог Mac release (2026-09-28)

- [x] Добавить явные debug-условия кнопки/панели в MainScreen; проверить отсутствие панели в release renderer и сохранение в debug, Mac-контракт21/21; версия1.0.168 без commit/push, Mac DMG требует сборки пользователем.

### Предрелизная проверка и push1.0.168 (2026-09-28)

- [x] Перепроверить Android278/PC121/OpenWrt45, payment+renewal56/checkout3/relay7, compatibility/kick-storm; версии/подпись/ресурсы/nativepins/GitHubOTA/права/SHA
- [x] Сохранить исходный OpenWrt API-priority diff отдельно, вернуть рабочий cell-first и проверить фактический failover/tunnel shell loop
- [x] Воспроизвести CRLF shell-archive регрессию, нормализовать только shell при упаковке без изменения бинарников, пересобрать OpenWrt и проверить все packagedfiles
- [x] Подготовить4GitHubReleaseassets и4Pagesфайла с manifest168/install/uninstall/OpenWrt.tgz, обновитьSHA и передать releases/PUBLISH-1.0.168.md; публикацию выполняет пользователь
- [x] Сохранить активный VPN, версии168, весь iOSWIP локально; Mac сборка отдельно, DMG/IPA здесь не строились
- [x] Выполнить разрешённые scoped commit/push PC2e9a60e/OpenWrt8734ae9/backend main530297e и сверить удалённыеHEAD; Android не требует новогоcommit, итоговаядокументационнаяфиксация без измененияисполняемогокода

### Повторная сборка всех релизов без повышения версии (2026-09-28)

- [x] Сохранить Android/PC/OpenWrt1.0.168, iOS1.0.1/build2; использовать принятый bootstrap и прежний APK release-сертификат
- [x] Без taskkill/очистки старых PC-build папок запустить Windows NSIS/Linux DEB в новых каталогах; native Windows/Linux пересобраны, pins сверены, PC121 тест успешен
- [x] Пересобрать OpenWrt Go для aarch64/ARMv7/mipsel/x86_64 и архив1.0.168; OpenWrt41 тест успешен
- [x] Android assembleRelease --rerun-tasks52 задачи, freshAPK168/24libs/4ABI, прежний сертификат/подпись; готовый APK скопирован и SHA сверены
- [x] Windows NSIS/Linux DEB готовы; app.asar168/release flags/pins/GitHub OTA и DEB ELF/права проверены; canonical SHA256/BUILD обновлены, debug сохранён
- [x] Активные wdtt-client PID5288/wireguard2676 прежние; установки/деплоя/публикации/push не было
- [x] macOS/iOS release в Windows недоступны: DMG требует Mac, iOS Xcode/подпись; ранее пользователь собирает Mac сам, исходники Apple остаются локально

### Проверка GitHub-обновлений всех клиентов (2026-09-28)

- [x] Проследить реальные проверки/скачивание Android/TV и Windows/Linux/macOS: metadata GitHub Pages, download GitHub; legacy backend fallback только при отсутствии ссылки, обычный OTA его не использует
- [x] Проверить OpenWrt/iOS: OpenWrt без встроенного OTA, iOS собственного OTA нет; Mac код настроен, но нет опубликованной записи в manifest
- [x] Live manifest/latest Release1.0.167; APK/EXE/DEB HEAD200 и размеры совпали, OpenWrt tgz200; README installer URL404, GitHub tree подтвердил отсутствие скрипта
- [x] 19 Android и6 PC OTA тестов успешны; клиентский код, VPN и публикации не менялись.1.0.168 пока локальная сборка, не публичный OTA

### HTTPS 1/3 и неверный TLS-контроль (2026-09-28)

- [x] Прочитать live-отчёт 16:51:59UTC: TCP3/3, domain HTTPS1/3 (Москва timeout×2, Санкт-Петербург200), world2/2; IP HTTPS даёт Broken pipe также вне РФ, nginx default возвращает444
- [x] Воспроизвести ложный KIND_OK при domain1/3 регрессионным тестом; исправить на https_degraded без утверждения SNI/DPI, пояснить различие локального TLS и внешнего HTTPS
- [x] 58 classifier/10 port-plan тестов и admin-ui build прошли
- [x] Production diff: только classifier/knowledge+UI, backup /tmp/silent-before-https-observation-20260928.tar.gz; canonical stable deploy health69мс/kick0; checksum158+UI совпали, wdtt PID764/DNAT прежние
- [x] Production replay старого отчёта ok→degraded; свежий ручной отчёт17:11:36UTC/62.36с/pending=false: HTTPS1/3, https_degraded без SNI-block
- [x] По команде «пуш и пересобери релизы если нужно» оценить сборки: только backend/админка, клиентские исходники текущим фиксом не менялись; админка уже пересобрана/развёрнута, релизы1.0.168 остаются актуальными
- [x] Push main3f181f3 выполнен и удалённый HEAD проверен; backend после push чистый

### Отдельный сервер уведомлений ЮMoney (2026-09-28)

- [x] Проверить новый сервер 153.52.117.159 (чистый Ubuntu 24.04, без VPN); отдельный подписанный приёмник с SQLite WAL/FULL и повторной HTTPS-доставкой в Улей
- [x] Проверить недоступный upstream, рестарт очереди, конкурентные повторы/подписи: 7 тестов локально и на Ubuntu; backend/renewal/выборочный deploy 58 проверок + kick-storm OK
- [x] HTTPS Let's Encrypt, certbot.timer/deploy hook, nginx и защищённый systemd; отдельный сервер не участвует в VPN
- [x] Подлинные поздние платежи могут завершать expired intent; stable --python-only одного payment_service.py, backup сохранён, health 54 мс, kick 0/20с, wdtt PID 764 прежний
- [x] Пользователь сообщил «уже всё сделал» в кошельках; два реальных кабинетных теста ЮMoney приняты новым сервером и доставлены в Улей с 200, pending=0

### Платежи без подписок, достоверность доступности и push (2026-09-28)

- [x] По явному разрешению пользователя восстановить две quarterly-подписки 17:33/17:36: maksimka892@gmail.com и luntiksi70@gmail.com до 28.12.2026; независимое чтение и replay подтвердили отсутствие повторного начисления
- [x] Установить причину: уведомления этих оплат не достигли nginx/API, исходные заявки pending; пересчёт срока не причина
- [x] Доставку уведомлений вынести на независимый сервер 153.52.117.159; пользователь переключил кошельки, два теста доставлены в Улей с 200
- [x] Воспроизвести недоказанный SNI-вывод, длительность 654.93 с и уменьшение числа проб; подготовить локальный фикс классификации/параллельности/отображения missing nodes
- [x] Проверки: classifier 55, refresh 9, polling 4, port-plan 10, kick-storm OK; admin-ui build
- [x] По явной команде пользователя stable deploy диагностики выполнен: health44мс/kick0, checksum158+UI совпали, wdtt PID764/старт и WDTT_API/CELL_API DNAT прежние
- [x] Прочитать свежий отчёт после deploy/заявки c2e7f0628fce460da04ff82646c32332: 16:51:59UTC, 64.54с, три российские ноды во всех основных пробах, pending=false; ложного SNI-вывода нет, SSH снова доступен
- [x] Повторный явный push: main 717aedd, android 857f3a2, pc a62a074, openwrt 3c36ca9; origin HEAD проверены. Пустые Android CRLF-diff сняты. iOS оставлен локально по выбору пользователя, несвязанные OpenWrt API-priority/timeout + test сохранены вне коммита

### Версии и локальные сборки после приёмки (2026-09-28)

- [x] Поднять Android/PC/OpenWrt 1.0.167 → 1.0.168; iOS 1.0.0/build 1 → 1.0.1/build 2
- [x] Сначала Android debug и Windows debug: версия 1.0.168, Android 278 JVM/PC 121 проверка успешны
- [x] Затем release Android, Windows x64, Linux amd64 DEB и OpenWrt (4 архитектуры)
- [x] Проверить версии/подпись/упаковку, сохранить артефакты и SHA-256; Mac собирает пользователь, push отдельно. Android 278 / PC 121 / OpenWrt 41 тест прошёл

### Исправление задержки предоплаты и проверка ЮMoney (2026-09-28)

- [x] Проверить квартальное сложение на сервере; дата 10.12 относится к monthly_5
- [x] Явно показать выбранный тариф и сумму сроков; подготовить quotes в профиле для всех клиентов
- [x] Android: заменить общий preview API платёжным каналом; удерживать bridge при старой active подписке
- [x] Unit/HTTP/browser проверки, PC build, Android debug 278 JVM tests
- [x] Stable: 162 checksum, health 44 мс, kick 0, wdtt/DNAT всех сот прежние
- [x] Целые дни в тексте/preview JSON, 57 backend checks, stable одного renewal-файла; точный остаток сохранён
- [x] Android: ограничить Wi-Fi public probe, локальный запуск оплаты, защита от cleanup стартового prefetch; debug 16:15 / 278 JVM OK
- [x] Установить debug и повторить реальное открытие ЮMoney на LTE и Wi-Fi; не отправлять деньги. Bootstrap MTU 1200 исправил ERR_TIMED_OUT; пользователь подтвердил обе сети и ручную приёмку

### Предоплата подписки 3/5 устройств (2026-09-28)

- [x] Backend: единый расчёт preview/activation, перенос стоимости остатка в дни, сохранение цены покупки
- [x] Сохранение ставки после повторных продлений; сериализация платежей и webhook replay
- [x] Android / PC (Windows/Linux/macOS) / iOS / OpenWrt: «Оплатить заранее», тарифы, предупреждение
- [x] Подтверждение по платежу вместо старой active подписки; TV focus
- [x] 53 backend tests + 41 OpenWrt + браузерный сценарий + Android JVM tests; PC/admin-ui build
- [x] Android debug собран; исходники iOS обновлены (Xcode build на Mac отдельно)
- [x] Stable backend: health 200/37 мс, kick 0/20 с, schema/preview/theme OK, 162 checksum совпали, wdtt/DNAT всех сот прежние
- [x] Пользовательская приёмка Android: пользователь проверил вручную, «всё вроде хорошо» (2026-09-28)

### Нулевые внешние измерения (2026-09-28)

- [x] Воспроизвести 0/0 на живом отчёте и добавить проверку total>0
- [x] Регрессии поздних/частичных ответов; сохранить результаты и ждать до 45 с
- [x] Корректный summary и UI для отсутствующих измерений; тесты VPN прошли
- [x] Живые результаты проверены чтением штатного отчёта и логов; дополнительная контрольная проба не запускалась
- [x] Stable deploy: Соты 1/2/4 RU TCP+ping 3/3, сота3 ping 2/3; total=0 нет, unknown=0, WDTT/DNAT сохранены, kick 0/20 с

### Пробы сот (2026-09-28)

- [x] Воспроизвести отсутствие ru/world у Соты 4 и ложные UDP timeout
- [x] Проверять все активные узлы; сначала базовые ping/TCP каждой соты
- [x] Запускать пробы после успешного auto-provision через общую очередь воркеров
- [x] Убрать зависимость UDP от executor и нейтрально отображать отсутствие ответа
- [x] Регрессии очереди, provision и UDP + существующие проверки; сборка админки
- [x] Stable deploy: Сота 4 agent_tcp РФ 3/3 + мир 2/2, нет ложных UDP timeout; очередь обработана лидером, WDTT/DNAT сохранены, kick 0/20 с

### QR-вход (2026-09-12)

Быстрый вход: ТВ показывает QR, телефон сканирует (и наоборот — уникальный код пользователя).

- [x] Backend `QrLoginService` + `/api/auth/qr/*` + unit-тесты
- [x] ThemeResponse / админка Оформление
- [x] Android: вкладка QR + сканер + меню (TV focus)
- [x] PC / OpenWrt / iOS
- [x] Деплой backend (`deploy_stable.py`); live `/api/auth/qr/start` 200
- [x] QR убран из меню; сканер у темы / лога; декодер YUV + approve API
- [x] Кнопка сканера — иконка; полный экран + полоска; без дыры SurfaceView
- [x] Debug: Android `SilentVPN-debug.apk`, PC `build-debug-14557`
- [x] Корень «скан ничего не делает»: самодельный QR PC/OpenWrt не декодировался; encoder → `qrcode`
- [x] QR только Smart TV; внешний сканер → deep link → кнопка подтверждения; VPN не рвём
- [x] ТВ не входил после confirm: poll одноразовый + пересоздание QR; retry poll + reuse сессии; деплой stable
- [x] Poll QR на ТВ через bootstrap overlay (приложение было вне туннеля)
- [x] Симуляция: nested skip-if-active overlay роняет poll; lease + poll после qrStart
- [x] ТВ poll на public API (как телефон) + не cancel своей poll-job до goToMain
- [x] publicHiveApi в обход getServerUrl; 403 poll не молчит; JWT даже без слота устройства
- [x] Приёмка: QR → confirm с телефона → ТВ входит
- [x] Хвосты QR на ПК/OpenWrt удалены (вкладки уже не было)
- [x] Хвосты QR на ПК/OpenWrt удалены (вкладки уже не было)

## Открытые задачи

### Тарифы 3/5 устройств (2026-09-20)

- [x] Backend: планы `*_5` (330/594/792), `max_devices` из активной подписки, `/payments/plans` с devices
- [x] Theme: подписи «3 устройства» / «5 устройств»
- [x] PC / Android / OpenWrt / iOS: выбор тира + тарифы; бейдж Сессии N/M
- [x] Оформление ClientPreview; тесты; `deploy_stable.py` (health 0.040с, wdtt active, kick 0)
- [ ] Приёмка: магазин 3/5, после оплаты `max_devices` и Сессии N/5; Ctrl+F5 админки
- [x] Пуш: `main` `b34e359`, `pc` `f40f5b6`, `android` `fdd26fe`, `ios` `564cbbe`, `openwrt` `6d18834`
- [x] Hotfix: `/plans` без *_5 по умолчанию; bootstrap оплаты игнорит БС (YuMoney на LTE)
- [x] Hotfix: bootstrap не сужает AllowedIPs при apiOverlay (YuMoney ERR_TIMED_OUT); revoke clamp expires_at; деплой + debug APK
- [x] Откат YuMoney-пути к релизу 1.0.167 (`WireGuardHelper` = `dd9dc03`, без BootstrapAppExcludeDecision); debug APK
- [x] Сверка с `dd9dc03`: оплата/WG/libclient как в релизе; отличия только UI тарифов 3/5; debug APK 13:19
- [x] Откат android: hard `33e70a3` + cherry-pick только магазин 3/5; VPN как релиз; debug APK
- [x] Подключение откатил к релизу (`2870627`); сняты все YuMoney AllowedIPs-эксперименты; debug APK
- [x] Patch оплаты 3/5: SemanticKey+PaymentTunnelPolicy+prepareBootstrapInternet; тесты ok; debug APK
- [x] Приёмка YuMoney на LTE: пользователь подтвердил «всё отлично»
- [x] Пуш android `0ddf0bc` (force-with-lease, вместо `f0401d0`)

### Админка: Оформление как текущий клиент (2026-09-20)

- [x] Превью меню: Подписка, Исключения, DNS, Выбор сервера, Бонусы, Сессии — без QR и без Telegram в release
- [x] Экраны DNS / Выбор сервера / Исключения (Сайты·Приложения, ЧС·БС); QR только Smart TV
- [x] Деплой admin-ui

### Админка: OpenWrt в Обновлениях (2026-09-20)

- [x] `PLATFORMS` + upload `.tar.gz`/`.tgz`; GitHub `silent-vpn-openwrt-{ver}.tar.gz` + Pages `silent-vpn-openwrt.tgz`
- [x] Карточка OpenWrt как Mac (загрузка + GitHub, без VPS-сборки и nightly)
- [x] Деплой `deploy_stable.py` + Ctrl+F5 админки

### Доступность: pending в деталях (2026-09-20)

- [x] check-host `pending` больше не 1/3 и не `pending×N` в «Ошибки»; деплой `deploy_stable.py`

### Регресс ACK-lane: предзагрузка и видео на ПК (2026-09-19)

- [x] Корень: prio-ветка (`n≤128`) не двигает `rrIndex` → все ACK загрузки на одном воркере/релее; chunk 32 на границе anti-replay WG
- [x] Откат диспетчера к `chunkSize=8`, снят `dispatcher_policy.go` и `PrioCh`; Allocate-gate / quota-wait / DTLS 30 с оставлены
- [x] `go vet` + тесты PC и Android ok; debug ПК `build-debug-555393`, APK `android/SilentVPN-debug.apk`
- [x] Push `pc` `7893df2`, `android` `33e70a3`
- [x] Релизы 1.0.167 на откате: NSIS `build-release-v141-639012`, `.deb`, APK, OpenWrt tarball (20.09 утро)
- [x] Залить 1.0.167 на GitHub Releases + `releases.json` на Pages (exe/apk/deb/openwrt, размеры = откат ACK-lane)
- [ ] Приёмка: предзагрузка и видео на Сервере 1, 4PDA-приложение
- [ ] Потолок 53/55 воркеров: нужен лог рампа с ПК (есть ли «Квота relay, ждём без refresh» / 486)
- [ ] Улей: жёсткий ребут хостера 18:47 UTC 19.09 + `silent-vps-cleanup.service` failed — разобрать отдельно

### Дашборд: краткие провалы метрик сот (2026-09-28)

- [x] Диагностика: несовпадение build_id и рестарты агентов каждые 45–50 с
- [x] Upgrade/provision копируют весь SHIPPED; регрессионный тест и preflight stable
- [x] `deploy_stable.py`; все 4 версии совпали, 96 опросов без провалов, wdtt PID прежние, kick 0

### Дашборд: онлайн всех нод (2026-09-20)

- [x] Корень: `wg_live=0` затирал людей на соте; standby глотал `/internal/online`
- [x] `node_online_shown` = max(БД, WG); прокси online на Улей + `X-Hive-Cell-Id`
- [x] Тесты hive_slots + cell_standby_online; `deploy_stable.py` health 0.041с, wdtt active, kick 0
- [x] VK-хеши по пользователям: зелёные были только `is_connected` (9), шапка — WG (67). Теперь тот же live-ключ (+ GETCONF extra)
- [ ] Приёмка: шапка = сумма карточек; в «Серверные VK-хеши» онлайн ≈ шапка, не 9 vs 67
- [ ] Ctrl+F5 админки после деплоя

### DNS в туннеле и 53 воркера на Сервере 1 (2026-09-19)

Разбор лога: `[Основной] Потоков=63`, `[READY] (x53)`, `DNS: Как на сервере`.

- [x] Клиентский DNS приложений — в WG на **всех** слотах (`DNS=` + `AllowedIPs 0.0.0.0/0`), не только 2/3
- [x] Воркеры libclient на основном VPN **вне** туннеля (ЧС приложения) — иначе TURN/DTLS замирает на 2–3, не на 53
- [x] «Свой DNS» — тот же WG DNS для **всех приложений в VPN**, не только браузера; воркеры его не используют
- [x] Улей: фильтр выкл → DNAT `:53` на `1.1.1.1` (как Сервер 4), без рестарта wdtt
- [x] На Улье 149 WG peer: live 12, never-hs 121 — хвосты GETCONF; «капча группы 2+» в логе — сторож через 75с, не VK
- [x] GC: known только `wg_public_key` (live-ключ больше не защищает never-hs)
- [x] Снял extras пачкой: drop 125, after peers 24 live3m 11 never 0, wdtt active
- [x] 53/63 на Сервере 1: хвосты WG не причина; DTLS/UDP тюнинг на Улье
- [x] UDP/TURN до Улья `:56000`: путь живой (20/20 с соты 1, VK TURN WRAP OK, фаервол ACCEPT). Не дыра после смены IP. check-host UDP timeout на всех трёх — wdtt не echo
- [x] outdated token STREAM 700: refresh с attempt 2 работает (лог 21:20); лог 21:37 — Success attempt 1
- [ ] Воркеры 55/53 на Улье: Сервер 1 пока оставляем (возможен IP). Allocate gate / quota wait / ACK-lane в 1.0.167. Приёмка 63 — позже
- [x] YouTube серые превью: убран 20 мс dwell mid-flow; ACK-lane+chunk остались
- [x] OTA: github.io `releases.json`, hive check skip. Релиз 1.0.167 на Pages + GitHub Releases (откат ACK-lane)

### Удаление сессии с клиента при VPN (2026-09-19)

- [x] Корень: overlay no-op → HTTP к `10.66.66.1:8000` с LTE IP, таймаут 12 с
- [x] `withUserBackendApi` → TunnelApiProxy; `UserApiRoute.TUNNEL_PROXY`
- [x] Unit `ApiRoutePolicyTest` / `TunnelHttpPolicyTest` (DELETE без body)
- [x] 502 Upstream error: HttpURLConnection DELETE; OkHttp bindSocket; LTE без public failover
- [x] Откат short-bootstrap (stopVpn): промокод и удаление сессии → includeAppOverlay, VPN не рвём
- [x] 10.66.66.1:8000 с `10.66.13.3` таймаут (шлюз соты) → failover на :9100 внутри WG
- [x] Overlay+nip.io ломал VPN — полный откат на origin, схема 1.0.165 (`runPromoShortBootstrap`)
- [x] Удаление сессии при VPN — тот же short bootstrap, что промокод до смены IP
- [x] Приёмка: VPN выкл — промокод и удаление через временный bootstrap; схему оставить; push `origin/android`

### Egress Улей / сота 3 как соты 1–2 (2026-09-19)

- [x] Срез: Улей без TCPMSS/TTL/IPv6-drop/`mtu_probing`; сота 2 с clamp; сота 1 с probing+TTL
- [x] `hive_egress_tune.py` + apply Улей и сота 3; wdtt active; unit `test_hive_egress_tune_unit.py`
- [x] Приёмка Сервер 1: сайты летают; 4PDA — корень DNS Яндекса, Cloudflare DNS лечит (оставили как есть)
- [ ] Сервер 4: страницы тугие из‑за US HOSTKEY (RTT), не MSS; TPROXY выключен

### Админка: сессии устройств (2026-09-19)

- [x] Правая панель в «Пользователи» как история в подписках
- [x] `GET/DELETE /api/admin/users/{id}/devices` (+ delete all)
- [x] Unit `test_admin_user_devices_unit.py` (без секретов в JSON)
- [x] Приёмка + push `origin/main`

### Пробный период: оплата сразу (2026-09-18)

Пользователи хотели оплатить, не дожидаясь 3 дней. Trial и «3 дня» не связывали.

- [x] `can_buy_paid_plan` / `end_trial_subscription` + `POST /api/admin/users/{id}/end-trial`
- [x] Админка: чип «Пробный» только снимает trial, без kick VPN
- [x] Android / PC / iOS / OpenWrt: магазин на пробном — **откатил 19.09** (force-push)
- [x] Тесты `test_subscription_filters_unit.py`, `ShopOfferPolicyTest`, OpenWrt dock
- [x] Деплой backend (`deploy_stable.py`): health 0.044с, wdtt active, kick 0
- [x] Push `main` `416d4ce`, `pc` `b675b04`, `android` `630481c`, `ios` `fa5e59a`, `openwrt` `53f029b`

### Android ложный «Перезапуск транспорта» на лежащем телефоне (2026-09-15)

vivo V2520A: сеть не терялась, звонка не было, в логе `[СЕТЬ] Перезапуск транспорта`.

- [x] Корень: OEM INTERNET-blip ≥400 мс → `lastBlackoutAtMs` → `cell_gap_restored` / `validated`+blackout 60 с → kill libclient
- [x] Gap того же wifi/cell только ≥3.5 с; короткий blip DISCARD (метку сбрасываем)
- [x] `wasRealPauseOrBlackout`: пауза 8 с или дыра ≥3.5 с; Wi‑Fi↔LTE / RAT / handover / звонок без этой метки
- [x] Короткое VALIDATED-мигание больше не планирует recover
- [x] `NetworkRecoveryPolicyTest`; Debug `android/SilentVPN-debug.apk`
- [x] Приёмка 18:47/18:50: порог 3.5 с не хватил — gap/handover всё равно forceFull kill при живых 54–63 воркерах
- [x] `shouldKeepHealthyTransport`: живой libclient не убиваем на gap/handover/validated; Wi‑Fi↔LTE / RAT / звонок / пауза 8 с — как были
- [x] В логе restart теперь с причиной в скобках
- [x] Приёмка idle 2026-09-15: на лежащем vivo рестартов нет
- [ ] Приёмка переподключения: Wi‑Fi↔LTE / вышка / звонок — VPN сам встаёт (ещё не гоняли)

### Админка доступности: ложный «блокировок нет» (2026-09-15)

Скрин Улья: локально API/TLS ok, из РФ TCP+TLS 0/2 timeout, ping 1/2, DNS 2/2,
онлайн 54 — баннер «Блокировок не обнаружено».

- [x] Это не внутренний сбой: сервис жив (локальные пробы + онлайн). TCP к Улью из РФ/этой сети таймаут (22/80/443/8443) — вмешательство/whitelist на TCP, UDP WG жив
- [x] Классификатор: port_block если TCP all_failed, а ping не all_failed (дырка all_ok vs blackhole)
- [x] Тест `test_hive_https_timeout_from_rf_is_port_block_even_if_ping_partial`; `python scripts/test_availability_unit.py` 41 ok
- [x] Деплой `ai/availability_classifier.py` на Улей (`deploy_stable.py` 16.09 и 17.09)

### Улей: публичный TCP из РФ (2026-09-15)

Не падение сервиса. **2026-09-16:** из этой сети Улей `:80` открыт, `:443`/`:22`/`:8443`
timeout (это уже **порт**, не полный blackhole). API жив в туннеле и через соты `:9100`.
15.09 весь TCP к `89.125.188.100` таймаутил. Не SNI. Похоже на ТСПУ/whitelist по порту
(443 и 22), UDP WG и HTTP :80 с IP сот живы.

- [x] Не чинить 443 DNAT на том же IP (пакеты не доходят; клиенты без обновления бьют в :443)
- [x] Деплой 16.09 `deploy_stable.py`: классификатор (DNAT не советуем + `tls_entrance_broken`), письма с резервными ссылками, dry-run `port_plan`. wdtt active, kick 0, DNAT туннеля ok
- [x] SSH-деплой не падает на плавающем блоке: повторы + `SSHException` в `connect()`, env `DEPLOY_SSH_ATTEMPTS`
- [x] Регресс писем 16.09: `HIVE_API_ALT_PORTS` пустой, в standby сначала соты `:9100`, не мёртвые `:2083`
- [x] Сота→Улей: к `:8000` добавлен `:80` (тот же nginx allow); nip.io по-прежнему последний
- [x] Dry-run кольца серверов: `ai/cell_relay_policy.py` — если Сервер 4 режут, предлагает вход через живую соту. Туннеля нет, `executed=False`, wdtt не трогаем
- [ ] Хоп сота→Улей внутри WG: WG-связи сота↔Улей сейчас нет (у соты `10.66.66.1` — свой шлюз). Нужен отдельный wg-интерфейс (не `wdtt0`, чтобы не задеть peer GC) либо промежуточно HTTPS-first с проверкой сертификата
- [ ] Датаплейн кольца (`silent-mesh0` сота↔сота, fail-open watchdog как у AI-exit): без него «войти через Соту 1» даст выход Соты 1, не ИИ-выход. Клиентов не меняем, пока туннеля нет
- [x] Подтверждение email/сброс пароля мимо 443: резервные ссылки на соты в письме (`email_links.py`); один хост — одна ссылка, IP Улья в резерв не берём
- [x] SMTP с Улья: IPv4+timeout 12с; если mail.ru unreachable — сота `/v1/smtp-send`. Деплой 17.09, wdtt active, kick 0
- [x] Аудит Улья: вторжения нет (ufw inactive, DROP на 443/22 нет, лишних ключей нет, входы только админ-ПК и Сота 1, контейнеры штатные). Блок внешний и плавающий
- [x] Вход Улья цел: TLS 1.3, сертификат до 28.11.2026, `api8000:200`. `000` на `https://127.0.0.1` — это `return 444` для чужого Host, не поломка
- [x] Классификатор: локально TCP 443 open + TLS/HTTPS мертвы → `service_down`, а не «блокировок нет» (`tls_entrance_broken`, 44 теста)
- [x] Dry-run запасного порта: `availability_port_plan.py`, `port_plan` в отчёте, карточка в админке. Портов не открывает
- [x] Исполнитель автосмены: nginx `listen 2083`; публикация в тему. 1/2 check-host тоже открывает `:2083`, 443 не закрываем. Кандидатов зовём при любой резке с РФ
- [x] Register «API endpoint not found» при живом overlay: Host nip.io на 10.66.66.1 → 301 POST→GET. Nginx :80 `/api/` без 301; Android не rewrite Host туннеля
- [x] Temp VPN не давал интернет почтовым клиентам: includeApplications на OEM no-op. Bootstrap = полный туннель minus VK
- [x] Gmail на temp VPN: IPv6 leak мимо WG. Bootstrap `setBlocking` underlay
- [x] Письма не доходят даже на Wi‑Fi: From не домен SMTP + Улей первым. Соты first, envelope = SMTP_USER
- [ ] Маскировать секреты в любом новом shell-аудите (`ps aux` светил `-password` wdtt)
- [x] 443 никогда не закрывать автоматом; закрывать только ранее открытый alt-порт после grace (`hive_api_port_exec`, KEEP_FOREVER)
- [ ] `verification_token` без TTL (в письме «24 часа») — добавить срок
- [ ] Клиент→сота `:9100` и сота→Улей `:8000` plaintext: пароли/JWT открытым текстом, пока вход идёт через соты. Нужен TLS или хоп по WG
- [x] Сота `:9100` и standby `10.66.66.1` сами ходят на Улей `IP:8000` (не nip.io) и отдают вход/оплату/подписку/sync; снимок только если Улей с соты реально мёртв. Сота 1/2 залиты, Сота 3 агент обновлён 2026-09-15 (`silent-cell-agent`, `:9100` снаружи закрыт, sync-state 401)
- [x] Сервер 4 `10.66.66.1:8000 FAIL`: Сота 3 слала на Улей `:8000` (RST) и не была в nginx allow (403). DNAT → Улей `:80`, nginx `allow 192.177.26.38`, CELL_API `:8000→:80`. wdtt/api не рестартили. Приёмка: reconnect ПК
- [ ] Публичный API/админка — через туннель `10.66.66.1` и `standby` сот `:9100`, не nip.io
- [x] ПК: на соте IP Улья не в Bypass; админка `10.66.66.1:8000`; SSH fallback `10.66.66.1:22`
- [ ] Прятать Улей: 443/22 с интернета только с IP сот + WG; nip.io не светить как основной вход
- [x] Новый IP Улья `89.125.188.100` / `89-125-188-100.nip.io` (кабинет OneDash 2026-09-18): код + LE + соты socat/`HIVE_QUEEN_IP` + `deploy_stable.py` (wdtt не рестартили). Пересборка PC/Android/OpenWrt 1.0.166. iOS не пересобирали. **ЮMoney notify:** тест кабинета 19.09 17:08 — sign ok, 200.
- [x] Аудит HEAD 2026-09-18: классификатор pending/probe_error, не port_block при живом HTTPS, без REDIRECT 8443→wdtt
- [x] Запасной порт: публиковать только `open`, 8443 forbidden, stale из reach; автосмен по-прежнему выкл
- [x] Deny unique tmp; read_failed не снимает SILENT_DENY; unpaid cursor + offline только своих ключей
- [x] nginx `:80` allow `172.16.0.0/12` (403 /health с 172.18.0.1)
- [x] Dry-run смена IP: `ai/ip_rotate_policy.py`, чеклист читателей, без покупки
- [x] OneDash адаптер: GET inventory + карта IP→vps, change-ip в API 2.0 нет, POST заблокирован
- [x] ПК nip.io timeout: с соты Улей не в bypass; слот Улья → 10.66.66.1; debug `pc/build-debug-167309`
- [ ] Android: после OTA 165→166 Сервер 1 не крутит кеш старого IP Улья (нужен новый APK 1.0.166; приёмка)

### PC Wi‑Fi + ISP whitelist (2026-09-15)

ПК на Wi‑Fi: конфиг/тема/хеши/подписка раньше шли напрямую на Улей. Overlay-правки
и 8с escalate на капчу откатили к `origin/pc` (git restore) по просьбе 2026-09-15.

- [x] Откат всех локальных PC-правок к HEAD (`be89f2c`): connectPolicy/overlay удалены
- [x] На соте IP Улья больше не в Bypass — админка/SSH через туннель (как Android)
- [x] Кнопка админки при VPN: `http://10.66.66.1:8000/dashboard`, без fallback на nip.io
- [x] Debug: `pc/build-debug-hiveadmin/win-unpacked/SilentVPN-Admin.bat`
- [x] На слоте Улья syncconf оставлял мёртвый `10.66.66.1` — после syncconf проба :8000, иначе полная переустановка WG
- [x] Все клиенты: Улей HTTPS → соты `:9100` (PC/Android/iOS/OpenWrt). Debug APK `android/SilentVPN-debug.apk`
- [x] OpenWrt пакет пересобран (`dist/silent-vpn-openwrt-1.0.165.tar.gz` + wdtt). На лендинге локально `e2ac6c4`; Pages 403 — пуш `silentvpn3.github.io` нужен аккаунт `silentvpn3`, не `footballpredictions`
- [x] Debug: `pc/build-debug-69815/win-unpacked/SilentVPN-Admin.bat`
- [ ] Приёмка: VPN вкл → в логе `tunnel API 10.66.66.1:8000 ok`, админка открывается

### Android БС исключений (2026-09-14)

ЧС работал, БС на теле не применялся (no-op full tunnel). На сервере 2 маскировалось.

- [x] Корень: `resolveAppTunnelPolicy` всегда `whitelist=false`
- [x] `AppTunnelRouting` + тесты; БС = includeApplications без Silent/VK
- [x] Приёмка на сервере 2 маскирует баг (IP соты не в блоклисте Ozon/WB)
- [x] БС через exclude complement (как рабочий ЧС); пустой БС ≠ full tunnel
- [x] Приёмка: БС без галочек на Ozon/WB — магазины не видят VPN

### Game exit — Сота 2 / Dota UDP (2026-09-12)

Мodem + белый список: исключения Steam нельзя. Нужен UDP путь через VPN к SDR Valve.
Сота 2 (`78.17.74.27`). Runbook: `backend/GAME_EXIT_NODE.md`.

- [x] Ф0 audit + probe Steam SDR (host + netns) — **UDP_PATH_OK** с соты (мелкие пакеты)
- [x] Ф1 udp-tune (sysctl UDP + TCPMSS, без обхода SILENT_DENY); wdtt active
- [x] Корень: клиентский MTU 1200 < Steam ~1300 → PC/Android MTU **1420**, сота2 wdtt0 **1420**
- [ ] Приёмка: пользователь — `netsh mtu=1420` на wg-turn **или** новый PC-билд; Dota ping/matchmaking
- [ ] Флаг `game_exit` + слот «для игр» — только если понадобится изоляция после приёмки

### OpenWrt-клиент (2026-09-12)

Папка `openwrt/` — свой агент + веб, совместим с тем же backend. Не LuCI/Amnezia-форк.

- [x] Каркас: агент `silent-vpn-ctl`, CGI, dnsmasq `{lan-ip}.silent.vpn`, web UI из ThemeResponse
- [x] INSTALL.md + локальный preview `python scripts/preview.py`
- [x] Веб на весь экран, не phone-frame; контролы как у клиентов (2026-09-12)
- [x] Поддержка = иконки Telegram; сессии OpenWrt+имя; 4 сервера; змейка на бегунке; DNS; RU-direct в исключениях
- [x] Тумблер = Android/PC (тень, змейка по краю); preview — живой вход на Улей
- [x] Док как у клиентов: Бессрочно / Оформить подписку; без 9999 дн. у админа
- [x] Оплата YuMoney без Referer (как Android), не с 127.0.0.1
- [x] Универсальный `silent-vpn-openwrt-*.tar.gz` (все arch) + `install.sh deps` / `install`
- [x] Кнопка «Роутер» на лендинге → страница `#openwrt` (без скачивания с главной)
- [x] Одна команда wget|sh; пакет сам ставит wdtt под arch (aarch64/arm/mipsel/x86_64)
- [x] opkg (23/24) или apk (25+): скрипт сам выбирает по версии OpenWrt
- [x] Удаление одной командой (`openwrt-uninstall.sh`): файлы, UCI WG/firewall/DNS, пакеты
- [x] Вход в веб Silent только по LAN-кабелю, не с Wi‑Fi (LuCI по IP с Wi‑Fi ок)
- [ ] Приёмка на живом OpenWrt 23.05+ (команда, логин, тумблер, LAN в туннеле)
- [ ] Слот в админке «Обновления» / OTA ipk, когда появится пакет

### Admin-debug quality monitor (Android, 2026-09-11) — СНЯТО

- [x] **Полностью вырезано 2026-09-11:** клиент + API + админка Hive Quality. Не возвращать без рабочего канала на LTE без reapply WG.

### AI exit node — Сота 3 / Сервер 4 (2026-09-06)

Runbook: `backend/AI_EXIT_NODE.md`. Выход = WDTT + гигиена ноды. WARP/TPROXY сейчас **выкл** (Gemini на HOSTKEY).

- [x] Ф0–Ф5 AI-exit (гигиена, DNS, fail-open proxy, egress-check)
- [x] **Приёмка 2026-09-08:** веб и приложения нейросетей ок на прямом IP соты; ChatGPT app на HOSTKEY не входил. WARP включали — Google/Gemini отвалился, снова **выкл**.
- [x] **Открыть всем + 1.0.165:** `admin_only` снят; слот только у клиентов 1.0.165+ (`X-App-Version`). 1.0.164 слот не видит. WDTT-spill на `ai_exit` не льёт.
- [x] **Harden сот 1–2** (2026-09-09): ufw active, TTL 64, IPv6 forward DROP, `silent-cell-hardening` enabled; wdtt/9100/tunnel не трогали
- [x] **Профиль для ИИ из админки** (2026-09-09): тумблер ставит/снимает hygiene+dns на соте; без WARP; rename «ИИ-выход»→«Профиль для ИИ»
- [x] **PTR / geofeed / План Б ASN — отложено** (2026-09-09): пока Сервер 4 работает — смысла нет; вернуться при капчах/бане IP или смене провайдера
- [x] **Админ-выдача года не плюсует хвост** (2026-09-09): grant от now; починен `my@silent27-99.ru` 2028-03→2027-09
- [ ] При необходимости резидентный SOCKS (`proxy --chain socks5://…`), не WARP — только если снова капчи

### Debug↔release VPN залипание (Android, 2026-09-11)

- [x] Диагноз: два UID; после свайпа sibling оставляет зомби-TUN; `findOurVpnNetwork` чужой не видит
- [x] Sibling teardown broadcast + ожидание перед WG UP + `force` clean slate; tunnel name `silent`/`silent_dbg`
- [ ] Проверить на телефоне: VPN в release → свайп → debug connect (и наоборот) без airplane/ребута

### Ложные / пропущенные переподключения VPN (Android, 2026-09-11)

- [x] Диагноз ложных: чужая сота при Wi‑Fi → blackout/VALIDATED → лишний restart
- [x] Фикс чужой сети: `isOurUnderlyingNetwork` (2026-09-06)
- [x] **Регресс «не переподключает»:** handover blackout, очередь recover на звонке, full restart после pause — 2026-09-11
- [ ] Проверить на телефоне: Wi‑Fi↔LTE, airplane, звонок, потеря сети — без рубильника; на месте без самопроизвольных рестартов

### Linux-клиент (2026-08-29)

- [ ] **Linux-клиент = тот же PC Electron, UI и включение VPN 1:1:** не отдельная ветка/репозиторий. Тот же React renderer, тот же тумблер (bootstrap 2 мин → login → полный `0.0.0.0/1+128/1` + bypass), `device_type=pc`. Платформенный слой: WireGuard (wireguard-go / kernel + pkexec), `wdtt-client` linux/amd64, исключения приложений через `/proc`, OTA AppImage (`platform=linux`). Сборка: `pc/build-linux.ps1` / `pc/build-linux.sh`
  - [x] Код: `wireguardLinux.js` + helper, wdtt path, exclusions `.desktop`/`/proc`, OTA `linux`, тесты
  - [x] Кросс-компиляция `wdtt-client` linux/amd64 с Windows (~12 МБ)
  - [x] Собрать установщик `.deb` (`Silent VPN Setup 1.0.163.deb`) — двойной клик открывает установку
  - [x] Деплой backend (`platform=linux` в updates) — 2026-08-29 `deploy_stable.py`: health 200 (~42 мс), `wdtt` active, kick 0; админка «PC (Linux)»
  - [x] **Права как Windows:** пароль один раз при установке `.deb`, тумблер без pkexec (systemd helper + socket). Новый `Silent VPN Setup 1.0.163.deb` — переустановить
  - [x] **Админка Обновления = PC/Android:** скачать / собрать / стоп / авто 00:00 / удалить + `build_linux.sh` + Docker-образы на Улье — 2026-09-10
  - [x] **Лендинг кнопка Linux** + publish GitHub `.deb` → `releases.json`/`index.html` — 2026-09-10

### Mac-клиент (2026-09-10)

- [ ] **Mac = тот же PC Electron:** `wireguardDarwin.js` + LaunchDaemon helper, `wdtt`/`wireguard-go` darwin-arm64, OTA `platform=mac`, админка «PC (Mac)»
  - [x] Код helper + Darwin WG + wiring main/ota/preload + тесты
  - [x] Кросс-сборка бинарников с Windows (`build-mac.ps1`) → `resources/mac/`
  - [x] Backend upload/check `platform=mac` + админка (загрузка .dmg; сборка на Улье — нет)
  - [ ] **Собрать `.dmg` на MacBook:** `./build-mac.sh` → `build-mac/Silent VPN Setup 1.0.165.dmg`
  - [ ] Приёмка VPN на Mac (helper password once, тумблер, bootstrap)
  - [ ] Лендинг кнопка Mac (по желанию)

### Чистка olcrtc и установка на ТВ (2026-08-23)

- [x] **Вычистить olcrtc до конца (код + деплой Улья):** 2026-08-23 `deploy_stable.py` — агенты no-op, settings всегда off, cell-agent apply/create 410. На проде: `wdtt` active, DNAT на API, health 200, `olcrtc2_disabled True`, живых `olcrtc*` нет. Соты подтянут cell-agent автоапгрейдом. Релиз APK/EXE без .so — отдельно
- [ ] **OTA на Android TV / Smart TV:** причина — жирный fat-APK 90 МБ (`1.0.161` на проде) с мёртвыми `libolcrtc.so`/`libolcrtc2.so` (~190 МБ uncompressed на 4 ABI). ТВ не ставит (часто `INSUFFICIENT_STORAGE` / «приложение не установлено»). Gradle уже исключает эти .so; нужен новый OTA-релиз. Manifest/leanback не ломали

### olcrtc стабильность (план 2026-08-14)

Полный план: `.cursor/PLAN_OLCRTC_STABILITY.md`.

- [x] **Фаза A — PC меню обхода как 1.0.160:** диалог «Применить?» + `VK → olcrtc` (не футер Было/Будет)
- [x] **Фаза B — 1 комната на клиента:** Telemost `max_clients=1`; assign empty; heal БД на проде; скрипты max=3/25 исправлены
- [x] **Фаза C — доставка конфигов:** LTE/БС без public fallback при живом tunnel; dual-cache изоляция; PC timeout olcrtc 90с
- [x] **Фаза D — устойчивость (код):** HB через SOCKS/tunnel; failure после liveness streak; lastFailed не стартуем
- [x] **Сота 1 CPU:** warm TM cap=2 (агент больше не ставит 20); prune 73→11 — 2026-08-14
- [x] **Сота 1 idle 20–50% без клиентов:** idle `olcrtc2-srv` warm; TM warm=0, units сняты, CPU≈0% — 2026-08-14
- [x] **PC SOCKS miss после warm=0:** warm TM=1 + retry новой комнаты; debug `build-debug-144543` — 2026-08-14
- [x] **TM Wi‑Fi старт >30с:** без carrier-probe на assign; ICE wait 8с; PC `496328` + APK — 2026-08-14
- [x] **WDTT-баланс мимо olcrtc:** Сота 1/2 не spill; только 3+ / Улей — 2026-08-14
- [x] **Android: не рвать комнату** на liveness/stream_dead — native reconnect; рестарт только process_exit
- [x] **Android: TM freeze / нет конфига WB / вылет VK** — без gstatic-проб на живом туннеле; Apply fetch пустых слотов; hardReset при уходе на VK
- [x] **Сота 1 сеть/CPU:** egress ~320 Мбит ок; снят `CPUQuota=50%` с живых olcrtc2 (без рестарта сессий)
- [x] **Сота 2 сеть/CPU:** то же (WB); egress ~540 Мбит, steal 0%; квота снята без рестарта
- [x] **Android TM reconnect + PC тумблер/лог/обход:** epoch не убивает новый SOCKS; PC статус как Android; лог чистится на connect; bypass commit/localStorage
- [x] **Первая загрузка медленная:** DNS шёл через VP8-несущую; вернули fake-ip (PC sing-box) / `mapdns` 198.19.0.0/16 (Android) — резолв на соте. APK + PC `build-debug-182837` — 2026-08-14
- [x] **olcrtc2 cache safety + меню lock:** без раннего wipe слота на room-failure (Android/PC), debounce failure, soft→hard failure на backend; переключение обхода отключено при VPN ON — 2026-08-14
- [x] **Улей: журнал инцидентов в админке:** отдельный поток только ошибок/падений (`/api/admin/hive/incidents`) с подсказками по DPI/портам/DNS/ресурсам — 2026-08-14
- [x] **Улей: security-инциденты:** фиксация подозрительных вмешательств (admin host guard, brute-force admin/MFA, burst register rate-limit) в том же `/api/admin/hive/incidents` — 2026-08-14
- [x] **Улей: авто-сброс stale online:** если `is_connected=true`, но heartbeat/`last_connected` просрочен — устройство автоматически уходит в offline (фон. maintenance loop) — 2026-08-14
- [x] **olcrtc2 burst warm:** при серии `Нет свободных комнат` временно +1 warm по провайдеру (окно 25с, hold 180с, авто-откат) — 2026-08-15
- [x] **Smart Apply Refresh (Android+PC):** после смены TM/WB — background refresh слота (TTL/dirty-aware, с тайм-бюджетом, без блокировки Apply) — 2026-08-15
- [x] **UX исключений + DNS + splash:** `Выделить все` в исключениях (Android/PC), без авто-выбора в БС; DNS упрощён до `Яндекс (как на сервере)` + `Свой DNS`; тёмный splash на Android — 2026-08-15
- [x] **DNS-регрессия 1.0.161 (YouTube на VK-обходе):** откат к семантике 1.0.160 — дефолт `Как на сервере` (`wg_dns`, в т.ч. `10.66.66.1`), в меню только сервер + `Свой DNS`, миграция сохранённых публичных пресетов; PC-модалка DNS в стиле «Смены обхода» — 2026-08-15
- [x] **Admin UI style unify + PC DNS dark modal:** единый строгий dark-стиль админки (чёрная база, синий/red/green акцент) + fix белого DNS-окна в тёмной теме PC — 2026-08-15
- [x] **VK-обход: убран лишний olcrtc-prefetch:** `prefetchOlcrtcSlotsOnVkTunnel()` снят с post-sync (как в 1.0.160) — `/olcrtc2-config` делал assign комнат на каждом VK-connect; debug APK пересобран — 2026-08-15
- [x] **Hive: видимый online для olcrtc2 по сотам:** backend считает свежие sticky по `cell_id` + админка показывает `wdtt/olcrtc/итого`, чтобы сессии не «терялись» в UI — 2026-08-15
- [x] **Android WB: анти-зависание через несколько минут:** восстановлен recovery при `peer_closed/media_timeout/stream_dead` (WB форсирует liveness-check + restart, TM поведение сохранено) — 2026-08-15
- [x] **olcrtc2: убрать фантомный online в sessions:** assign config больше не «touch» sticky; `pool_stats` считает только свежие sticky (окно heartbeat), чтобы без звонка не висели `sessions` — 2026-08-15
- [x] **Android WB: decrypt/auth desync recovery:** при повторе `decrypt failed / message authentication failed` запускается WB-recover с reassign комнаты (вместо тихой смерти канала) — 2026-08-15
- [x] **Android WB: убрать 1–2 мин подвис после peer closed:** для WB peer должен вернуться в `connected` в grace-окне, иначе сразу recover (не считаем «SOCKS жив» достаточным) — 2026-08-15
- [x] **Android WB: DNS path fix для olcrtc2:** вместо `activeNetwork DNS / 1.1.1.1` используем provider-aware DNS из меню обхода (WB→fallback first), чтобы убрать подвисы от внешнего резолва — 2026-08-15
- [x] **Android WB: fast recover по heartbeat socks-fail:** для WB после 2 подряд `HB socks CONNECT fail` сразу suspect/recover, чтобы не оставлять «зависший» канал — 2026-08-15
- [x] **Android WB: ultra-fast recover по heartbeat socks-fail:** для WB порог снижён до 1 fail (немедленный recover), чтобы убрать даже краткие зависания — 2026-08-15
- [x] **Выбор сервера 1/2/3 = Улей / Сота 1 / Сота 2:** маппинг по номеру соты (не индекс списка), persist `server1/2/3`, login не затирает слот; Android LTE как 1.0.160 (public API first) — 2026-08-15
- [x] **PC: смена сервера сразу после выкл + Android LTE без overlay-рестарта WG:** лок меню по UI, не по умирающему туннелю; LTE API через proxy — 2026-08-15
- [x] **Hive: онлайн на Сервере 2/3:** балансир больше не сбрасывает `cell_id` с Соты 1/2; счётчик по `preferred_server`; сводка считает все соты — 2026-08-16
- [ ] **Проверить VK-обход на debug APK 12:09:** пропали ли серые экраны / задержка 10–20 с; если нет — снять экран «Лог» и смотреть `AppExclusions` (`БС пуст → ЧС`)
- [ ] **Соты: кеширующий DNS** (unbound/dnsmasq) + `OLCRTC2_DNS=127.0.0.1:53` — весь резолв теперь делает `olcrtc2-srv`
- [ ] **Фаза D — endurance:** 40 мин WB+TM Wi‑Fi/LTE на PC+Android debug (ручной прогон; APK + PC `build-debug-182837`)

### Инфраструктура и репозиторий

- [x] **AI-агент доступности: детекция блокировок DPI/ТСПУ + решение в отчёте** — 2026-08-23: `ai/availability_{model,knowledge,classifier,probes,agent,cli}.py`, `app/services/availability_store.py`, admin API `/api/admin/hive/availability*`, клиентский репорт `POST /api/vpn/reachability-report`, cell-agent `POST /v1/net-probe`, раздел «Доступность и блокировки» в Улье, 28 unit-тестов (`scripts/test_availability_unit.py`), runbook `backend/AVAILABILITY.md`. Пробы только читают (не ломают VPN)
- [x] **Агент доступности на проде** — 2026-08-23: `deploy_stable.py`; таблицы созданы, 7 фоновых агентов, wdtt active, DNAT на IP Улья, 92 устройства онлайн. Живой прогон: Улей + Сота 1 + Сота 2 доступны из РФ (3 ноды), 30 с, 8 внешних проверок. Тихий режим: подтверждение 2 циклами, окно тишины 12 ч, ≤2 записи за цикл, ручной запуск в журнал не пишет; пропуск цикла при CPU ≥85 % / RAM ≥92 %
- [x] **Клиентский репорт доступности в PC / Android** — 2026-08-23: `pc/src/renderer/reachabilityReporter.ts`, `android/.../vpn/ReachabilityReporter.kt`, `ApiService.ReachabilityReportRequest`, `Repository.reportReachability` + тип сети и оператор. Хуки: ошибка VPN при подключении → `handshake`, смерть живого туннеля → `tunnel_dead` с возрастом. Очередь с debounce 5 мин, backoff и выгрузкой после поднятия туннеля / Wi‑Fi tick; не привязана к `isTunnelApiActive()`. Новое поле `age_sec`: сервер метит отказ временем самого сбоя, отложенная пачка не создаёт ложную блокировку; старше 48 ч — `stale`. 33 unit-теста
- [ ] Подключить клиентский репорт в iOS — по тому же контракту (`stage`, `transport`, `network_type`, `carrier`, `age_sec`)
- [x] **Улей: автоподключение соты по IP + SSH root (wdtt, DNAT tunnel, cell-agent)** — 2026-06-20
- [x] **Соты: локальный WG GC + snapshot слота (не копия всей БД)** — 2026-08-18: cell-agent GC как на Улье; `/v1/status` счётчики; manifest = `cell_id` ∪ `preferred_server`; Сота 1/2 апгрейд, extras сняты
- [x] **Слой 3 failover + онлайн Улья/дашборд** — 2026-08-18: клиент бьёт в cell-agent :9100 если Улей недоступен; в Улье онлайн соты по WG live; в дашборде устройство · Улей/Сота N
- [x] Улей: фоновый провижининг, удаление зависших сот, CPU/RAM (хост + cell-agent), upgrade-agent — 2026-06-20
- [x] **Вариант 2 обхода olcrtc** (debug): backend+админка «Варианты обхода», `deploy_olcrtc.py`, PC/Android UI+движок рядом с WDTT — 2026-07-24. Prod: Jitsi pool + `olcrtc@pc`/`@android`.
- [x] **olcrtc room pool MVP (PC≠Android) + Wi‑Fi OK** — 2026-07-24:
  - Разные комнаты: PC `meet.egovm.ru/SilentVpnOlcrtcHive`, Android `meet.playform.ru/SilentVpnOlcrtcHiveAndroid`
  - Разные `data-pc` / `data-android` (общий `data/` ломал одновременную работу)
  - API `GET /api/vpn/olcrtc-config?device_type=&fingerprint=`
  - PC: dial/warm/fake-ip/DNS HTTPS reject; Android: hev TUN + libolcrtc.so
  - **Проверено:** PC + Android **одновременно по Wi‑Fi** работают
  - **LTE:** Jitsi/`meet.egovm.ru` (и смена host) часто режется DPI оператора — отложено
- [x] **olcrtc WB/Telemost room pool + отдельный room-agent** — 2026-07-25: пул pc/android у всех 3 провайдеров; YAML failover в `olcrtc@pc`/`@android`; агент `ai/olcrtc_room_agent.py` (не VK); host Playwright `olcrtc_room_provision_host.py`. Android WB placeholder → заменить свежим ID.
- [x] **olcrtc LTE / мобильный интернет (сервер готов):** Android Telemost room `10347145470417` + unit `android-telemost` active, max=25; assign OK. Android WB — нет cookies аккаунта (агент не создаст). Физический LTE на телефоне: выбрать Телемост в debug. Wi‑Fi pool уже готов.
- [x] **olcrtc масштаб 1000+ (каркас):** `OlcrtcRoom`+sticky+cap+heartbeat, пул в админке (drain), agent `target_free_ratio`, yaml из БД, cell-agent `/v1/olcrtc/apply` + `deploy_olcrtc_cell.py`, клиенты 503/heartbeat — 2026-07-25. Нагрузочный прогон 1000 online — отдельно.
- [x] **olcrtc 1000+ прогрев пула на проде** — 2026-07-25: `seed_olcrtc_mass_pool.py` → capacity ≥1100 (`max_clients=25`), **47 unit’ов active**, agent `enabled` + `target_capacity=1100`, Jitsi auto без cookies; `pool_denied` только если нет ни одного провайдера.
- [x] **olcrtc 1000+ нагрузочный прогон** — 2026-07-25: `loadtest_olcrtc_1000.py` → **pass** (1000 assign, 500pc+500android, unique 22+22, denied 0, 25.5s). Spill: olcrtc бинарь+template на соты `87.58.213.193` / `78.17.74.27` (`deploy_olcrtc_to_hive_cells.py`).
- [x] Документировать YuMoney webhook flow в APIS.md (`POST /api/payments/yumoney/notify`) — 2026-07-25
- [x] **olcrtc pool redesign** — 2026-08-11: on-demand scale при deny, цикл ~2.5м, idle GC 5м, heal sticky clear, админка Обзор/Комнаты/Агент, Playwright finally, wdtt MemoryHigh/Max; задеплоено
- [x] **olcrtc session-mode («как VK»)** — 2026-08-11: create on demand / max_clients=1 / leave=teardown; агент prune+heal без autoscale; Telemost-only; host-only Playwright; wipe `olcrtc_session_reset.py`; smoke PC+Android PASS; PC/Android clear cache on leave
- [x] **olcrtc полностью снят** — 2026-08-11: прод stop units/host-provision; API always disabled; админка без секции 2; PC/Android force WDTT, меню обхода убрано из release
- [x] **olcrtc 2.0 ПРОДУКТ (session-mode + агент)** — 2026-08-11: server smoke PASS; Playwright на Соте 1; Android `libolcrtc2.so` + menu; PC `build-debug-977561`. Инструкция: `.cursor/OLCRTC2_AGENT.md`. Ручной YouTube-тест. **Не на Улей.**
- [x] **olcrtc WB session-mode** — 2026-08-11: create/delete через WB HTTP API (не Playwright; antibot 498 обход); `ai/olcrtc_wb_api.py`; smoke PC+Android PASS; провайдер включён рядом с Телемост — **отозвано** (см. «olcrtc полностью снят»)
- [x] **olcrtc agent: liveness + prune + create** — 2026-07-27: HTTP probe WB/Telemost, удаление мёртвых комнат, sync `auth.token`, create до target; цикл 15м; задеплоено на прод (9/9 alive)
- [x] **Android: fix регрессии ЧС/БС** — 2026-08-11: возвращён `bootstrap-companion` в `excludeKey` (туннель пересоздавался на каждый TURN-адрес и рвал воркеры), БС не тащит Silent в туннель, резолв правил сайтов ушёл в фон; DoH-эксперимент откатан в stash. Проверено на Wi-Fi и мобильном.
- [x] **DNS: «Как на сервере» + свой DNS в release (Android + PC)** — 2026-08-11: меню DNS открыто в release, дефолт не подменяет `wg_dns` (фильтр угроз жив), свой ввод до 3 адресов с валидацией; PC `normalizeDnsValue` больше не игнорирует серверный DNS. Тесты: `DnsPresetTest` + `pc/test/dns.test.js`
- [ ] PC: собрать debug/installer с новым меню DNS и проверить свой DNS на живом подключении

### Продукт / монетизация

- [x] **Оплата YuMoney (кастомный QuickPay) по плану `.cursor/PLAN_PAYMENTS_YUMONEY.md`** — 2026-07-14: backend (10 кошельков через `.env`, per-wallet секрет, `label` высокой энтропии, `SELECT…FOR UPDATE`, `operation_id` идемпотентность, допуск на комиссию, codepro/unaccepted/currency, promo `use_count` при завершении), `GET /payments/status/{label}`, `GET /payments/success-page`, theme-поля `payment_*` (backend + admin-ui + PC + Android). Юнит-тесты **37/37 OK**; **задеплоено на прод**, 2 реальных кошелька настроены и проверены живыми уведомлениями (signature/commission/sum=1-атака/идемпотентность — все ОК). Push во все три ветки (`main`/`pc`/`android`). **Осталось:** релизы PC/Android с новым UI оплаты (`assembleRelease`/`build-installer` + OTA публикация)
- [x] **Баг-фикс: YuMoney `sign` вместо устаревшего `sha1_hash`** — 2026-07-14: реальный тестовый платёж пользователя (15₽) зависал на «ждём подтверждения» — ЮMoney с 18.05.2026 перестали слать `sha1_hash`, шлют только `sign` (HMAC-SHA256 по отсортированным URL-encoded параметрам). Код проверял только старый `sha1_hash` → все реальные уведомления получали 400. Добавлена проверка `sign` (fallback на `sha1_hash`), +6 юнит-тестов (**43/43 OK**), задеплоено на прод и живьём подтверждено на обоих кошельках (`status: completed`). Push `main` + bump Android `1.0.156` + push `android`.
- [x] Тестирование оплаты пользователем завершено (15/20/25₽, все 3 плана, PC + Android) — цены на проде **возвращены** на 199/499/1499 (`.env` → recreate `api` → `deploy_stable.py`), проверено `/api/payments/plans`. Push не требовался (цены — только в `.env` на VPS, не в git)

- [x] Реферальные ссылки + раздел «Бонусы» (backend + PC + Android): промо/реф на регистрации, +30 дней обоим после первой оплаты invitee — 2026-07-09
- [x] Реф-политика growth: лимит 10 наград/30д на inviter + текст «условия могут измениться» — 2026-07-09
- [x] Админка «Бонусы» (бывш. Промокоды) + статистика рефералов/промо; cleanup тестовых ref.* — 2026-07-09
- [x] Тексты «Бонусы»: одно общее описание (intro), без дубля внизу — 2026-07-09
- [ ] После ~1000 пользователей: пересмотреть реф-условия (+15/+15 или бонус только inviter / только quarterly+)

### iOS-клиент

- [ ] Доработать iOS до паритета с Android/PC (bootstrap, tunnel API, ConfigSync, OTA) — на `origin/ios` только `e701e3f`
- [ ] Подключить server-driven UI (`ThemeData`) на iOS
- [ ] Рефералка / «Бонусы» на iOS (паритет с PC/Android)

### QA / ручное тестирование

- [x] Android: прогнать OTA + ConfigSync на мобильной сети vs Wi-Fi (instrumented на устройстве: Wi‑Fi/LTE/LTE+VPN, `OK (17 tests)`) — 2026-07-08
- [ ] PC: прогнать полный цикл bootstrap → login → connect → OTA через tunnel → disconnect
- [x] PC throughput baseline: ~75–78 Мбит @108, connect ≤5с (`26431a9` на `pc`) — 2026-07-09; дальше улучшать от этого профиля

### Следующие релизы

- [x] Android: bump version → `1.0.154` → push `origin/android` (Telegram parity PC) — 2026-07-11
- [x] Android: bump version → `1.0.155` → push `origin/android` (VK Calls Wi‑Fi DPI) — 2026-07-12
- [x] Android: bump version → `1.0.156` → push `origin/android` (YuMoney payment flow) — 2026-07-14
- [x] Android: bump version → `1.0.159` → push `origin/android` (theme bg + Ugoos/TOX после 158) — 2026-07-22
- [ ] Android: `assembleRelease` → `python scripts/deploy_release.py ...` (OTA 1.0.159)
- [x] PC: bump version → `1.0.154` → push `origin/pc` (Telegram latency + exclusions) — 2026-07-11
- [x] PC: bump version → `1.0.155` → push `origin/pc` (WG 1.1 + Wi‑Fi VK Calls) — 2026-07-12
- [x] PC: bump version → `1.0.156` → push `origin/pc` (installer WG repair) — 2026-07-13
- [x] PC: bump version → `1.0.159` → push `origin/pc` (theme/admin/Win10 wg-turn после 158) — 2026-07-22
- [ ] PC: `build-installer.bat` → `python scripts/deploy_release.py ...` (OTA 1.0.159)

---

## Выполнено (по коммитам)

### Memory Bank / документация

- [x] Обновить Memory Bank (MEMORY_BANK.md, APIS.md, TASKS.md) — 2026-06-20
- [x] Документировать деплой по веткам (`backend/scripts/`, `pc/scripts/`, `android/scripts/`) — 2026-06-18
- [x] SSH-секреты в `.env.deploy` через `_deploy_common.py` — 2026-06-18
- [x] Убрать старые deploy/diag-скрипты из корня и `android/scripts/inspect_*.py` — 2026-06-18

### Backend (`origin/main`)

- [x] Улей / Соты (Hive): модель HiveCell, балансировка VPN, admin «Улей», cell-agent, proc_stats, deploy_hive — 2026-06-20
- [x] `GET /api/vpn/sync-state` для ConfigSync — `d46bce3`, `de4e241`
- [x] Profile sync revision без heartbeat `last_connected` — `de4e241`
- [x] VK Calls silent_token auth для AI-агента (app 7793118) — `8ce55f1`, `cc5e1d2`, `fe61a68`
- [x] VK agent: payload auth, hash heal, flood reset — `fe61a68`
- [x] VK agent мониторит всех пользователей, heal пустых/сломанных слотов — `d71c2ee`
- [x] Ротация VK agent token без рестарта (`POST /api/admin/vk/agent/sync-env`) — `bfc7d88`
- [x] Multi-device sessions, disconnect latch, dedupe — `2562487`, `2fafa5a`, `908fc9d`, `bf693f9`
- [x] S2S keepalive `/api/vpn/internal/online` — `7cf4c8e`
- [x] Client hash failure reporting — `9e98ddf`
- [x] OTA updates API + admin page + deploy script — `bb80eb2`, `55ac8ac`
- [x] Build Agent: ночная OTA-сборка PC/Android (00:00 МСК, новый bootstrap-хеш, version без bump), `build-agent/`, кнопки в админке — 2026-06-19
- [x] Registration test mode toggle — `f687065`, `809d8e8`
- [x] Trial subscription 3 дня после верификации — `d2c5b07`
- [x] Per-user hashes, device rename API — `bfc7d88`
- [x] Password reset только через web form — `e31b843`
- [x] Two-step login theme + reset-password page — `c559b5c`, `8322114`
- [x] Theme: update bar colors/labels — `76b0df7`
- [x] Theme app_name Silent VPN — `552da54`
- [x] Email в BackgroundTasks (register/forgot) — `02bf8c5`
- [x] SMTP_SSL port 465 / STARTTLS 587 — `44d7284`
- [x] Verify-email HTML page — `1daec45`, `5d81d2c`
- [x] wdtt-server systemd + master password — `94709e5`
- [x] Manual hash management (без VK API auth) — `17e6e44`
- [x] Admin dashboard CPU freq — `e3fd34d`, `320406c`, `5fc0a76`
- [x] Admin: verify/delete user — `ebb278a`
- [x] Admin: grant subscription, 3-day/unlimited plans — `90cbda1`, `01be25e`
- [x] YuMoney payments init + notify endpoint — `payments.py` на main (`/init`, `/yumoney/notify`, `/promo/check`)

### Admin UI (`origin/main`)

- [x] Страница «Улей» — соты, SSH auto-connect, CPU/RAM, вывод/удаление, upgrade-agent — 2026-06-20
- [x] ClientPreview: все экраны меню — `c5c5d61`
- [x] ThemePage: настройки по экрану предпросмотра — `01291ba`
- [x] Updates page: кнопка скачивания билдов — `3e8c082`, `39a291b`
- [x] Updates page: «Собрать релиз в update» (PC/Android) + статус build-agent — 2026-06-19
- [x] VK Calls auth через browser callback — `7dfe326`
- [x] Mobile responsive (drawer nav, grids) — `383db65`
- [x] VK hashes grouped by user — `49abeca`, `1a2c796`
- [x] Logs UI + фильтр по уровню + поиск — `94709e5`

### PC (`origin/pc`, v1.0.142)

- [x] Релиз v1.0.142 запушен — `8847047`
- [x] ConfigSync + OTA через tunnel при VPN — `032c2cf`, `8847047`
- [x] In-app password reset удалён, web-only — `b5aa9d8`
- [x] Report broken VK hashes через tunnel — `b910eeb`
- [x] Bootstrap login flow как Android (tunnel API) — `49ff5d0`…`2603cea`
- [x] Полный туннель 0.0.0.0/0, bootstrap subnet — `bf2a7ea`
- [x] Android parity routing/DNS/AllowedIPs — `bcec5f7`, `ce91b15`
- [x] Two-step login, remember me — `3327e5d`
- [x] Update bar из server theme — `a910fcb`
- [x] In-app OTA bar (check, download, NSIS install) — `edc1173`, `89267e7`
- [x] Test subscription mode в UI — `5fdbad0`

### Android (`origin/android`, v1.0.130)

- [x] VPN recovery: Wi‑Fi↔LTE, звонок, обрыв/3G — pause + force restartTransport — 2026-06-18
- [x] Bootstrap VPN на мобильном: tunnel API для входа/регистрации/forgot (регрессия `8cbace5`) — 2026-06-18
- [x] Релиз v1.0.130 запушен — `8cbace5`
- [x] Wi-Fi ConfigSync, mobile sync off — `8cbace5`
- [x] OTA через tunnel при VPN — `2e83da5`, `7726aef`, `8cbace5`
- [x] Preserve config/hashes после OTA — `2f79f52`, `a73d0f3`
- [x] In-app password reset удалён, web-only — `29e10ac`, `4990a85`
- [x] Report broken VK hashes — `87ded2e`
- [x] Bootstrap VPN для mail/browser — `4990a85`
- [x] VPN notification fix API 12+/16 — `79052eb`, `386cea3`
- [x] Session on login + public connect/disconnect — `52a3098`
- [x] Hash failure reporting — `9576c8d`
- [x] Two-step login UI — `8112e68`

### iOS (`origin/ios`)

- [x] Начальный каркас клиента — `e701e3f` (Swift + SwiftUI + NetworkExtension)
- [ ] 2026-11-12: iOS TestFlight. Workflow и подпись подготовлены локально, базовые проверки прошли. Ожидаются доступ к GitHub и push workflow, настройка секретов подписи и App Store Connect, первая сборка macOS и одобрение внешнего тестирования для публичной ссылки. Подробности в `ios/TESTFLIGHT.md`.

- [ ] 2026-11-15: iOSоплата27наWi-Fi/LTEвсёещёнеработает; Androidработает. Новыйлог:3выходаWGhandshakeOK,затемприложениеостанавливает;маршрут3GETCONFtimeout30с. e22079eисправляетотличающийсяenforceRoutes,ждётготовностишлюза/HTTPS,логируетэтап+networkcode. UIвыборасерверовкаканалогAndroid(кружок+названиеplainrow),detector[]. НужныCI/TestFlight28,реальнаятестоваяоплатаивнешнийвидиPhone;физическаяпричинаотказа27поканеустановленаоднозначно.

- [ ] 2026-11-15: iOSзависаниепослепростоя. ИсправленияTURN403/437,renewal errors,keepalive cancellationвпубличной1.0.171 (27) APPROVED; Go/Pion/Swift/XcodePASS. Общегоwatchdog-рестартаVPNнет. Проверитьсон/простой10–20миннаiPhoneисменусети; точнаяпричинапервогоразрывастарымжурналомнеподтверждена,новыйжурналпокажеткодrenewalошибки.

- [ ] 2026-11-15: Wi-Fi / сохранённый вход iOS. Исправления в TestFlight1.0.171 (25),65fa027, CI43696231519/43696234391 SUCCESS. Apple APPROVED, обе группы IN_BETA_TESTING,25 в публичной группе, FVCNuq38 HTTP200. Swift loopback200/401/503/зависание/отмена PASS, timeout3,01–3,05с. Осталось измерить холодный вход на Wi-Fi/LTE на iPhone, включая истёкший токен.

- [ ] 2026-11-15: ускорение набора воркеров iOS — TestFlight (25) APPROVED и доступна по FVCNuq38. 7 групп по9 как arm64 Android, DTLS/обработчики/очередь увеличены в пределах iOS, bootstrap3. Все9 Go tests и Xcode PASS. Остались замеры времени до63 и скорости загрузки/отдачи на iPhone.

- [ ] 2026-11-15: iOS 1.0.171 (24), e0e93f9. CI 43692207601 / 43692210427 SUCCESS, Apple fd23333c-ffed-4c75-8c78-4710deaee991 APPROVED, обе группы IN_BETA_TESTING, FVCNuq38 HTTP 200. Пользователь подтвердил 63/63 и 66,46 МиБ трафика на iPhone11,8 iOS18.7.4, но набор занимает 2,5мин. Проверить свайп и обычное сворачивание.

- [ ] 2026-11-15: iOS повторный вход с неподтверждённой почтой: 1.0.171 (23), 35ee148, CI 43689794031 / 43689796711 SUCCESS, Apple APPROVED, две группы IN_BETA_TESTING, публичная ссылка FVCNuq38 HTTP 200. Проверить на iPhone сценарий регистрация → закрыть → открыть → войти → получить письмо через Apple Mail без перезапуска VPN.

- [ ] 2026-11-15: iOS гостевой запуск, задержка GETCONF и журнал Android. Доступны в публичной TestFlight (23). Go-тесты и отмена блокирующего DTLS GETCONF на loopback прошли. Измерить длительность подключения к Серверу 5 на iPhone.

- [ ] 2026-11-15: iOS Apple Mail. Временный VPN экрана подтверждения (120 с доступа, повтор при истечении, остановка при входе) в 1.0.171 (22), dea99c8. CI 43687438360 / 43687441279 SUCCESS, Apple APPROVED, внешнее и внутреннее IN_BETA_TESTING, https://testflight.apple.com/join/FVCNuq38 работает. Нужна проверка на iPhone с мобильной сетью.

- [ ] 2026-11-14: iOS (21) / backend 84b2a89. Проверить на iPhone письмо после регистрации/повтора, счётчики в журнале и свайп из недавних сразу и после длительного фона. Бэкенд запушен и выборочно развёрнут, проверки здоровья прошли. iOS CI 43619436198 / 43619439855 SUCCESS, Apple APPROVED, публичная и внутренняя группы IN_BETA_TESTING, https://testflight.apple.com/join/FVCNuq38 работает.

