#Requires -RunAsAdministrator
param([string]$OutputPath = "$env:ProgramData\aias\hardware.json", [switch]$CopyToWSL)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$cpus = @(Get-CimInstance Win32_Processor)
$os = Get-CimInstance Win32_OperatingSystem
$devices = @(Get-CimInstance Win32_PnPEntity | Where-Object { $_.Status -eq 'OK' -and $_.Name -match '(?i)\bNPU\b|Neural Processing|AI Boost|Ryzen AI|AMD IPU' })
$dataPath = "$env:ProgramData\aias\wsl"
$distro = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object DistributionName -eq 'aias' | Select-Object -First 1
if ($distro.BasePath) { $dataPath = $distro.BasePath -replace '^\\\\\?\\', '' }
$drive = [IO.Path]::GetPathRoot($dataPath).TrimEnd('\')
$inventory = [ordered]@{
  schema_version = 'v1'
  captured_at = [DateTime]::UtcNow.ToString('o')
  os = $os.Caption
  build = $os.Version
  cpu = @{ name = ($cpus.Name -join ', '); cores = [int]($cpus | Measure-Object NumberOfCores -Sum).Sum; threads = [int]($cpus | Measure-Object NumberOfLogicalProcessors -Sum).Sum }
  ram = @{ total_bytes = [long]$os.TotalVisibleMemorySize * 1024; available_bytes = [long]$os.FreePhysicalMemory * 1024 }
  gpu = @(Get-CimInstance Win32_VideoController | ForEach-Object { @{ name = $_.Name; driver = $_.DriverVersion; pnp_id = $_.PNPDeviceID } })
  npu = @($devices | ForEach-Object { @{ name = $_.Name; pnp_id = $_.PNPDeviceID } })
  disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { @{ device = $_.DeviceID; total_bytes = [long]$_.Size; free_bytes = [long]$_.FreeSpace } })
  data_drive = $drive
  data_path = $dataPath
}
$json = $inventory | ConvertTo-Json -Depth 6
[IO.File]::WriteAllText("$OutputPath.tmp", $json, [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath "$OutputPath.tmp" -Destination $OutputPath -Force
if ($CopyToWSL) {
  $source = (& wsl.exe -d aias -u root --exec wslpath -a $OutputPath).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Cannot locate the Windows inventory in WSL.' }
  & wsl.exe -d aias -u root --exec mkdir -p /opt/aias/host
  & wsl.exe -d aias -u root --exec cp $source /opt/aias/host/hardware.json.tmp
  if ($LASTEXITCODE -ne 0) { throw 'Cannot copy the Windows inventory.' }
  & wsl.exe -d aias -u root --exec mv /opt/aias/host/hardware.json.tmp /opt/aias/host/hardware.json
  if ($LASTEXITCODE -ne 0) { throw 'Cannot publish the Windows inventory.' }
}
