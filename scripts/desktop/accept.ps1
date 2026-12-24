# This script runs only on a fresh, hosted Windows runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:AETHER_RUNNER_ORIGIN -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Requires a disposable Windows runner'
}
$target = Join-Path $env:RUNNER_TEMP 'AetherAcceptance'
if (Test-Path -LiteralPath $target) { throw 'Unexpected installation directory' }
$exe = Join-Path $target 'Aether Platform.exe'
$archive = Join-Path $target 'resources\app.asar'
$old = Join-Path $env:GITHUB_WORKSPACE 'baseline\frontend\release'
$new = Join-Path $env:GITHUB_WORKSPACE 'frontend\release'
$env:NODE_PATH = Join-Path $env:GITHUB_WORKSPACE 'scripts\desktop\node_modules'

function Invoke-DesktopSetup([string]$Path, [string[]]$Options) {
    $task = Start-Process -FilePath $Path -ArgumentList $Options -WindowStyle Hidden -PassThru
    if (!$task.WaitForExit(180000)) { throw 'Installer did not finish' }
    if ($task.ExitCode -ne 0) { throw "Installer returned $($task.ExitCode)" }
}
function Test-AetherInstall([string]$Build, [string]$Phase) {
    $installers = @(Get-ChildItem -LiteralPath $Build -Filter '*.exe' -File)
    if ($installers.Count -ne 1) { throw 'Expected one NSIS installer' }
    $setup = $installers[0].FullName
    $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $setup).Hash
    Write-Output "SETUP $Phase SHA256 $digest"
    Invoke-DesktopSetup $setup @('/S','/currentuser',"/D=$target")
    foreach ($relative in @('resources\app.asar','Aether Platform.exe')) {
        $source = Join-Path $Build "win-unpacked\$relative"
        $installed = Join-Path $target $relative
        if ((Get-FileHash -LiteralPath $installed).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
            throw "Unexpected installed content $relative"
        }
    }
    node scripts/desktop/check.cjs $exe $Phase
    if ($LASTEXITCODE) { throw "Desktop failed during $Phase" }
}
Test-AetherInstall $old 'install'
$baseline = (Get-FileHash -LiteralPath $archive).Hash
Test-AetherInstall $new 'upgrade'
if ((Get-FileHash -LiteralPath $archive).Hash -eq $baseline) { throw 'No upgrade observed' }
Test-AetherInstall $old 'rollback'
if ((Get-FileHash -LiteralPath $archive).Hash -ne $baseline) { throw 'Rollback did not restore the original package' }
$uninstallers = @(Get-ChildItem -LiteralPath $target -Filter 'Uninstall*.exe' -File)
if ($uninstallers.Count -ne 1) { throw 'No unique uninstaller' }
Invoke-DesktopSetup $uninstallers[0].FullName @('/S','/currentuser')
$deadline = [DateTime]::UtcNow.AddSeconds(90)
while ((Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $archive)) {
    if ([DateTime]::UtcNow -gt $deadline) { throw 'Application files remain after uninstall' }
    Start-Sleep -Milliseconds 500
}
Write-Output 'ACCEPT uninstall removed the executable and application archive'
