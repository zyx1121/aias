#Requires -RunAsAdministrator
<#
  Removes everything install.ps1 created: the aias distro (Docker images,
  models and caches live inside its virtual disk), its scheduled tasks and
  C:\ProgramData\aias. WSL itself and other distros are left alone.
#>
$ErrorActionPreference = 'Continue'
$env:WSL_UTF8 = '1'

$Distro  = 'aias'
$DataDir = Join-Path $env:ProgramData 'aias'

# Exact names only: other tools on a machine may use an aias- prefix.
foreach ($task in 'aias-wsl', 'aias-resume', 'aias-hardware', 'aias-native', 'aias-gateway-repair','aias-applications','aias-applications-wsl') {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
    Write-Host "Removed scheduled task $task"
  }
}

if (Get-Command wsl.exe -ErrorAction SilentlyContinue) {
  $distros = @(& wsl.exe --list --quiet 2>$null | ForEach-Object { $_.Trim() })
  foreach ($owned in @($Distro, 'aias-applications')) {
    if ($distros -contains $owned) {
      & wsl.exe --terminate $owned | Out-Null
      & wsl.exe --unregister $owned
      Write-Host "Removed WSL distro $owned"
    }
  }
}

if (Test-Path $DataDir) {
  Remove-Item $DataDir -Recurse -Force
  Write-Host "Removed $DataDir"
}
exit 0
