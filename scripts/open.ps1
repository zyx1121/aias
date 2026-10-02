#Requires -RunAsAdministrator
param([string]$AppDir = (Split-Path $PSScriptRoot -Parent), [switch]$Setup, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
try {
  $ready = $false
  try { $health = Invoke-RestMethod 'http://127.0.0.1:11402/health' -TimeoutSec 3; $ready = $health.backend -eq 'go' } catch {}
  if ($Setup -or -not $ready) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$AppDir\scripts\install.ps1" -AppDir $AppDir
    if ($LASTEXITCODE -eq 3010) { Write-Host 'Restart Windows to continue setup. AIAS will resume at sign-in.'; exit 3010 }
    if ($LASTEXITCODE -ne 0) { throw "Setup did not finish. See $env:ProgramData\aias\install.log" }
  }
  if (-not $NoBrowser) {
    Start-Process "http://127.0.0.1:11402/"
  }
} catch {
  Write-Host $_ -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}
