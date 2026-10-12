$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$envPath = Join-Path $projectRoot '.env.trading'

Write-Host 'Enter a new Polymarket signer private key.'
Write-Host 'Copy the complete key to the clipboard, then press Enter.'
Read-Host 'Press Enter after copying' | Out-Null
$clipboardText = Get-Clipboard -Raw
if ($null -eq $clipboardText) {
    throw 'Clipboard is empty. Copy the complete private key and run the script again.'
}
$privateKey = $clipboardText.Trim()
try { Set-Clipboard -Value '' } catch { }

if ($privateKey -notmatch '^0x[0-9a-fA-F]{64}$') {
    throw 'Invalid private key format. Expected 0x followed by exactly 64 hexadecimal characters.'
}

$lines = @()
if (Test-Path -LiteralPath $envPath) {
    $lines = @(Get-Content -LiteralPath $envPath -Encoding UTF8)
}

$keyLine = "POLYMARKET_SIGNER_PRIVATE_KEY=$privateKey"
$keyFound = $false
$tradingFlagFound = $false
$updatedLines = foreach ($line in $lines) {
    if ($line -match '^\s*POLYMARKET_SIGNER_PRIVATE_KEY\s*=') {
        if (-not $keyFound) {
            $keyFound = $true
            $keyLine
        }
        continue
    }
    if ($line -match '^\s*POLYMARKET_ENABLE_TRADING\s*=') {
        $tradingFlagFound = $true
    }
    $line
}

if (-not $keyFound) {
    $updatedLines += $keyLine
}
if (-not $tradingFlagFound) {
    $updatedLines += 'POLYMARKET_ENABLE_TRADING=0'
}

[IO.File]::WriteAllLines($envPath, [string[]]$updatedLines, [Text.UTF8Encoding]::new($false))

$privateKey = $null
Write-Host "Saved local trading configuration to $envPath"
Write-Host 'If the trading flag was absent, it was set to 0. Review it before enabling live orders.'
