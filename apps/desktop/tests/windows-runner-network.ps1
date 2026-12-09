# Isolated proxy fixture; no external requests, runner registration or signing hardware.
param([switch]$CheckStartup)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/windows-runner-network.ps1')
$root = Join-Path ([IO.Path]::GetTempPath()) ('dsh-network-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $root
$null = New-Item -ItemType Directory -Path (Join-Path $root 'tools')
$pwshLink = Join-Path $root 'tools/pwsh-7.6.6'
if ($CheckStartup) { $null = New-Item -ItemType Junction -Path $pwshLink -Target $PSHOME }
$server = $null
$saved = @{}
foreach ($name in @('HTTP_PROXY','HTTPS_PROXY','NO_PROXY','NODE_USE_ENV_PROXY')) { $saved[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
try {
    if ($null -ne (Read-RunnerNetwork $root)) { throw 'Absent configuration changed behavior.' }
    $fixture = Join-Path $root 'proxy.cjs'
    @'
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2];
const server = http.createServer((req, res) => {
  fs.appendFileSync(path.join(root, 'requests'), req.method + ' ' + req.url + '\n');
  if (req.url.includes('/hang')) return;
  res.writeHead(req.url.includes('/fail') ? 503 : 200);
  res.end();
});
server.on('connect', (req, socket) => {
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  server.emit('connection', socket);
});
server.listen(0, '127.0.0.1', () => fs.writeFileSync(path.join(root, 'port'), String(server.address().port)));
'@ | Set-Content -LiteralPath $fixture
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Command node).Source)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.ArgumentList.Add($fixture)
    $info.ArgumentList.Add($root)
    $server = [Diagnostics.Process]::Start($info)
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while (-not (Test-Path (Join-Path $root 'port'))) {
        if ($server.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw 'Proxy fixture did not become ready.' }
        Start-Sleep -Milliseconds 50
    }
    $port = Get-Content (Join-Path $root 'port') -Raw
    $config = @{proxyUrl="http://127.0.0.1:$port";noProxy='';serviceName='';probeUrl='http://runner-probe.invalid/ready';attempts=2;timeoutSeconds=2;retrySeconds=1}
    function Write-Config { $config | ConvertTo-Json | Set-Content (Join-Path $root 'runner-network.json') }
    Write-Config
    $parsed = Read-RunnerNetwork $root
    Set-RunnerNetwork $parsed
    Wait-RunnerNetwork $parsed
    $requests = Join-Path $root 'requests'
    function Get-FixtureRequestCount { @(Get-Content -LiteralPath $requests).Count }
    if ($env:NODE_USE_ENV_PROXY -ne '1' -or $env:HTTP_PROXY -ne $config.proxyUrl -or $env:HTTPS_PROXY -ne $config.proxyUrl) { throw 'Proxy environment was not applied.' }
    # Full startup requires the operator's installed packaging toolchain and persistent PATH.
    if ($CheckStartup) {
        $beforeStartup = Get-FixtureRequestCount
        $output = & (Join-Path $PSHOME 'pwsh.exe') -NoProfile -File (Join-Path $PSScriptRoot '../scripts/start-windows-packaging-runner.ps1') -RunnerRoot $root -ConfigRoot $root -CheckOnly 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0 -or -not $output.Contains('Runner network dependency ready')) { throw "Startup integration failed: $output" }
        $startupRequests = (Get-FixtureRequestCount) - $beforeStartup
        if ($startupRequests -lt 1 -or $startupRequests -gt $config.attempts) { throw 'Startup did not reach the configured proxy within its budget.' }
        Clear-Content (Join-Path $root 'requests')
        Wait-RunnerNetwork $parsed
    }
    $config.probeUrl = 'http://runner-probe.invalid/fail'
    $beforeFailure = Get-FixtureRequestCount
    Write-Config
    $failed = $false
    try { Wait-RunnerNetwork (Read-RunnerNetwork $root) } catch { $failed = $_.Exception.Message.StartsWith('Runner network dependency unavailable;') }
    if (-not $failed -or (Get-FixtureRequestCount) - $beforeFailure -ne $config.attempts) { throw 'Failed readiness did not stop at its budget.' }
    $config.serviceName = 'fixture-service'
    $config.probeUrl = 'http://runner-probe.invalid/ready'
    $script:serviceChecks = 0
    function Get-Service {
        param($Name)
        $script:serviceChecks++
        [pscustomobject]@{ Status = if ($script:serviceChecks -eq 1) { 'Stopped' } else { 'Running' } }
    }
    $beforeService = Get-FixtureRequestCount
    try {
        Wait-RunnerNetwork $config
        if ($script:serviceChecks -ne 2 -or (Get-FixtureRequestCount) - $beforeService -ne 1) { throw 'Service readiness did not contain probes.' }
        $beforeMissingService = Get-FixtureRequestCount
        function Get-Service { throw 'fake-secret' }
        $failure = $null
        try { Wait-RunnerNetwork $config } catch { $failure = $_ }
        if (-not $failure -or $failure.ToString().Contains('fake-secret') -or (Get-FixtureRequestCount) -ne $beforeMissingService) { throw 'Missing service was not contained.' }
    } finally { Remove-Item Function:Get-Service }
    $config.serviceName = ''
    $config.proxyUrl = 'http://127.0.0.1:1'
    $config.noProxy = '127.0.0.1'
    $config.probeUrl = "http://127.0.0.1:$port/ready"
    Set-RunnerNetwork $config
    $beforeBypass = Get-FixtureRequestCount
    Wait-RunnerNetwork $config
    $bypassRequests = (Get-FixtureRequestCount) - $beforeBypass
    if ($bypassRequests -lt 1 -or $bypassRequests -gt $config.attempts) { throw 'NO_PROXY did not bypass the unavailable proxy within its budget.' }
    $config.probeUrl = "http://127.0.0.1:$port/hang"
    $config.attempts = 1
    $config.timeoutSeconds = 1
    $beforeHang = Get-FixtureRequestCount
    $failure = $null
    try { Wait-RunnerNetwork $config } catch { $failure = $_ }
    if (-not $failure -or (Get-FixtureRequestCount) - $beforeHang -ne $config.attempts) { throw 'Unresponsive endpoint did not terminate its probe.' }
    foreach ($invalid in @('extra','credential','budget','type','wildcard','malformed')) {
        $bad = $config.Clone()
        switch ($invalid) {
            'extra' { $bad.unknown = 'invalid' }
            'credential' { $bad.proxyUrl = 'http://fake-secret:fake-secret@localhost:1' }
            'budget' { $bad.attempts = 0 }
            'type' { $bad.retrySeconds = '2' }
            'wildcard' { $bad.serviceName = '*' }
        }
        $json = if ($invalid -eq 'malformed') { '{fake-secret' } else { $bad | ConvertTo-Json }
        $json | Set-Content (Join-Path $root 'runner-network.json')
        $failure = $null
        try { $null = Read-RunnerNetwork $root } catch { $failure = $_ }
        if (-not $failure -or $failure.ToString().Contains('fake-secret')) { throw 'Invalid configuration accepted or disclosed.' }
    }
    Write-Output "PASS: absent config, proxy routing, Node proxy opt-in, service readiness, bounded failure and redacted invalid config; startup integration=$CheckStartup."
} finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') }
    if ($server) { if (-not $server.HasExited) { $server.Kill($true); $server.WaitForExit() }; $server.Dispose() }
    if ($CheckStartup) { [IO.Directory]::Delete($pwshLink) }
    if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($root)).TrimEnd('\') -ne [IO.Path]::GetTempPath().TrimEnd('\')) { throw 'Fixture cleanup escaped the temporary directory.' }
    Remove-Item -LiteralPath $root -Recurse -Force
}
exit 0
