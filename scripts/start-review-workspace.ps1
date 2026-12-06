param(
    [string]$T3Home,
    [int]$Port = 3774
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
if (-not $T3Home) { $T3Home = Join-Path $repoRoot '.t3-review-beta' }
$T3Home = [IO.Path]::GetFullPath($T3Home)
New-Item -ItemType Directory -Force -Path $T3Home | Out-Null

try {
    $webDist = Join-Path $repoRoot 'apps\web\dist'
    $clientDist = Join-Path $repoRoot 'apps\server\dist\client'
    $desktopDir = Join-Path $repoRoot 'apps\desktop'
    $desktopEntry = Join-Path $desktopDir 'dist-electron\main.cjs'
    foreach ($file in @((Join-Path $webDist 'index.html'), (Join-Path $repoRoot 'apps\server\dist\bin.mjs'), $desktopEntry)) {
        if (-not (Test-Path -LiteralPath $file)) { throw "Build output is missing: $file" }
    }

    # The server pack cleans its output; stage the web build immediately before launch.
    & robocopy $webDist $clientDist /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Could not stage the interface (robocopy $LASTEXITCODE)." }

    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    Remove-Item Env:VITE_DEV_SERVER_URL -ErrorAction SilentlyContinue
    $env:T3CODE_HOME = $T3Home
    $env:APPDATA = Join-Path $T3Home 'electron-profile'
    $env:T3CODE_PORT = [string]$Port
    $env:T3CODE_DESKTOP_LAN_HOST = '127.0.0.1'
    $env:T3CODE_DISABLE_AUTO_UPDATE = '1'
    $env:T3CODE_TELEMETRY_ENABLED = 'false'
    $electronOutput = & node (Join-Path $desktopDir 'scripts\ensure-electron-runtime.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'The pinned Electron runtime could not be prepared.' }
    $electronExe = [string]($electronOutput | Select-Object -Last 1)
    if (-not (Test-Path -LiteralPath $electronExe)) { throw 'Electron executable is missing.' }
    $process = Start-Process -FilePath $electronExe -ArgumentList ('"' + $desktopEntry + '"') -WorkingDirectory $desktopDir -WindowStyle Normal -PassThru
    $process.Id | Set-Content -LiteralPath (Join-Path $T3Home 'desktop.pid')
} catch {
    $details = $_.Exception.Message
    $details | Set-Content -LiteralPath (Join-Path $T3Home 'launch-error.log')
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($details, 'Review Workspace could not start') | Out-Null
    exit 1
}
