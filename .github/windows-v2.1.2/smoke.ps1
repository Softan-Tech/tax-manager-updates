$ErrorActionPreference = 'Stop'
$env:INSTALL_ROOT = Join-Path $env:ProgramFiles 'TaxManager'
$env:TAX_MANAGER_HOME = Join-Path $env:ProgramData 'TaxManager'
$env:NODE_EXE = (Get-Command node.exe).Source
$env:YARN_EXE = (Get-Command yarn.cmd).Source
$env:ADD_FIREWALL_RULES = '0'
$mode = $env:SMOKE_SCENARIO
$ip = (Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    Select-Object -First 1).IPAddress
if (!$ip) { throw 'No test LAN interface on the Windows runner.' }
$env:PUBLIC_HOST = $ip
$env:TAX_MANAGER_UI_HOST = $ip
$env:SERVER_HOST = if ($mode -eq 'fresh') { $ip } else { '127.0.0.1' }
$env:SERVER_PORT = '5277'
$env:TAX_MANAGER_UI_PORT = '5173'
$env:CLIENT_PORT = '5173'
$env:VITE_API_URL = "http://${env:SERVER_HOST}:5277"
$services = @('TaxManagerServer', 'TaxManagerUI')
if ((Test-Path $env:INSTALL_ROOT) -or (Test-Path $env:TAX_MANAGER_HOME) -or
    (Get-Service $services -ErrorAction SilentlyContinue) -or
    (Get-ScheduledTask TaxManagerUpdater -ErrorAction SilentlyContinue)) { throw 'The runner is not fresh.' }

$base = 'https://github.com/Softan-Tech/tax-manager-updates/releases/download/stable'
$work = Join-Path $env:RUNNER_TEMP "nssm-2.1.2-$mode"
New-Item -Path $work -ItemType Directory | Out-Null
$asset = if ($mode -eq 'fresh') { 'tax-manager-v2.1.2-WINDOWS-X64-BOOTSTRAP.zip' } else { 'tax-manager-v2.1.0-WINDOWS-X64-BOOTSTRAP.zip' }
$digests = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'sha256.json') -Raw | ConvertFrom-Json
function Fetch-Asset($name) {
    $file = Join-Path $work $name
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $file
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $digests.$name) {
        throw "Release asset checksum mismatch for $name."
    }
    $file
}

try {
    $source = Join-Path $work 'bundle'
    Expand-Archive -LiteralPath (Fetch-Asset $asset) -DestinationPath $source
    & (Join-Path $source 'tools\nssm\install-tax-manager.cmd')
    if ($LASTEXITCODE -ne 0) { throw "Installer failed ($LASTEXITCODE)." }
    foreach ($name in $services) {
        if ((Get-Service $name).Status -ne 'Running') { throw "Service $name is unavailable." }
    }
    $task = Get-ScheduledTask -TaskName TaxManagerUpdater
    if ($task.Principal.UserId -notin @('SYSTEM', 'NT AUTHORITY\SYSTEM', 'S-1-5-18')) {
        throw 'The stable updater did not enroll as SYSTEM.'
    }
    Disable-ScheduledTask -TaskName TaxManagerUpdater | Out-Null
    $archive = if ($mode -eq 'fresh') { '-' } else { Fetch-Asset 'tax-manager-v2.1.2-WINDOWS-X64-UPDATE.zip' }
    & $env:NODE_EXE (Join-Path $PSScriptRoot 'smoke.cjs') $mode $archive
    if ($LASTEXITCODE -ne 0) { throw "NSSM smoke check failed ($LASTEXITCODE)." }
} catch {
    $logs = Join-Path $env:TAX_MANAGER_HOME 'logs'
    foreach ($name in @('tax-manager-server.err.log', 'tax-manager-ui.err.log', 'tax-manager-server.out.log')) {
        $file = Join-Path $logs $name
        if (Test-Path -LiteralPath $file) { Get-Content -LiteralPath $file -Tail 8 }
    }
    throw
}
