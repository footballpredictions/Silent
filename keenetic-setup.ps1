# Silent VPN | KeeneticOS, Windows PowerShell 5.1 / PowerShell 7
# RCI uses a local cookie session. Do not log the configuration or authentication data.
function Get-KnCpu($version) {
    switch -Regex ($version.arch) {
        '^(aarch64|arm64)$' { return 'aarch64' }
        '^(mipsel|mipsle)$' { return 'mipsel' }
        '^mips(eb|be)$' { return 'mips' }
        '^mips$' {
            # The generic "mips" field does not tell us the byte order.
            switch -Regex ($version.hw_id) {
                '^KN-(2010|2110|2112|2410|2510|3610)$' { return 'mips' }
                '^KN-(101[01]|1410|171[013]|1810|191[023]|231[01]|2610|3810)$' { return 'mipsel' }
            }
        }
    }
    if ($version.hw_id -match '^KN-(1012|181[12]|3811)$' -and $version.arch -match '^arm') { return 'aarch64' }
    throw "Не удалось точно определить CPU $($version.hw_id) ($($version.arch)). Установка остановлена."
}

function Get-KnRequiredBytes($cpu) {
    $manifest = Invoke-RestMethod -Uri 'https://silentvpn3.github.io/releases.json' -TimeoutSec 20 -MaximumRedirection 0
    $pkg = $manifest.keenetic.arches.$cpu
    $size = [long]$pkg.size
    $unpacked = [long]$pkg.unpacked_size
    if ($size -le 0 -or $size -gt 64MB -or $unpacked -le 0 -or $unpacked -gt 256MB) {
        throw "Не удалось проверить размер сборки для $cpu."
    }
    # Same lower bound as remote-install.sh. Rechecked on /opt after Entware starts.
    return $size + 2 * $unpacked + 8MB
}

function Get-KnVolumes($map) {
    if ($map -is [array]) { return $map }
    if ($map -is [System.Collections.IDictionary]) { return $map.Values }
    if ($null -ne $map) { foreach ($item in $map.PSObject.Properties) { $item.Value } }
}

function Select-KnDisk($media, $required) {
    $options = @(foreach ($device in (Get-KnVolumes $media)) {
        foreach ($part in (Get-KnVolumes $device.partition)) {
            if ($part.state -ne 'MOUNTED' -or "$($part.free)" -notmatch '^\d+$') { continue }
            if ($part.'used-by' -contains 'opkg') { throw 'Диск OPKG уже используется. Проверьте конфигурацию роутера.' }
            if ($device.bus -eq 'mtd' -and $part.fstype -eq 'ubifs') {
                @{disk='storage:/'; free=[long]$part.free}
            } elseif ($device.bus -eq 'usb' -and $part.fstype -eq 'ext4' -and
                $part.uuid -match '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') {
                @{disk="$($part.uuid):/"; free=[long]$part.free}
            }
        }
    })
    if (!$options.Count) { throw 'Нет доступной внутренней памяти. Подключите USB-накопитель с разделом ext4 и повторите запуск. Форматирование не выполняется.' }
    $fit = @($options | Where-Object { $_.free -ge $required })
    if (!$fit.Count) {
        $best = @($options | Sort-Object { $_.free } -Descending)[0]
        throw "Недостаточно места. Свободно $([math]::Floor($best.free / 1MB)) МБ, нужно минимум $([math]::Ceiling($required / 1MB)) МБ для Silent VPN плюс место для Entware."
    }
    if ($fit.disk -contains 'storage:/') { return 'storage:/' }
    if ($fit.Count -gt 1) { throw 'Подключено несколько подходящих разделов ext4. Оставьте один для установки.' }
    return $fit[0].disk
}

function Get-KnConfig {
    $reply = Invoke-KnApi 'show/running-config'
    $lines = if ($null -ne $reply.message) { $reply.message } else { $reply }
    if (@($lines)[0] -isnot [string] -or ($lines -join ' ') -notmatch '\b(system|interface|hostname)\b') {
        throw 'Не удалось прочитать конфигурацию Keenetic. Диск OPKG не менялся.'
    }
    return ($lines -join [Environment]::NewLine)
}

function Get-KnOpkgDisk($config) {
    if ($config -match '(?im)^[ \t]*opkg\s+disk\s+"?([^"\s]+)') { return $Matches[1] }
    if ($config -match '(?im)^[ \t]*opkg\s+initrc\b') { throw 'Уже задан сценарий запуска OPKG. Автозамена отключена.' }
}

function Confirm-KnChange($text) {
    Write-Host $text -ForegroundColor Yellow
    if ((Read-Host 'Продолжить? [да/нет]') -notmatch '^(д|да|y|yes)$') { throw 'Отменено пользователем.' }
}

function Invoke-KnCommand($command) {
    $result = Invoke-KnApi 'parse' $command
    if (!$result.status) { throw "KeeneticOS не подтвердила команду $command." }
}

function Invoke-KnSetup {
    $version = Invoke-KnApi 'show/version'
    $model = $version.hw_id
    if ($model -notmatch '^KN-\d{4}$' -or !$version.ndw.components) { throw 'Не удалось определить модель Keenetic и список компонентов.' }
    Write-Host "Keenetic $model $($version.release)"
    $installed = $version.ndw.components -split '\s*,\s*'
    $disk = Get-KnOpkgDisk (Get-KnConfig)
    if (!$disk) {
        $cpu = Get-KnCpu $version
        $source = @{
            aarch64='aarch64-k3.10/installer/aarch64-installer.tar.gz'
            mips='mipssf-k3.4/installer/mips-installer.tar.gz'
            mipsel='mipselsf-k3.4/installer/mipsel-installer.tar.gz'
        }[$cpu]
        $required = Get-KnRequiredBytes $cpu
        $current = $null
        $wanted = @('opkg','storage','opkg-kmod-netfilter')
        if ($installed -notcontains 'openvpn' -and $installed -notcontains 'ipsec') { $wanted += 'openvpn' }
        # If drives are already visible, fail before scheduling a firmware change.
        if ($installed -contains 'storage') {
            $current = Invoke-KnApi 'show/media'
            if ($installed -contains 'ext') {
                $null = Select-KnDisk $current $required
            } else {
                $usable = @((Get-KnVolumes $current.FlashStorage.partition) | Where-Object {
                    $_.state -eq 'MOUNTED' -and $_.fstype -eq 'ubifs' -and [long]$_.free -ge $required
                })
                if (!$usable.Count) { $wanted += 'ext' }
            }
        } else { $wanted += 'ext' }
        $missing = @($wanted | Where-Object { $installed -notcontains $_ })
        if ($missing.Count) {
            $catalog = Invoke-KnApi 'components/list' @{}
            for ($i=0; $catalog.continued -and $i -lt 30; $i++) {
                Start-Sleep 2
                $catalog = Invoke-KnApi 'components/list'
            }
            if ($catalog.continued) { throw 'Keenetic не получил каталог компонентов. Проверьте интернет.' }
            $items = ConvertTo-Json -InputObject $catalog -Depth 20 -Compress
            if ($items -notmatch '"ext"') { $missing = @($missing | Where-Object { $_ -ne 'ext' }) }
            foreach ($name in $missing) {
                if ($items -notmatch ('"' + [regex]::Escape($name) + '"')) {
                    throw "Нет компонента $name в каталоге $model. Проверьте поддержку в этой версии KeeneticOS."
                }
            }
            if ($missing.Count) {
                Confirm-KnChange "Установить на $model компоненты $($missing -join ', ')? Возможны обновление KeeneticOS, перезагрузка и перерыв связи. Не выключайте питание."
                foreach ($name in $missing) { Invoke-KnCommand "components install $name" }
                Invoke-KnCommand 'components commit'
                Wait-KnReboot
                $version = Invoke-KnApi 'show/version'
                $installed = $version.ndw.components -split '\s*,\s*'
                if ($version.hw_id -ne $model -or (Get-KnCpu $version) -ne $cpu) { throw 'После перезагрузки изменились данные устройства.' }
                foreach ($name in $missing) {
                    if ($installed -notcontains $name) { throw "Keenetic не установил $name. Проверьте журнал обновления KeeneticOS." }
                }
                $disk = Get-KnOpkgDisk (Get-KnConfig)
            }
        }
    }
    $fresh = !$disk
    if ($fresh) {
        if (!$current -or $missing.Count) { $current = Invoke-KnApi 'show/media' }
        $target = Select-KnDisk $current $required
        Confirm-KnChange "Установить Entware и Silent VPN на $model, раздел $target? Используйте только свой накопитель без старой установки Entware. Диск не форматируется."
        Invoke-KnCommand "opkg disk $target https://bin.entware.net/$source"
        $actual = Get-KnOpkgDisk (Get-KnConfig)
        if (!$actual -or $actual.TrimEnd('/') -ne $target.TrimEnd('/')) { throw 'Keenetic не подтвердил выбор диска OPKG.' }
        Invoke-KnCommand 'system configuration save'
    } else {
        if ($installed -notcontains 'opkg') { throw 'Диск OPKG уже задан, но компонент отключён. Установка остановлена для сохранения данных.' }
        Write-Host 'Диск OPKG уже настроен. Сохраняем текущую установку.'
    }
    $port = if ($installed -contains 'ssh') { 222 } else { 22 }
    Start-KnSsh $port $fresh
}

function Get-KnAddress([string]$address) {
    $ip = $null
    if ($address -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' -or
        ![ipaddress]::TryParse($address,[ref]$ip) -or $ip.ToString() -ne $address) {
        throw 'Укажите локальный IPv4 роутера, например 192.168.1.1.'
    }
    return $address
}

function Get-KnResponse($login,$realm,$challenge,[securestring]$secret) {
    $md5 = [Security.Cryptography.MD5]::Create()
    $sha = [Security.Cryptography.SHA256]::Create()
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(('{0}:{1}:{2}' -f $login,$realm,[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)))
        $key = [BitConverter]::ToString($md5.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()
        return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($challenge+$key))).Replace('-','').ToLowerInvariant()
    } finally {
        if ($bytes) { [array]::Clear($bytes,0,$bytes.Length) }
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        $md5.Dispose()
        $sha.Dispose()
    }
}

function Send-KnRequest($path,$value=$null) {
    if ($null -eq $value) { return $client.GetAsync($path).GetAwaiter().GetResult() }
    $body = ConvertTo-Json -InputObject $value -Compress -Depth 10
    $content = [Net.Http.StringContent]::new($body,[Text.Encoding]::UTF8,'application/json')
    try { return $client.PostAsync($path,$content).GetAwaiter().GetResult() }
    finally { $content.Dispose() }
}

function Connect-KnAdmin {
    $response = Send-KnRequest 'auth'
    try {
        if ([int]$response.StatusCode -ne 401 -or !$response.Headers.Contains('X-NDM-Realm') -or
            !$response.Headers.Contains('X-NDM-Challenge')) {
            throw 'Нет стандартного запроса входа KeeneticOS (NDW2). Проверьте адрес, порт 80 и способ входа.'
        }
        $realm = @($response.Headers.GetValues('X-NDM-Realm'))[0]
        $nonce = @($response.Headers.GetValues('X-NDM-Challenge'))[0]
        if (!$realm -or !$nonce) { throw 'Не удалось получить параметры входа KeeneticOS.' }
    } finally { $response.Dispose() }
    if (!$auth.secret) {
        $auth.login = Read-Host 'Логин веб-панели [admin]'
        if (!$auth.login) { $auth.login = 'admin' }
        $auth.secret = Read-Host 'Пароль веб-панели Keenetic' -AsSecureString
    }
    $key = Get-KnResponse $auth.login $realm $nonce $auth.secret
    $response = Send-KnRequest 'auth' @{login=$auth.login;password=$key}
    try {
        if (!$response.IsSuccessStatusCode) { throw 'Вход в Keenetic не выполнен. Проверьте пароль, права администратора и поддержку NDW2.' }
    } finally { $response.Dispose() }
}

function ConvertFrom-KnReply($json) {
    try { $reply = ConvertFrom-Json -InputObject $json -ErrorAction Stop }
    catch { throw 'Вместо JSON получен неожиданный ответ Keenetic.' }
    foreach ($entry in $reply.status) {
        if ($entry.status -match '^(error|fatal|critical|failed)$' -or $entry -eq 'error') {
            throw 'Keenetic отклонил запрос. Проверьте журнал роутера.'
        }
    }
    return $reply
}

function Invoke-KnApi($path,$value=$null) {
    $response = Send-KnRequest "rci/$path" $value
    try {
        if (!$response.IsSuccessStatusCode) { throw "Keenetic /rci/$path — HTTP $([int]$response.StatusCode). Проверьте доступ администратора." }
        return ConvertFrom-KnReply ($response.Content.ReadAsStringAsync().GetAwaiter().GetResult())
    } finally { $response.Dispose() }
}

function Test-KnPort($port) {
    $tcp = [Net.Sockets.TcpClient]::new()
    try { return $tcp.ConnectAsync($router,$port).Wait(1500) -and $tcp.Connected }
    catch { return $false }
    finally { $tcp.Dispose() }
}

function Wait-KnReboot {
    Write-Host 'Ждём перезагрузки Keenetic. Не выключайте роутер.'
    $until = (Get-Date).AddMinutes(12)
    $offline = $false
    while ((Get-Date) -lt $until) {
        Start-Sleep 3
        if (!(Test-KnPort 80)) { $offline = $true; continue }
        if (!$offline) { continue }
        Start-Sleep 8
        if (!(Test-KnPort 80)) { continue }
        Connect-KnAdmin
        return
    }
    throw 'Не удалось подтвердить перезагрузку. Проверьте состояние обновления в Keenetic и повторите запуск после его завершения.'
}

function Start-KnSsh($port,$fresh) {
    Write-Host "Ждём SSH Entware на порту $port..."
    $until = (Get-Date).AddMinutes(6)
    while (!(Test-KnPort $port)) {
        if ((Get-Date) -ge $until) { throw "SSH Entware на порту $port не запустился. Проверьте журнал OPKG и состояние диска. Повторно диск не назначается." }
        Start-Sleep 4
    }
    $cmd = 'test -x /opt/bin/opkg && test -d /opt/etc/ndm && '
    if ($fresh) {
        Write-Host 'При первом входе проверьте ключ SSH. Начальный пароль Entware — keenetic. Затем дважды введите новый пароль root.' -ForegroundColor Yellow
        $cmd += 'passwd && '
    } else {
        Write-Host 'Используйте пароль root от Entware.'
    }
    $cmd += 'wget -O /tmp/sv.sh https://silentvpn3.github.io/router-install.sh && sh /tmp/sv.sh'
    & ssh.exe -t -o ConnectTimeout=10 -o ForwardAgent=no -o ClearAllForwardings=yes -p $port "root@$router" $cmd
    if ($LASTEXITCODE -ne 0) { throw "Установка через SSH остановлена (код $LASTEXITCODE). Проверьте сообщение выше." }
    Write-Host "Установка завершена. Панель Silent VPN http://$router.silent.vpn" -ForegroundColor Green
}

function Start-KnInstaller {
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Net.Http
    if (!(Get-Command ssh.exe -CommandType Application -ErrorAction SilentlyContinue)) { throw 'В Windows отсутствует клиент OpenSSH.' }
    Write-Host 'Подключитесь к своей доверенной локальной сети Keenetic. Для управления используется локальная веб-панель HTTP.'
    $address = Read-Host 'IP роутера [192.168.1.1]'
    if (!$address) { $address = '192.168.1.1' }
    $router = Get-KnAddress $address
    $auth = @{}
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $true
    $client = [Net.Http.HttpClient]::new($handler)
    $client.BaseAddress = [uri]"http://$router/"
    $client.Timeout = [TimeSpan]::FromSeconds(25)
    try {
        Connect-KnAdmin
        Invoke-KnSetup
    } finally {
        if ($auth.secret) { $auth.secret.Dispose() }
        $client.Dispose()
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    try { Start-KnInstaller }
    catch { Write-Host "Установка остановлена. $($_.Exception.Message)" -ForegroundColor Red; throw }
}
