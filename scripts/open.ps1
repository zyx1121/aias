#Requires -RunAsAdministrator
param([string]$AppDir = (Split-Path $PSScriptRoot -Parent), [switch]$Setup, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
try {
  $ready = $false
  try { $health = Invoke-RestMethod 'http://127.0.0.1:11400/health' -TimeoutSec 3; $ready = $health.backend -eq 'go' } catch {}
  if ($Setup -or -not $ready) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$AppDir\scripts\install.ps1" -AppDir $AppDir
    if ($LASTEXITCODE -eq 3010) { Write-Host 'Restart Windows to continue setup. AIAS will resume at sign-in.'; exit 3010 }
    if ($LASTEXITCODE -ne 0) { throw "Setup did not finish. See $env:ProgramData\aias\install.log" }
  }
  if (-not $NoBrowser) {
    $key = (& wsl.exe -d aias -u root --exec docker compose -f /opt/aias/compose.yaml exec -T mcp cat /state/admin-key).Trim()
    if ($LASTEXITCODE -ne 0 -or $key.Length -lt 32) { throw 'The administrator key could not be read.' }
    Start-Process "http://127.0.0.1:11400/#setup=$key"
    $key = $null
  }
} catch {
  Write-Host $_ -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}
