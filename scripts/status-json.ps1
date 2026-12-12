#requires -Version 7.0
# Read-only, local integrity check. Supplied observations are evidence from the caller only.
param([string]$CacheRoot, [string]$Observation)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$project=Split-Path $PSScriptRoot -Parent
$lockFile=Join-Path $project 'runtime.lock.json'
if ((Get-FileHash -LiteralPath $lockFile -Algorithm SHA256).Hash -ne '3a6288bac3da9aa06bb8ce150eba845009dc15c2d7241e4138614b72bfc72304') {throw 'Unexpected runtime lock'}
$lock=Get-Content -LiteralPath $lockFile -Raw -Encoding UTF8 | ConvertFrom-Json
if (!$CacheRoot) {$CacheRoot=Join-Path $env:LOCALAPPDATA 'CodexSplitProjects\runtimes'}
function Get-LocalPath([string]$InputPath) {
    if ($InputPath.StartsWith('\') -or $InputPath.StartsWith('//')) {throw 'Local paths required'}
    $full=[IO.Path]::GetFullPath($InputPath)
    if ($full -notmatch '^[A-Za-z]:[\\/][^:]*$') {throw 'Local paths required'}
    $disk=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($full))
    if ($disk.DriveType -ne [IO.DriveType]::Fixed) {throw 'Local fixed drive required'}
    return $full
}
function Test-CacheFiles([string]$Base) {
    $pending=[Collections.Generic.Stack[string]]::new()
    $pending.Push($Base)
    $known=@{}
    foreach($record in $lock.files){$known[$record.path]=$record}
    $count=0
    while($pending.Count -gt 0) {
        $dir=$pending.Pop()
        foreach($item in Get-ChildItem -LiteralPath $dir -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {return $false}
            if ($item.PSIsContainer) {$pending.Push($item.FullName);continue}
            $name=[IO.Path]::GetRelativePath($Base,$item.FullName).Replace('\','/')
            if (!$known.ContainsKey($name)) {return $false}
            $entry=$known[$name]
            if ($entry.path -cne $name -or $entry.bytes -ne $item.Length) {return $false}
            if ((Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne $entry.sha256) {return $false}
            $count++
        }
    }
    return ($count -eq $lock.files.Count)
}
function Test-LocalParents([string]$FullName) {
    $candidate=$FullName
    while ($candidate) {
        if ((Test-Path -LiteralPath $candidate) -and
            ((Get-Item -LiteralPath $candidate -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Linked paths are not supported'}
        $parent=[IO.Path]::GetDirectoryName($candidate)
        if ($parent -eq $candidate) {break}
        $candidate=$parent
    }
}
$root=Join-Path (Get-LocalPath $CacheRoot) $lock.runtime_id
Test-LocalParents $root
$state=[ordered]@{runtime=$lock.runtime_id;preparation='missing';service='unknown';window='unknown';data='unknown';observedAt=$null;source='local-files'}
if (Test-Path -LiteralPath $root) {
    $state.preparation='mismatch'
    if ((Test-Path -LiteralPath $root -PathType Container) -and (Test-CacheFiles $root)) {$state.preparation='verified'}
}
if ($Observation) {
    $file=Get-LocalPath $Observation
    Test-LocalParents $file
    if ($state.preparation -ne 'verified' -or [IO.Path]::GetExtension($file) -ne '.json' -or
        !(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -LiteralPath $file).Length -gt 2048) {throw 'Invalid observation'}
    $doc=[System.Text.Json.JsonDocument]::Parse([string][IO.File]::ReadAllText($file))
    try {
        $obs=$doc.RootElement
        $keys=@($obs.EnumerateObject() | ForEach-Object {$_.Name})
        if ($keys.Length -ne 5 -or $obs.GetProperty('runtime').GetString() -cne $lock.runtime_id) {throw 'Observation does not match runtime'}
        $stamp=$obs.GetProperty('observedAt').GetString()
        if ($stamp -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$') {throw 'Timestamp must have timezone'}
        $age=([DateTimeOffset]::UtcNow-$obs.GetProperty('observedAt').GetDateTimeOffset()).TotalSeconds
        if ($age -lt 0 -or $age -gt 300) {throw 'Stale or future observation'}
        foreach ($key in 'service','window','data') {
            $state[$key]=if ($obs.GetProperty($key).GetBoolean()) {'observed'} else {'not_observed'}
        }
        $state.observedAt=$stamp
        $state.source='provided-observation'
    } finally {$doc.Dispose()}
}
[pscustomobject]$state | ConvertTo-Json -Compress
if ($state.preparation -ne 'verified') {exit 2}
