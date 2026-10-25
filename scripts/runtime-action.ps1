param(
    [ValidateSet('Prepare', 'Launch', 'Status', 'ConfigureDeepSeek', 'ConfigureGLM', 'RefreshCatalog', 'Usage', 'QuotaService', 'ResetService')]
    [string]$Action = 'Status',
    [string]$CacheRoot
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$projectInfo = Get-Content -LiteralPath (Join-Path $projectRoot 'project.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$allowed = if ($projectInfo.role -eq 'bridge-quota') {
    @('Prepare', 'Launch', 'Status', 'ConfigureDeepSeek', 'ConfigureGLM', 'RefreshCatalog', 'Usage', 'QuotaService')
} elseif ($projectInfo.role -eq 'reset-monitor') {
    @('Prepare', 'Launch', 'Status', 'ResetService')
} else { throw 'Unknown project role.' }
if ($Action -notin $allowed) { throw 'This action belongs to the other project; no action was performed.' }
if ($Action -eq 'Status') {
    $lock = Get-Content -LiteralPath (Join-Path $projectRoot 'runtime.lock.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $base = if ($CacheRoot) { $CacheRoot } else { Join-Path $env:LOCALAPPDATA 'CodexSplitProjects\runtimes' }
    $runtime = Join-Path $base $lock.runtime_id
    if (-not (Test-Path -LiteralPath $runtime)) {
        Write-Output 'Shared runtime is not prepared. Run the Prepare entry first.'
        return
    }
}
$runtime = & (Join-Path $PSScriptRoot 'prepare-runtime.ps1') -CacheRoot $CacheRoot
if (-not $runtime -or -not (Test-Path -LiteralPath $runtime)) { throw 'Shared runtime preparation failed.' }
switch ($Action) {
    'Prepare' { Write-Output ('Verified shared runtime: ' + $runtime) }
    'Launch' { & (Join-Path $runtime 'scripts\launch-deepseek.ps1') }
    'Status' { & (Join-Path $runtime 'scripts\run-manager.ps1') status }
    'ConfigureDeepSeek' { & (Join-Path $runtime 'scripts\run-manager.ps1') install }
    'ConfigureGLM' { & (Join-Path $runtime 'scripts\run-manager.ps1') install-zai }
    'RefreshCatalog' { & (Join-Path $runtime 'scripts\run-manager.ps1') refresh-openai --best-effort }
    'Usage' { & (Join-Path $runtime 'scripts\run-manager.ps1') usage --days=7 }
    'QuotaService' { & (Join-Path $runtime 'scripts\start-quota-dashboard.ps1') -NoOpen }
    'ResetService' { & (Join-Path $runtime 'scripts\start-quota-dashboard.ps1') -NoOpen }
}
if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
