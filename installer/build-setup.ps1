# Builds recordingz-<version>-x64-setup.exe around the MSI from build-msi.ps1 (setup.nsi: the setup runs that MSI).
# Prints the setup's path last. makensis: on PATH, in Program Files (x86)\NSIS, or the copy tauri-cli downloads to
# %LOCALAPPDATA%\tauri\NSIS (the GitHub workflow installs NSIS when the runner has none).
param([Parameter(Mandatory)][string]$Msi)
$ErrorActionPreference = "Stop"

$msiFile = Get-Item $Msi
if ($msiFile.Name -notmatch '^recordingz-(\d+\.\d+\.\d+)-x64\.msi$') { throw "unexpected MSI name $($msiFile.Name)" }
$version = $Matches[1]

$makensis = @(
    (Get-Command makensis -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
    (Join-Path ${env:ProgramFiles(x86)} "NSIS\makensis.exe"),
    (Join-Path $env:LOCALAPPDATA "tauri\NSIS\Bin\makensis.exe")
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $makensis) { throw "makensis (NSIS 3) not found" }

$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $msiFile.DirectoryName "recordingz-$version-x64-setup.exe"
$icon = Join-Path $root "review\src-tauri\icons\icon.ico"
& $makensis -V2 "-DVERSION=$version" "-DMSI=$($msiFile.FullName)" "-DOUT=$out" "-DICON=$icon" (Join-Path $PSScriptRoot "setup.nsi")
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $out)) { throw "makensis failed" }
Write-Output $out
