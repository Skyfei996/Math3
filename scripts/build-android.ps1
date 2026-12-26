param(
    [string]$Sdk = $env:ANDROID_HOME,
    [string]$Gradle = 'gradle',
    [switch]$Offline,
    [switch]$Lint
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (!$Sdk) { $Sdk = $env:ANDROID_SDK_ROOT }
if (!$Sdk) { throw 'Set ANDROID_HOME or provide -Sdk.' }
$env:ANDROID_HOME = (Resolve-Path -LiteralPath $Sdk).Path
$tasks = @('assembleDebug')
if ($Lint) { $tasks += 'lintDebug' }
if ($Offline) { $tasks += '--offline' }
& $Gradle -p "$root\android" --no-daemon --console=plain @tasks
if ($LASTEXITCODE -ne 0) { throw 'Android build failed.' }
New-Item -ItemType Directory -Force -Path "$root\dist" | Out-Null
Copy-Item -LiteralPath "$root\android\app\build\outputs\apk\debug\app-debug.apk" -Destination "$root\dist\Math3.apk"
Write-Host "APK  $root\dist\Math3.apk"
