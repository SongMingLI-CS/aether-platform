param([Parameter(Mandatory=$true)][string]$Package)
$ErrorActionPreference = 'Stop'
$folder = (Resolve-Path -LiteralPath $Package).Path
$launcher = Join-Path $folder 'Aether.exe'
$client = Join-Path $folder 'desktop\Aether Platform.exe'
$test = Join-Path ([IO.Path]::GetTempPath()) ('aether-check-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($test)
$homePath = Join-Path $test 'Aether-Platform-Trial-v1'
$before = @{}
foreach ($name in @('LOCALAPPDATA','APPDATA','USERPROFILE','HOME','JAVA_TOOL_OPTIONS','NODE_OPTIONS','VITE_DEV_SERVER_URL','SPRING_APPLICATION_JSON')) {
    $before[$name] = [Environment]::GetEnvironmentVariable($name)
}
try {
    $env:LOCALAPPDATA = $env:APPDATA = $env:USERPROFILE = $env:HOME = $test
    $env:JAVA_TOOL_OPTIONS = $env:NODE_OPTIONS = $env:VITE_DEV_SERVER_URL = $env:SPRING_APPLICATION_JSON = 'invalid-test-sentinel'
    $identity = $null
    foreach ($iteration in 1,2) {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $proc = Start-Process -FilePath $launcher -WorkingDirectory $folder -WindowStyle Hidden -PassThru
        try {
            $window = $null
            $db = $null
            while ($clock.Elapsed.TotalSeconds -lt 110 -and !$proc.HasExited) {
                if (Test-Path -LiteralPath (Join-Path $homePath 'storage\prepared')) {
                    foreach ($candidate in [Diagnostics.Process]::GetProcessesByName('Aether Platform')) {
                        if ($candidate.MainWindowHandle -ne 0 -and $candidate.StartTime -ge $proc.StartTime -and
                            $candidate.MainModule.FileName -eq $client) {
                            $window = $candidate
                        } else { $candidate.Dispose() }
                    }
                    if ($window) { break }
                }
                Start-Sleep -Milliseconds 900
            }
            if (!$window -or $proc.HasExited) { throw 'No running trial desktop window' }
            $current = Get-Content -LiteralPath (Join-Path $homePath 'storage\prepared') -Raw
            if ($current -notmatch '^[0-9a-f-]{36}$' -or ($identity -and $identity -ne $current)) { throw 'Library changed' }
            $identity = $current
            $profileDb = Join-Path $homePath 'profile\IndexedDB'
            for ($attempt=0; $attempt -lt 40 -and !(Test-Path -LiteralPath $profileDb); $attempt++) { Start-Sleep -Milliseconds 200 }
            if (!(Test-Path -LiteralPath $profileDb)) { throw 'Desktop IndexedDB missing' }
            if (Get-ChildItem -LiteralPath (Join-Path $homePath 'temp') -Filter '*.sql') { throw 'Bootstrap file was not released' }
            $pidPath = Get-ChildItem -LiteralPath (Join-Path $homePath 'temp') -Filter '*.pid'
            if (@($pidPath).Count -ne 1) { throw 'Expected exactly one private database process' }
            $sqlPid = [int](Get-Content -LiteralPath $pidPath.FullName -Raw)
            $db = [Diagnostics.Process]::GetProcessById($sqlPid)
            if ($db.ProcessName -ne 'mysqld' -or $db.StartTime -lt $proc.StartTime) { throw 'Unexpected database PID' }
            Write-Output "PASS desktop $iteration active in $($clock.ElapsedMilliseconds) ms, isolated profile, private database"
            Start-Sleep -Milliseconds 1700
            $clock.Restart()
            if (!$window.CloseMainWindow()) { throw 'Could not close the trial window' }
            if (!$proc.WaitForExit(60000) -or $proc.ExitCode -ne 0 -or !$window.HasExited -or !$db.HasExited) { throw 'Trial failed to exit normally' }
            Write-Output "PASS desktop $iteration closed in $($clock.ElapsedMilliseconds) ms, exit 0, launcher, desktop and private database stopped"
        } finally {
            if (!$proc.HasExited) { $proc.Kill(); [void]$proc.WaitForExit(10000) }
            $proc.Dispose()
            if ($window) { $window.Dispose() }
            if ($db) { $db.Dispose() }
        }
    }
    Write-Output 'PASS two real launches used the same isolated library'
} finally {
    foreach ($name in $before.Keys) { [Environment]::SetEnvironmentVariable($name, $before[$name]) }
    Write-Output "Isolated test files: $test"
}
