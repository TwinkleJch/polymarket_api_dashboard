<#
  启动 Polymarket 终端：用 .venv 跑后端，端口就绪后自动打开浏览器。
  停止服务：在本窗口按 Ctrl+C。
#>
param([switch]$NoPause)

$ErrorActionPreference = 'Stop'
$Host.UI.RawUI.WindowTitle = 'Polymarket 终端'

$root    = $PSScriptRoot
$python  = Join-Path $root '.venv\Scripts\python.exe'
$backend = Join-Path $root 'backend'
$url     = 'http://127.0.0.1:3100'

function Wait-BeforeExit {
    param([string]$Hint = '')
    if ($NoPause) { return }
    Write-Host ''
    if ($Hint) { Write-Host $Hint -ForegroundColor DarkGray }
    # 脚本化 / 非交互调用不暂停，否则 Read-Host 会抛异常
    $cmdArgs = [Environment]::GetCommandLineArgs()
    if (($cmdArgs -contains '-NonInteractive') -or ($cmdArgs -contains '-noni')) { return }
    try {
        if ([Console]::IsInputRedirected) { return }
    } catch {
        return
    }
    try {
        [void](Read-Host '按回车键关闭窗口')
    } catch {
        # 极端情况下退化为定时停留，保证信息能被看到
        Start-Sleep -Seconds 20
    }
}

if (-not (Test-Path $python)) {
    Write-Host "[X] 找不到虚拟环境: $python" -ForegroundColor Red
    Write-Host '    先建环境: python -m venv .venv' -ForegroundColor Yellow
    Write-Host '    再装依赖: .venv\Scripts\pip install -r backend\requirements.txt' -ForegroundColor Yellow
    Wait-BeforeExit
    exit 1
}

$listening = $null
try { $listening = Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction Stop } catch {}

if ($listening) {
    Write-Host "[!] 3100 已被占用，占用进程 PID = $($listening.OwningProcess)" -ForegroundColor Yellow
    Write-Host '    服务可能已经在运行，这里只打开页面，不会再起第二个实例。' -ForegroundColor Yellow
    Write-Host '    要重启的话：先关掉正在运行的那个窗口，再运行本脚本。' -ForegroundColor DarkGray
    Start-Process $url
    Wait-BeforeExit
    exit 0
}

Write-Host '正在启动后端 http://127.0.0.1:3100 ...' -ForegroundColor Cyan
Write-Host '浏览器会在端口就绪后自动打开；停止服务请按 Ctrl+C。' -ForegroundColor DarkGray

Start-Process cmd -ArgumentList '/c', "timeout /t 4 >nul && start $url" -WindowStyle Hidden

$failed = $false
Push-Location $backend
try {
    & $python -m uvicorn app.main:app --host 127.0.0.1 --port 3100
}
catch {
    $failed = $true
    Write-Host ''
    Write-Host "[X] 启动失败: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    Pop-Location
}

if ($failed) {
    Wait-BeforeExit '排错提示：检查端口是否被占用、.venv 依赖是否装全。'
    exit 1
}

Write-Host ''
Write-Host '服务已停止。' -ForegroundColor DarkGray
Wait-BeforeExit
