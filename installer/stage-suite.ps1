# Stages the rest of the recordingz suite for the MSI (build-msi.ps1 -Suite): next to the recording app go
#   recordingz-review.exe   the window of the review page (Tauri, built from review\ of this repository),
#   uv.exe                a pinned uv (installer\deps.json), which builds the Python environment on the window's first start,
#   transcribe\           the transcribe part (Python project) with its exact lock (uv.lock) and suite.json (the version
#                         and the commit; a new one makes the window refresh the environment after an update),
#   ffmpeg\               ffmpeg + ffprobe (BtbN's GPL shared build, pinned in installer\deps.json): the window video,
#                         reading recordings.
# uv and ffmpeg come from fetch-deps.ps1 (artifacts\deps: the latest release's attached copy, else upstream, SHA-256
# checked); the release attaches that folder again. Output: artifacts\suite (the path is printed). PyTorch & co. are
# not in the MSI: several GB, downloaded by uv.
param(
    [Parameter(Mandatory)][string]$Version,     # the suite version (the MSI's)
    [string]$ReviewExe = "",                    # a built recordingz-review.exe; empty = build it here (Rust + Node)
    [string]$Commit = ""                        # the commit for suite.json; empty = the repository's HEAD
)
$ErrorActionPreference = "Stop"

# uv and ffmpeg (9.x: libx264 for the window video needs the GPL build; shared = one set of DLLs for ffmpeg and
# ffprobe), pinned by version and SHA-256 in deps.json
$deps = (& (Join-Path $PSScriptRoot "fetch-deps.ps1") | Select-Object -Last 1)
$manifest = Get-Content (Join-Path $PSScriptRoot "deps.json") -Raw -Encoding utf8 | ConvertFrom-Json
function DepFile([string]$Name, [string]$Role) {
    $f = $manifest.deps.$Name.files | Where-Object { $_.role -eq $Role } | Select-Object -First 1
    Join-Path $deps $f.asset
}

$root = Split-Path -Parent $PSScriptRoot  # the repository
$Transcribe = Join-Path $root "transcribe"
$out = Join-Path $root "artifacts\suite"
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force -Path (Join-Path $out "transcribe") | Out-Null

# the window
if (-not $ReviewExe) {
    Push-Location (Join-Path $root "review")
    try {
        npm ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "tauri build failed" }
    } finally { Pop-Location }
    $ReviewExe = Join-Path $root "review\src-tauri\target\release\recordingz-review.exe"
}
Copy-Item $ReviewExe (Join-Path $out "recordingz-review.exe")

# uv
$zip = DepFile "uv" "bin"
$unz = Join-Path $env:TEMP "recordingz-uv"
if (Test-Path $unz) { Remove-Item -Recurse -Force $unz }
Expand-Archive $zip -DestinationPath $unz
Copy-Item (Get-ChildItem $unz -Recurse -Filter uv.exe | Select-Object -First 1).FullName (Join-Path $out "uv.exe")

# ffmpeg: the two programs and their DLLs (not ffplay), with the licence
$fz = DepFile "ffmpeg" "bin"
$fx = Join-Path $env:TEMP "recordingz-ffmpeg"
if (Test-Path $fx) { Remove-Item -Recurse -Force $fx }
Expand-Archive $fz -DestinationPath $fx
$fbin = (Get-ChildItem $fx -Recurse -Filter ffmpeg.exe | Select-Object -First 1).Directory
$fdst = Join-Path $out "ffmpeg"
New-Item -ItemType Directory -Force -Path $fdst | Out-Null
Copy-Item (Join-Path $fbin "ffmpeg.exe"), (Join-Path $fbin "ffprobe.exe") $fdst
Get-ChildItem $fbin -Filter *.dll | Where-Object { $_.Name -notlike "SDL*" } | Copy-Item -Destination $fdst
Copy-Item (Get-ChildItem $fx -Recurse -Filter "LICENSE*" | Select-Object -First 1).FullName (Join-Path $fdst "LICENSE.txt")
$ff = $manifest.deps.ffmpeg
$assets = ($ff.files | ForEach-Object { "  $($_.asset)   ($($_.role); upstream $($_.url))" }) -join "`r`n"
[IO.File]::WriteAllText((Join-Path $fdst "SOURCE.txt"),
    "ffmpeg $($ff.version) (GPL), a separate program bundled with recordingz, built by BtbN/FFmpeg-Builds ($($ff.build)).`r`n" +
    "The binaries, the ffmpeg source and the build scripts are attached to every recordingz release on GitHub:`r`n" +
    "https://github.com/drzdez/recordingz/releases`r`n$assets`r`n")

# the project: what `uv sync` needs to build and install it, nothing else (no tests, no lab)
$dst = Join-Path $out "transcribe"
foreach ($f in "pyproject.toml", "uv.lock", "README.md") { Copy-Item (Join-Path $Transcribe $f) $dst }
Copy-Item -Recurse (Join-Path $Transcribe "src") $dst
# the page's Nápověda reads these from the package (a source checkout reads the repository's docs\ and CHANGELOG.md),
# the release notes too (web/release_notes.py)
$pkgDocs = Join-Path (Get-ChildItem (Join-Path $dst "src") -Directory | Select-Object -First 1).FullName "docs"
New-Item -ItemType Directory -Force -Path $pkgDocs | Out-Null
foreach ($f in "user-guide.md", "install.md", "privacy.md") { Copy-Item (Join-Path $root "docs\$f") $pkgDocs }
Copy-Item (Join-Path $root "CHANGELOG.md") $pkgDocs
Get-ChildItem $dst -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force
$commit = if ($Commit) { $Commit } else { (git -C $root rev-parse --short HEAD).Trim() }
$json = @{ version = $Version; transcribe_commit = $commit } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $dst "suite.json"), $json)  # no BOM, also in Windows PowerShell 5.1

Write-Output $out
