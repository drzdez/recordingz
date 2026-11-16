# Downloads every file of installer\deps.json into artifacts\deps (the path is printed): from the latest recordingz
# release first (its attached copy), from upstream when that release does not have it (a new version), the SHA-256
# checked either way. stage-suite.ps1 builds the MSI from these files and the release attaches them all, so the next
# build finds them again even after upstream deleted them (2026-11-12: BtbN removed the pinned ffmpeg build and the
# release stopped at its download).
param(
    [string]$Out = "",           # empty = <repository>\artifacts\deps
    [switch]$UpstreamOnly,       # skip the mirror (the weekly update checks upstream)
    [string]$ManifestPath = ""   # empty = deps.json next to this script
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"  # Invoke-WebRequest is many times slower with the progress bar

$root = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $root "artifacts\deps" }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
if (-not $ManifestPath) { $ManifestPath = Join-Path $PSScriptRoot "deps.json" }
$manifest = Get-Content $ManifestPath -Raw -Encoding utf8 | ConvertFrom-Json

function Test-Sha([string]$Path, [string]$Sha) {
    (Test-Path $Path) -and ((Get-FileHash $Path -Algorithm SHA256).Hash.ToLowerInvariant() -eq $Sha)
}

function Get-Dep($file) {
    $dst = Join-Path $Out $file.asset
    if (Test-Sha $dst $file.sha256) { return "cached" }
    $sources = @()
    if (-not $UpstreamOnly) { $sources += , @("mirror", ($manifest.mirror + $file.asset)) }
    $sources += , @("upstream", $file.url)
    foreach ($s in $sources) {
        try {
            Invoke-WebRequest $s[1] -OutFile $dst
        } catch {
            Write-Host "  $($file.asset): not at $($s[0]) ($($_.Exception.Message))"
            continue
        }
        if (Test-Sha $dst $file.sha256) { return $s[0] }
        $got = (Get-FileHash $dst -Algorithm SHA256).Hash.ToLowerInvariant()
        Remove-Item $dst
        Write-Host "  $($file.asset): $($s[0]) gave SHA-256 $got, expected $($file.sha256)"
    }
    throw "$($file.asset): no source gave the file with the expected SHA-256"
}

foreach ($dep in $manifest.deps.PSObject.Properties) {
    foreach ($file in $dep.Value.files) {
        $from = Get-Dep $file
        Write-Host "$($dep.Name) $($dep.Value.version) $($file.role): $($file.asset) ($from)"
    }
}
Write-Output $Out
