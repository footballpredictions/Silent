# Read-only HTTPS measurements from Android. For an existing VPN, turn off site
# bypass before selecting -UseActiveVpn. Each probe binds to the VPN address.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateSet('LTE', 'VPN', 'Compare')] [string] $Mode,
    [string] $HostsFile,
    [Parameter(Mandatory)] [string] $Output,
    [string] $LteResults,
    [string] $VpnResults,
    [string] $Adb = "$env:LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe",
    [string] $VpnApkSha256,
    [switch] $UseActiveVpn,
    [ValidateRange(1, 8)] [int] $Workers = 6
)

$ErrorActionPreference = 'Stop'
if ($Mode -eq 'Compare') {
    if (!$LteResults -or !$VpnResults) { throw 'Supply both -LteResults and -VpnResults' }
    $lte = @{}
    $vpn = @{}
    Get-Content -LiteralPath $LteResults | ForEach-Object { if ($_){ $row = $_ | ConvertFrom-Json; $lte[$row.host] = $row } }
    Get-Content -LiteralPath $VpnResults | ForEach-Object { if ($_){ $row = $_ | ConvertFrom-Json; $vpn[$row.host] = $row } }
    if (!$lte.Count -or $lte.Count -ne $vpn.Count) { throw 'The two completed passes must cover the same hosts' }
    $rows = foreach ($hostname in ($lte.Keys | Sort-Object)) {
        $direct = $lte[$hostname]
        $tunnel = $vpn[$hostname]
        if (!$tunnel -or $direct.mode -ne 'LTE' -or $tunnel.mode -ne 'VPN') { throw "Missing or mislabelled sample for $hostname" }
        $directOk = $direct.pathVerified -and $direct.curlExit -eq 0 -and $direct.http -ge 200 -and $direct.http -lt 400
        $tunnelOk = $tunnel.pathVerified -and $tunnel.curlExit -eq 0 -and $tunnel.http -ge 200 -and $tunnel.http -lt 400
        $route = if ($directOk) { 'LTE' } elseif ($tunnelOk) { 'VPN' }
        elseif ($direct.tcpMs -gt 0 -or $tunnel.tcpMs -gt 0 -or $direct.http -gt 0 -or $tunnel.http -gt 0) { 'Check' }
        else { 'Unavailable' }
        [pscustomobject]@{ host = $hostname; route = $route; both = $directOk -and $tunnelOk; lte = $direct; vpn = $tunnel }
    }
    $outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
    $json = ConvertTo-Json -InputObject @($rows) -Depth 4 -Compress
    [IO.File]::WriteAllText($outputPath, $json, [Text.UTF8Encoding]::new($false))
    $rows | Group-Object route | Select-Object Name, Count
    return
}

if (!$HostsFile) { throw 'Supply -HostsFile for a network measurement' }
if (!(Test-Path -LiteralPath $Adb -PathType Leaf)) { throw 'adb.exe not found' }
if ((& $Adb get-state).Trim() -ne 'device') { throw 'Connect and authorize one Android device' }

$vpnRoute = $Mode -eq 'VPN'
if ($UseActiveVpn -and !$vpnRoute) { throw '-UseActiveVpn requires VPN mode' }
if ($vpnRoute -and !$UseActiveVpn) {
    if ($VpnApkSha256 -notmatch '^[0-9a-f]{64}$') { throw 'Supply the SHA-256 of the full-tunnel diagnostic APK' }
    $base = (& $Adb shell pm path com.silent.vpn.debug | Select-Object -First 1).Trim() -replace '^package:', ''
    $installed = ((& $Adb shell sha256sum $base) -split '\s+')[0]
    if ($installed -ne $VpnApkSha256) { throw 'The full-tunnel diagnostic APK is not installed' }
}

function Get-CellularNetwork {
    $state = @(& $Adb shell dumpsys connectivity)
    $default = ($state | Select-String 'Active default network: (\d+)' | Select-Object -First 1).Matches.Groups[1].Value
    $record = $state | Where-Object { $_ -match "NetworkAgentInfo.*network\{$default\}" -and $_ -match 'Transports: CELLULAR' } | Select-Object -First 1
    if ($record -notmatch 'InterfaceName:\s*(rmnet_[a-z0-9]+)') { throw 'LTE must be the default physical network' }
    "$default/$($Matches[1])"
}

function Get-WireGuardAddress {
    $addresses = @(& $Adb shell 'ip -o -4 address show' | ForEach-Object {
        if ($_ -match '^\s*\d+:\s+tun\d+\s+inet\s+(10\.66\.\d+\.\d+)/') { $Matches[1] }
    })
    if ($addresses.Count -ne 1) { throw 'Expected exactly one active WireGuard address on the phone' }
    $addresses[0]
}

$network = Get-CellularNetwork
$mobileInterface = $network.Split('/')[1]
$vpnAddress = if ($vpnRoute) { Get-WireGuardAddress } else { '' }
$interface = if ($vpnRoute) { $vpnAddress } else { $mobileInterface }
$targets = @(Get-Content -LiteralPath $HostsFile -Encoding UTF8 | ForEach-Object {
    $hostname = $_.Trim().TrimEnd('.').ToLowerInvariant()
    if (!$hostname -or $hostname.StartsWith('#')) { return }
    if ($hostname.Length -gt 253 -or $hostname -notmatch '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$') {
        throw "Invalid DNS hostname in $HostsFile"
    }
    $hostname
} | Sort-Object -Unique)
if (!$targets.Count) { throw 'Host list is empty' }

$name = 'silent-payment-hosts-' + [Guid]::NewGuid().ToString('N')
$local = Join-Path ([IO.Path]::GetTempPath()) "$name.sh"
$remote = "/data/local/tmp/$name.sh"
$deviceScript = @'
set -eu
id="$1"
mode="$2"
iface="$3"
workers="$4"
workspace="${5:-cache}"
mkdir -p "$workspace"
hosts="$workspace/$id.hosts"
export TMPDIR="$(cd "$workspace" && pwd)"
trap 'rm -f "$hosts"' EXIT
cat > "$hosts" <<'SILENT_BANK_HOSTS'
__HOSTS__
SILENT_BANK_HOSTS
probe() {
    code=0
    result=$(/system/bin/curl --interface "$iface" -4 -I -s --connect-timeout 3 --max-time 5 -o /dev/null -w '%{http_code}|%{time_namelookup}|%{time_connect}|%{time_appconnect}|%{time_total}|%{local_ip}' "https://$host/") || code=$?
    printf 'SAMPLE|%s|%s|%s|%s\n' "$mode" "$host" "$code" "$result"
}
if [ "$mode" = VPN ]; then
    host=pay.rollypay.io
    control=$(probe)
    case "$control" in
        *"|$iface") ;;
        *) printf 'CONTROL_FAILED|%s\n' "$control"; exit 4 ;;
    esac
fi
for lane in $(seq 0 "$((workers - 1))"); do
    (
        index=0
        while IFS= read -r host; do
            if [ "$((index % workers))" -eq "$lane" ]; then probe; fi
            index=$((index + 1))
        done < "$hosts"
    ) &
done
wait
if [ "$mode" = VPN ]; then
    host=pay.rollypay.io
    control=$(probe)
    case "$control" in
        *"|$iface") ;;
        *) printf 'CONTROL_FAILED|%s\n' "$control"; exit 4 ;;
    esac
fi
'@
$utf8 = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText($local, $deviceScript.Replace('__HOSTS__', ($targets -join "`n")).Replace("`r`n", "`n") + "`n", $utf8)
$stream = $null
try {
    & $Adb push $local $remote | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not copy diagnostic script to the phone' }
    $outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
    $stream = [IO.StreamWriter]::new($outputPath, $false, $utf8)
    $stream.AutoFlush = $true
    $count = 0
    $deviceCommand = if ($UseActiveVpn) { "/system/bin/sh $remote $name $Mode $interface $Workers /data/local/tmp" }
    else { "cat $remote | run-as com.silent.vpn.debug /system/bin/sh -s -- $name $Mode $interface $Workers" }
    & $Adb shell $deviceCommand | ForEach-Object {
        if ($_ -like 'CONTROL_FAILED|*') { throw 'VPN route control did not connect from a WireGuard address' }
        if ($_ -notlike 'SAMPLE|*') { return }
        $parts = $_.Split('|')
        if ($parts.Length -ne 10) { throw 'Malformed measurement from the phone' }
        $localIp = $parts[9]
        $pathVerified = if ($vpnRoute) { $localIp -eq $vpnAddress } else { !!$localIp -and !$localIp.StartsWith('10.66.') }
        if ($vpnRoute -and $localIp -and !$pathVerified) { throw 'An HTTPS connection used a different source address' }
        $row = [ordered]@{
            mode = $parts[1]; host = $parts[2]; curlExit = [int]$parts[3]; http = [int]$parts[4]
            dnsMs = [math]::Round([double]::Parse($parts[5], [Globalization.CultureInfo]::InvariantCulture) * 1000)
            tcpMs = [math]::Round([double]::Parse($parts[6], [Globalization.CultureInfo]::InvariantCulture) * 1000)
            tlsMs = [math]::Round([double]::Parse($parts[7], [Globalization.CultureInfo]::InvariantCulture) * 1000)
            totalMs = [math]::Round([double]::Parse($parts[8], [Globalization.CultureInfo]::InvariantCulture) * 1000)
            pathVerified = $pathVerified
        }
        $stream.WriteLine(($row | ConvertTo-Json -Compress))
        $count++
        if ($count % 60 -eq 0 -or $count -eq $targets.Count) {
            if ($vpnRoute -and (Get-WireGuardAddress) -ne $vpnAddress) { throw 'WireGuard address changed during measurement' }
            Write-Host "$Mode`: $count / $($targets.Count)"
        }
    }
    if ($LASTEXITCODE -ne 0 -or $count -ne $targets.Count) { throw "Incomplete $Mode pass ($count / $($targets.Count))" }
    if ((Get-CellularNetwork) -ne $network) { throw 'Physical cellular network changed during the measurement' }
} finally {
    if ($stream) { $stream.Dispose() }
    & $Adb shell rm -f $remote | Out-Null
    Remove-Item -LiteralPath $local -ErrorAction SilentlyContinue
}
