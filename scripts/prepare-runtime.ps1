param([string]$CacheRoot)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Get-ContentHash([string]$Path) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $algorithm.Dispose() }
}
$projectRoot = Split-Path -Parent $PSScriptRoot
$lock = Get-Content -LiteralPath (Join-Path $projectRoot 'runtime.lock.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($lock.schema_version -ne 1 -or $lock.runtime_id -notmatch '^v[0-9.]+-[0-9a-f]{12}$') { throw 'Unsupported runtime lock.' }
if ($lock.archive_sha256 -notmatch '^[A-Fa-f0-9]{64}$') { throw 'Invalid archive digest.' }
if (-not $CacheRoot) {
    if (-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA is unavailable; specify CacheRoot.' }
    $CacheRoot = Join-Path $env:LOCALAPPDATA 'CodexSplitProjects\runtimes'
}
$base = [IO.Path]::GetFullPath($CacheRoot)
$target = [IO.Path]::GetFullPath((Join-Path $base $lock.runtime_id))
if (-not $target.StartsWith($base.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe runtime target.' }
$archivePath = [IO.Path]::GetFullPath((Join-Path $projectRoot $lock.archive_path))
if (-not $archivePath.StartsWith([IO.Path]::GetFullPath($projectRoot).TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe archive path.' }
if (-not (Test-Path -LiteralPath $archivePath -PathType Leaf)) { throw 'Bundled runtime archive is missing. Download the complete project ZIP or clone the full repository.' }
if ((Get-ContentHash $archivePath) -ne $lock.archive_sha256) { throw 'Bundled runtime archive hash mismatch; nothing was installed.' }

function Test-RuntimeTree([string]$Root) {
    if ((Get-Item -LiteralPath $Root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Runtime root cannot be a reparse point.' }
    $actual = @(Get-ChildItem -LiteralPath $Root -File -Recurse -Force)
    if ($actual.Count -ne $lock.files.Count) { throw 'Runtime file inventory mismatch; existing files were not overwritten.' }
    foreach ($entry in $lock.files) {
        $relative = [string]$entry.path
        if ($relative -match '(^[/\\])|(^|[/\\])\.\.([/\\]|$)|:' -or -not $relative) { throw 'Unsafe manifest path.' }
        $file = [IO.Path]::GetFullPath((Join-Path $Root $relative))
        if (-not $file.StartsWith([IO.Path]::GetFullPath($Root).TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Manifest path escapes runtime.' }
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing runtime file: $relative" }
        if ((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Runtime reparse points are not permitted.' }
        if ((Get-ContentHash $file) -ne $entry.sha256) { throw "Runtime hash mismatch: $relative. Existing files were preserved." }
    }
}

$mutex = [Threading.Mutex]::new($false, ('Local\CodexSplitProjectsRuntime_' + $lock.runtime_id))
$held = $false
try {
    try { $held = $mutex.WaitOne([TimeSpan]::FromSeconds(30)) }
    catch [Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) { throw 'Another project is preparing the shared runtime; retry after it completes.' }
    if (Test-Path -LiteralPath $target) {
        Test-RuntimeTree $target
        Write-Output $target
        return
    }
    [IO.Directory]::CreateDirectory($base) | Out-Null
    $staging = Join-Path $base ('.' + $lock.runtime_id + '.staging-' + [guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($staging) | Out-Null
    $archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        $seen = @{}
        foreach ($entry in $archive.Entries) {
            $relative = $entry.FullName.Replace('\', '/')
            if ($relative -match '(^/)|(^|/)\.\.(/|$)|:' -or -not $relative) { throw 'Unsafe ZIP entry.' }
            if ($relative.EndsWith('/')) { continue }
            if ($seen.ContainsKey($relative)) { throw 'Duplicate ZIP entry.' }
            $seen[$relative] = $true
            $destination = [IO.Path]::GetFullPath((Join-Path $staging $relative))
            if (-not $destination.StartsWith($staging.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'ZIP entry escapes staging directory.' }
            [IO.Directory]::CreateDirectory((Split-Path -Parent $destination)) | Out-Null
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destination, $false)
        }
    } finally { $archive.Dispose() }
    Test-RuntimeTree $staging
    [IO.Directory]::Move($staging, $target)
    Test-RuntimeTree $target
    Write-Output $target
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
