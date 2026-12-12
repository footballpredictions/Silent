# Run with powershell.exe -NoProfile -File tests\setup.tests.ps1. No router or network.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/../keenetic-setup.ps1"
function Assert-Setup($condition, $label) {
    if (!$condition) { throw "FAIL: $label" }
    Write-Host "OK $label"
}
function Test-Blocked([scriptblock]$run, $pattern) {
    try { & $run } catch { Assert-Setup ($_.Exception.Message -match $pattern) "$pattern ($($_.Exception.Message))"; return }
    throw "Expected failure: $pattern"
}
$usbId = '11111111-2222-3333-4444-555555555555'
$flash = '{"FlashStorage":{"bus":"mtd","partition":{"Partition0":{"uuid":"storage","fstype":"ubifs","state":"MOUNTED","free":"99000000"}}}}' | ConvertFrom-Json
$usb = '{"Media0":{"bus":"usb","partition":{"Partition1":{"uuid":"11111111-2222-3333-4444-555555555555","fstype":"ext4","state":"MOUNTED","free":"800000000"}}}}' | ConvertFrom-Json
function Reset-Fixture {
    $script:version = @{hw_id='KN-1012'; arch='aarch64'; ndw=@{components='base,ssh,storage,ext,openvpn,opkg-kmod-netfilter'}}
    $script:config = @('system',' hostname router','!')
    $script:media = $flash
    $script:actions = @()
    $script:consent = $true
    $script:catalog = @('storage','opkg','openvpn','opkg-kmod-netfilter','ext')
    $script:verifyWrite = $true
}
function Invoke-KnApi($path,$value=$null) {
    switch ($path) {
        'show/version' { return $version }
        'show/media' { return $media }
        'show/running-config' { return @{message=$config} }
        'components/list' { return @{component=$catalog} }
        'parse' {
            $script:actions += $value
            if ($value -eq 'components commit') { $version.ndw.components += ',opkg' }
            if ($verifyWrite -and $value -match '^opkg disk (\S+)') { $script:config += "opkg disk $($Matches[1])" }
            return @{status=@(@{status='message';message='OK'})}
        }
        default { throw "Unexpected request $path" }
    }
}
function Confirm-KnChange($text) { if (!$consent) { throw 'Отменено' } }
function Wait-KnReboot { $script:actions += 'reconnect' }
function Start-KnSsh($port,$fresh) { $script:actions += "ssh $port $fresh" }
function Get-KnRequiredBytes($cpu) { return 56MB }
Reset-Fixture
Invoke-KnSetup
Assert-Setup (($actions -join '|') -eq 'components install opkg|components commit|reconnect|opkg disk storage:/ https://bin.entware.net/aarch64-k3.10/installer/aarch64-installer.tar.gz|system configuration save|ssh 222 True') 'new KN-1012, reconnect and install'
$script:actions = @()
Invoke-KnSetup
Assert-Setup (($actions -join '|') -eq 'ssh 222 False') 'repeat preserves existing OPKG'
Reset-Fixture
$version.ndw.components = 'base,storage,opkg,ext,openvpn,opkg-kmod-netfilter'
$version.hw_id = 'KN-1810'
$version.arch = 'mips'
$media = $usb
Invoke-KnSetup
Assert-Setup ($actions[0] -eq "opkg disk $($usbId):/ https://bin.entware.net/mipselsf-k3.4/installer/mipsel-installer.tar.gz" -and $actions[-1] -eq 'ssh 22 True') 'USB, MIPS LE'
$version.hw_id = 'KN-3610'
Assert-Setup ((Get-KnCpu $version) -eq 'mips') 'MIPS BE'
$version.hw_id = 'KN-9999'
Test-Blocked { Get-KnCpu $version } 'CPU'
Reset-Fixture
$consent = $false
Test-Blocked { Invoke-KnSetup } 'Отменено'
Assert-Setup (!$actions.Count) 'no edits without consent'
Reset-Fixture
$catalog = @('base')
Test-Blocked { Invoke-KnSetup } 'opkg'
Assert-Setup (!$actions.Count) 'no OPKG support'
Reset-Fixture
$version.ndw.components += ',opkg'
$media = @{}
Test-Blocked { Invoke-KnSetup } 'ext4'
$media = $usb
$usb.Media0.partition.Partition1.free = 10MB
Test-Blocked { Invoke-KnSetup } 'свободно.*10.*нужно.*56'
$usb.Media0.partition.Partition1.free = 100MB
$usb.Media0.partition.Partition1.uuid = 'invalid; reboot'
Test-Blocked { Invoke-KnSetup } 'ext4'
Assert-Setup (!$actions.Count) 'no unsafe disk commands'
Reset-Fixture
$version.ndw.components += ',opkg'
$verifyWrite = $false
Test-Blocked { Invoke-KnSetup } 'подтвердил'
Assert-Setup ($actions.Count -eq 1) 'failed assignment is not saved'

$testSecret = ConvertTo-SecureString 'example' -AsPlainText -Force
Assert-Setup ((Get-KnResponse 'admin' 'Keenetic' 'test-challenge' $testSecret) -eq '38b9c5f810893d9f63a19657035991466475c06d5ed1c996601d757ac17b6bd6') 'NDW2'
Assert-Setup ((Get-KnAddress '172.16.1.1') -eq '172.16.1.1') 'LAN IP'
foreach ($address in @('127.0.0.1','172.32.0.1','8.8.8.8','192.168.1.1@host','10.0.0.999')) {
    Test-Blocked { Get-KnAddress $address } 'IPv4'
}
Test-Blocked { ConvertFrom-KnReply '{"status":[{"status":"error","message":"bad command"}]}' } 'отклонил'
Test-Blocked { ConvertFrom-KnReply '<html>not JSON</html>' } 'JSON'

Reset-Fixture
$flash.FlashStorage.partition.Partition0.free = 19MB
Test-Blocked { Invoke-KnSetup } 'свободно.*19.*нужно.*56'
Assert-Setup (!$actions.Count) 'known low disk blocks firmware change'
$flash.FlashStorage.partition.Partition0.free = 95MB
Reset-Fixture
$version.ndw.components = 'base,ssh'
$catalog = @('opkg','storage','openvpn','opkg-kmod-netfilter')
Test-Blocked { Invoke-KnSetup } 'не установил'
Assert-Setup (($actions -join '|') -eq 'components install opkg|components install storage|components install opkg-kmod-netfilter|components install openvpn|components commit|reconnect') 'verify missing components after restart'
Reset-Fixture
$config = @('system',' hostname router','opkg',' disk storage:/',' initrc /opt/etc/init.d/rc.unslung')
$version.ndw.components = 'base,ssh,opkg'
$version.hw_id = 'KN-9999'
$version.arch = 'mips'
Invoke-KnSetup
Assert-Setup (($actions -join '|') -eq 'ssh 222 False') 'existing Entware on other model'
