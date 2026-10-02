#Requires -RunAsAdministrator
param([string]$AppDir = (Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference = 'Stop'
$data = Join-Path $env:ProgramData 'aias'
$python = Join-Path $AppDir 'runtime\python.exe'
if (-not (Test-Path $python) -or -not (Test-Path "$AppDir\aias-server.exe")) { throw 'The native Intel runtime is missing from this MSI.' }
# The parent installer creates and verifies the private data directory.
if (-not (Test-Path $data)) { throw 'Run install.ps1 first.' }
try {
  $health = Invoke-RestMethod http://127.0.0.1:11400/health -TimeoutSec 3
} catch { $health = $null }
if ($health) {
  $body = @{ username = 'user'; password = 'user' } | ConvertTo-Json
  Invoke-RestMethod http://127.0.0.1:11400/api/v1/session -Method Post -ContentType application/json -Body $body -SessionVariable session | Out-Null
  $status = Invoke-RestMethod http://127.0.0.1:11400/api/v1/status -WebSession $session
  if (@($status.jobs | Where-Object state -eq running).Count -or @($status.deployments | Where-Object active_requests -gt 0).Count) { throw 'AIAS is busy. Finish current work before upgrading.' }
}
Write-Host 'Validating OpenVINO access to the Intel GPU'
& $python "$AppDir\openvino\worker.py" probe --output "$data\openvino.json"
if ($LASTEXITCODE -ne 0) { throw 'Intel GPU validation failed.' }
if (Get-ScheduledTask -TaskName 'aias-native' -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName 'aias-native'
  Start-Sleep -Seconds 2
}
$config = @{
  AIAS_STATE = "$data\state"; AIAS_OUT = "$data\out"; AIAS_WEB = "$AppDir\web"
  AIAS_LISTEN = '127.0.0.1:11400'; AIAS_HARDWARE_FILE = "$data\hardware.json"
  AIAS_OPENVINO_PROBE = "$data\openvino.json"; AIAS_OPENVINO_WORKER = "$AppDir\openvino\worker.py"
  AIAS_PYTHON = $python; AIAS_NODE_FILE = "$data\node.json"; AIAS_LOG_FILE = "$data\server.log"
} | ConvertTo-Json
[IO.File]::WriteAllText("$data\service.json", $config, [Text.UTF8Encoding]::new($false))
$action = New-ScheduledTaskAction -Execute "$AppDir\aias-server.exe" -Argument "-config `"$data\service.json`""
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'aias-native' -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings -Force | Out-Null
$inventory = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$AppDir\scripts\inventory.ps1`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$inventorySettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'aias-hardware' -Action $inventory -Trigger $trigger -Principal $principal -Settings $inventorySettings -Force | Out-Null
Start-ScheduledTask -TaskName 'aias-native'
for ($i = 0; $i -lt 30; $i++) {
  try {
    $health = Invoke-RestMethod http://127.0.0.1:11400/health -TimeoutSec 3
  } catch { $health = $null }
  if ($health.backend -eq 'go') {
    & "$AppDir\scripts\install-apps.ps1" -AppDir $AppDir -Distro aias-applications
    Write-Host 'AIAS is ready at http://127.0.0.1:11402'
    return
  }
  Start-Sleep -Seconds 2
}
throw "AIAS did not start. See $data\server.log"
