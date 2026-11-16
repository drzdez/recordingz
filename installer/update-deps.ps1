# Looks for newer versions of the bundled third-party files and writes them into installer\deps.json (upstream URL,
# SHA-256, the asset name the releases attach). Run by .github/workflows/deps-update.yml every week, which proposes the
# change in a pull request; a release never takes a new version without that review. Needs gh (GH_TOKEN in CI).
#   uv      every new release.
#   ffmpeg  a new release of the same major line (n9.0.2 -> n9.0.3 or n9.1): BtbN's daily builds of the same release
#           are not followed. A newer major line (10.x) is only reported, as it may change what the app relies on.
# Prints "changed: ..." / "notice: ..." lines (the workflow puts them into the pull request); writes nothing when all
# is current.
param([string]$ManifestPath = "")
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
if (-not $ManifestPath) { $ManifestPath = Join-Path $PSScriptRoot "deps.json" }
$manifest = Get-Content $ManifestPath -Raw -Encoding utf8 | ConvertFrom-Json
$changed = $false

function Invoke-GhApi([string]$Path) {
    $json = gh api $Path
    if ($LASTEXITCODE -ne 0) { throw "gh api $Path failed" }
    $json | ConvertFrom-Json
}

function Sha-Of([string]$Url) {
    $tmp = [IO.Path]::GetTempFileName()
    try {
        Invoke-WebRequest $Url -OutFile $tmp
        (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLowerInvariant()
    } finally { Remove-Item $tmp -ErrorAction SilentlyContinue }
}

# --- uv
$uvRel = Invoke-GhApi "repos/astral-sh/uv/releases/latest"
$uvVer = $uvRel.tag_name
if ($uvVer -ne $manifest.deps.uv.version) {
    $a = $uvRel.assets | Where-Object { $_.name -eq "uv-x86_64-pc-windows-msvc.zip" } | Select-Object -First 1
    if (-not $a) { throw "uv $uvVer has no uv-x86_64-pc-windows-msvc.zip" }
    $sha = Sha-Of $a.browser_download_url
    if ($a.digest -and $a.digest -ne "sha256:$sha") { throw "uv $uvVer`: download $sha does not match GitHub's $($a.digest)" }
    Write-Output "changed: uv $($manifest.deps.uv.version) -> $uvVer"
    $manifest.deps.uv.version = $uvVer
    $manifest.deps.uv.files = @([pscustomobject]@{
        role = "bin"; asset = "dep-uv-$uvVer-x86_64-pc-windows-msvc.zip"
        url = $a.browser_download_url; sha256 = $sha
    })
    $changed = $true
}

# --- ffmpeg (BtbN's GPL shared build)
$pattern = '^ffmpeg-(n(\d+)\.(\d+)(?:\.(\d+))?)-(\d+)-g([0-9a-f]+)-win64-gpl-shared-\d+\.\d+\.zip$'
function Parse-Release([string]$v) {  # "n9.0.2-57-gd838f9f9ae" -> [major, minor, patch]
    if ($v -notmatch '^n(\d+)\.(\d+)(?:\.(\d+))?') { throw "cannot read the ffmpeg version $v" }
    @([int]$Matches[1], [int]$Matches[2], [int]("0" + $Matches[3]))
}
$cur = Parse-Release $manifest.deps.ffmpeg.version
$builds = Invoke-GhApi "repos/BtbN/FFmpeg-Builds/releases?per_page=10" | Where-Object { $_.tag_name -like "autobuild-*" } |
    Sort-Object tag_name -Descending
$best = $null; $newerMajor = $null
foreach ($b in $builds) {
    foreach ($a in $b.assets) {
        if ($a.name -notmatch $pattern) { continue }
        $ver = @([int]$Matches[2], [int]$Matches[3], [int]("0" + $Matches[4]))
        if ($ver[0] -gt $cur[0]) { if (-not $newerMajor) { $newerMajor = $Matches[1] }; continue }
        if ($ver[0] -lt $cur[0]) { continue }
        if (-not $best) { $best = @{ build = $b; asset = $a; ver = $ver; release = $Matches[1]; full = "$($Matches[1])-$($Matches[5])-g$($Matches[6])"; short = $Matches[6] } }
    }
    if ($best) { break }  # the newest build that has this major line
}
if ($newerMajor) { Write-Output "notice: ffmpeg $newerMajor is out (a new major line); deps.json stays on $($cur[0]).x until it is tested" }
if ($best -and (($best.ver[1] -gt $cur[1]) -or ($best.ver[1] -eq $cur[1] -and $best.ver[2] -gt $cur[2]))) {
    $a = $best.asset; $tag = $best.build.tag_name
    $sha = Sha-Of $a.browser_download_url
    if ($a.digest -and $a.digest -ne "sha256:$sha") { throw "ffmpeg $($best.full): download $sha does not match GitHub's $($a.digest)" }
    $commit = (Invoke-GhApi "repos/FFmpeg/FFmpeg/commits/$($best.short)").sha
    $ref = Invoke-GhApi "repos/BtbN/FFmpeg-Builds/git/ref/tags/$tag"
    $scripts = if ($ref.object.type -eq "tag") { (Invoke-GhApi "repos/BtbN/FFmpeg-Builds/git/tags/$($ref.object.sha)").object.sha } else { $ref.object.sha }
    $srcUrl = "https://github.com/FFmpeg/FFmpeg/archive/$commit.tar.gz"
    $bsUrl = "https://github.com/BtbN/FFmpeg-Builds/archive/$scripts.tar.gz"
    Write-Output "changed: ffmpeg $($manifest.deps.ffmpeg.version) -> $($best.full) ($tag)"
    $manifest.deps.ffmpeg.version = $best.full
    $manifest.deps.ffmpeg.build = $tag
    $manifest.deps.ffmpeg.files = @(
        [pscustomobject]@{ role = "bin"; asset = "dep-ffmpeg-$tag-$($a.name -replace '^ffmpeg-', '')"; url = $a.browser_download_url; sha256 = $sha },
        [pscustomobject]@{ role = "source"; asset = "dep-ffmpeg-source-$commit.tar.gz"; url = $srcUrl; sha256 = (Sha-Of $srcUrl) },
        [pscustomobject]@{ role = "build-scripts"; asset = "dep-ffmpeg-build-scripts-$scripts.tar.gz"; url = $bsUrl; sha256 = (Sha-Of $bsUrl) }
    )
    $changed = $true
}

if ($changed) {
    $json = $manifest | ConvertTo-Json -Depth 10
    [IO.File]::WriteAllText($ManifestPath, ($json -replace "`r`n", "`n") + "`n")  # LF, no BOM
}
