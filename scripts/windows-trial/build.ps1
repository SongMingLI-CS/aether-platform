# Build from a prebuilt Spring Boot jar and a verified electron-builder release directory.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Output,
    [string]$Release,
    [string]$Jar
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
if (!$Release) { $Release = Join-Path $repo 'frontend/release' }
if (!$Jar) { $Jar = Join-Path $repo 'backend/target/aether-backend-0.0.1-SNAPSHOT.jar' }
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$javac = (Get-Command javac.exe -CommandType Application | Select-Object -First 1).Source
$app = Join-Path $Release 'win-unpacked'
$icon = Join-Path $Release '.icon-ico/icon.ico'
foreach ($file in @($Jar, $csc, $icon, (Join-Path $app 'Aether Platform.exe'), (Join-Path $app 'resources/app.asar'))) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing build input: $file" }
}
if (Test-Path -LiteralPath $Output) { throw 'Choose a new directory. Existing trial folders are never overwritten.' }
$destination = (New-Item -ItemType Directory -Path $Output).FullName
$server = (New-Item -ItemType Directory -Path (Join-Path $destination 'server')).FullName
$entry = Join-Path $destination 'Aether.exe'
$target = Join-Path $server 'backend.jar'
Copy-Item -LiteralPath $Jar -Destination $target
& $javac --release 21 -proc:none -encoding UTF-8 -cp $target -d $server (Join-Path $PSScriptRoot 'TrialBackend.java')
if ($LASTEXITCODE) { throw 'Failed to build the Spring shutdown wrapper' }
& $csc /nologo /optimize+ /platform:x64 /target:winexe /codepage:65001 /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll "/win32icon:$icon" "/out:$entry" (Join-Path $PSScriptRoot 'Session.cs') (Join-Path $PSScriptRoot 'Launcher.cs')
if ($LASTEXITCODE) { throw 'Failed to compile the Windows launcher' }
Copy-Item -LiteralPath $app -Destination (Join-Path $destination 'desktop') -Recurse
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Destination $destination
Write-Output $entry
