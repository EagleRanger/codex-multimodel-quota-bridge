#requires -Version 7.0
# Only this directory and a deliberately supplied snapshot are inspected.
[CmdletBinding()]
param([string]$Observation)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$releaseId='codex-multimodel-quota-bridge@2.4.1-offline.1'
$names=@('LICENSE','README.md','project.json','scripts/status-json.ps1','skills/codex-inline-quota-widget/SKILL.md','skills/codex-multimodel-bridge/SKILL.md')
function Get-LocalPath([string]$InputPath) {
    if ($InputPath.StartsWith('\') -or $InputPath.StartsWith('//')) {throw 'Local paths required'}
    $full=[IO.Path]::GetFullPath($InputPath)
    if ($full -notmatch '^[A-Za-z]:[\\/][^:]*$') {throw 'Local paths required'}
    $disk=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($full))
    if ($disk.DriveType -ne [IO.DriveType]::Fixed) {throw 'Local fixed drive required'}
    return $full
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
function Test-OfflineFiles([string]$Base) {
    $sums=Join-Path $Base 'SHA256SUMS.txt'
    $pending=[Collections.Generic.Stack[string]]::new()
    $pending.Push($Base)
    $seen=0
    $dirs=@($names | ForEach-Object {
        $parent=[IO.Path]::GetDirectoryName($_)
        while ($parent) {
            $parent.Replace('\','/')
            $parent=[IO.Path]::GetDirectoryName($parent)
        }
    })
    while($pending.Count -gt 0) {
        $dir=$pending.Pop()
        foreach($item in Get-ChildItem -LiteralPath $dir -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {return $false}
            $name=[IO.Path]::GetRelativePath($Base,$item.FullName).Replace('\','/')
            if ($item.PSIsContainer) {
                if ($name -cnotin $dirs) {return $false}
                $pending.Push($item.FullName)
                continue
            }
            if ($name -cnotin $names -and $name -cne 'SHA256SUMS.txt') {return $false}
            if ($item.Length -gt 65536) {return $false}
            $seen++
        }
    }
    if ($seen -ne ($names.Count+1)) {return $false}
    $lines=[IO.File]::ReadAllLines($sums)
    if ($lines.Length -ne $names.Count) {return $false}
    for ($n=0;$n -lt $names.Count;$n++) {
        $path=Join-Path $Base $names[$n]
        $hash=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($lines[$n] -cne ($hash+'  '+$names[$n])) {return $false}
    }
    return $true
}
try {
    $base=Get-LocalPath (Split-Path $PSScriptRoot -Parent)
    Test-LocalParents $base
    $state=[ordered]@{
        runtime=$releaseId; offlinePackage='mismatch'; preparation='unknown';
        service='unknown'; window='unknown'; data='unknown'; observedAt=$null;
        source='package-only'; liveVerified=$false
    }
    if (!(Test-OfflineFiles $base)) {
        [pscustomobject]$state | ConvertTo-Json -Compress
        exit 2
    }
    $state.offlinePackage='verified'
    if ($PSBoundParameters.ContainsKey('Observation')) {
        if ([string]::IsNullOrWhiteSpace($Observation)) {throw 'Missing local observation'}
        $file=Get-LocalPath $Observation
        if (!$file.EndsWith('.observation.json',[StringComparison]::OrdinalIgnoreCase)) {throw 'Unexpected observation name'}
        Test-LocalParents $file
        if (!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -LiteralPath $file).Length -gt 2048) {throw 'Invalid observation'}
        $doc=[System.Text.Json.JsonDocument]::Parse([string][IO.File]::ReadAllText($file))
        try {
            $obs=$doc.RootElement
            $keys=@($obs.EnumerateObject() | ForEach-Object {$_.Name})
            if ($keys.Length -ne 5 -or $obs.GetProperty('runtime').GetString() -cne $releaseId) {throw 'Observation does not match runtime'}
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
} catch {
    [Console]::Error.WriteLine('Offline check failed. Check the local path, file integrity, observation scope and timestamp.')
    exit 1
}
