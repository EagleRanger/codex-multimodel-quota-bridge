$ErrorActionPreference = 'Stop'
$launchMutex = [System.Threading.Mutex]::new($false, 'Local\CodexModelPickerLaunch')
$mutexHeld = $false

try {
    Write-Output ''
    Write-Output '=== Codex 多模型启动器 ==='
    Write-Output '[1/4] 正在检查是否有上一轮 Codex 或启动器仍在退出…'
    try {
        $mutexHeld = $launchMutex.WaitOne([TimeSpan]::FromSeconds(30))
    } catch [System.Threading.AbandonedMutexException] {
        $mutexHeld = $true
    }
    if (-not $mutexHeld) { throw '另一个 Codex 多模型启动器仍在运行，请稍候。' }
    Write-Output '[1/4] 启动锁已取得。'

    $pluginRoot = Split-Path -Parent $PSScriptRoot
    & (Join-Path $PSScriptRoot 'start-compat.ps1')
    if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & (Join-Path $PSScriptRoot 'start-quota-dashboard.ps1') -NoOpen
    Write-Output '[2/4] 本地 DeepSeek 服务与嵌入式额度数据源已就绪。'

    # Normal startup uses the verified local catalog. Network refresh has its own
    # shortcut, so an API outage cannot delay or block the first click.
    & (Join-Path $PSScriptRoot 'run-manager.ps1') install --offline
    if ($LASTEXITCODE -ne 0) {
        Write-Output '本地模型目录不可用，正在进行一次在线恢复。'
        & (Join-Path $PSScriptRoot 'run-manager.ps1') install
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    Write-Output '[3/4] 本地模型目录已就绪，正在启动 Codex 并校验模型菜单…'

    $nodeCandidates = @(@(
        (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
        (Get-ChildItem -LiteralPath "$env:LOCALAPPDATA\OpenAI\Codex\runtimes\cua_node" -Filter node.exe -Recurse -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName),
        (Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique)
    if (-not $nodeCandidates) { throw '没有找到 Node.js。' }

    $env:CODEX_MODEL_CATALOG = Join-Path $env:USERPROFILE '.codex\deepseek-picker-models.json'
    $nodeExecutable = $nodeCandidates | Select-Object -First 1
    & $nodeExecutable (Join-Path $pluginRoot 'vendor\codex-model-picker\src\launcher.mjs') --doctor
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Output '[4/4] 启动完成：OpenAI 与 DeepSeek 模型菜单已校验。'
} catch {
    Write-Output ''
    Write-Output ('启动未完成：' + $_.Exception.Message)
    Write-Output '窗口将保留，便于查看原因；处理后可直接再次从桌面入口启动。'
    exit 1
} finally {
    if ($mutexHeld) { $launchMutex.ReleaseMutex() }
    $launchMutex.Dispose()
}
