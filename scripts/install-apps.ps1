#Requires -RunAsAdministrator
param([string]$AppDir = (Split-Path $PSScriptRoot -Parent), [string]$Distro = 'aias')
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$data = Join-Path $env:ProgramData 'aias'
$node = Join-Path $AppDir 'node\node.exe'
if ((Get-AuthenticodeSignature $node).Status -ne 'Valid') { throw 'The packaged Node.js signature is not trusted.' }
function Invoke-AppWsl {
  $ErrorActionPreference = 'Continue'
  & wsl.exe -d $Distro -u root --exec @args
  if ($LASTEXITCODE -ne 0) { throw 'Application container environment setup failed.' }
}
$distros = @(& wsl.exe --list --quiet 2>$null | ForEach-Object { $_.Trim() })
if ($Distro -eq 'aias-applications') {
  $running = @(& wsl.exe --list --running --quiet 2>$null | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -ne $Distro })
  foreach ($other in $running) {
    $ErrorActionPreference = 'Continue'
    & wsl.exe -d $other -u root --exec pgrep -x dockerd *> $null
    $dockerRunning = $LASTEXITCODE -eq 0
    $ErrorActionPreference = 'Stop'
    if ($dockerRunning) { throw "Docker is already running in '$other'. Configure one application Docker host before continuing." }
  }
  if ($distros -notcontains $Distro) {
    $cache = Join-Path $data 'cache'
    New-Item -ItemType Directory -Force $cache | Out-Null
    $base = 'https://cloud-images.ubuntu.com/wsl/releases/24.04/current'
    $file = 'ubuntu-noble-wsl-amd64-24.04lts.rootfs.tar.gz'
    $line = & curl.exe -fsSL "$base/SHA256SUMS" | Where-Object { $_ -like "*$file" } | Select-Object -First 1
    if (-not $line) { throw 'Missing Ubuntu rootfs checksum.' }
    $want = ($line -split '\s+')[0]
    if (-not (Test-Path "$cache\$file") -or (Get-FileHash "$cache\$file" -Algorithm SHA256).Hash -ne $want) {
      & curl.exe -fL --retry 3 -o "$cache\$file" "$base/$file"
      if ($LASTEXITCODE -ne 0 -or (Get-FileHash "$cache\$file" -Algorithm SHA256).Hash -ne $want) { throw 'Ubuntu rootfs checksum mismatch.' }
    }
    $ErrorActionPreference = 'Continue'
    & wsl.exe --import $Distro "$data\apps-wsl" "$cache\$file" --version 2
    $imported = $LASTEXITCODE -eq 0
    $ErrorActionPreference = 'Stop'
    if (-not $imported) { throw 'Application WSL import failed.' }
    $src = (Invoke-AppWsl wslpath -a $AppDir).Trim()
    Invoke-AppWsl cp "$src/wsl/wsl.conf" /etc/wsl.conf
    & wsl.exe --terminate $Distro | Out-Null
  }
  $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  $keep = New-ScheduledTaskAction -Execute 'wsl.exe' -Argument '-d aias-applications -u root --exec sleep infinity'
  Register-ScheduledTask 'aias-applications-wsl' -Action $keep -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask 'aias-applications-wsl'
  $src = (Invoke-AppWsl wslpath -a $AppDir).Trim()
  Invoke-AppWsl bash "$src/apps/wsl-bootstrap.sh"
} elseif ($distros -notcontains $Distro) { throw 'Provision the NVIDIA runtime before the application gateway.' }
$domain = ''
if (Test-Path "$data\node.json") { $domain = (Get-Content "$data\node.json" -Raw | ConvertFrom-Json).domain }
$state = Join-Path $data 'applications'
New-Item -ItemType Directory -Force $state | Out-Null
# The MSI carries the CPU application image. An NVIDIA host downloads the CUDA image (install-gpu-image.ps1).
# Offline, or when the download fails, applications run on the CPU image until that script runs again.
$image = (Get-Content "$AppDir\apps\runtime-image-tag.txt" -Raw).Trim()
if ($Distro -eq 'aias' -and (Test-Path "$AppDir\apps\runtime-image-cuda.json")) {
  try { $image = & "$AppDir\scripts\install-gpu-image.ps1" -AppDir $AppDir -Distro $Distro | Select-Object -Last 1 }
  catch {
    Write-Warning "The GPU application image is not installed: $($_.Exception.Message)"
    Write-Warning 'Applications run on CPU for now. To give them the GPU later, run these 2 commands as administrator:'
    Write-Warning "powershell -NoProfile -ExecutionPolicy Bypass -File `"$AppDir\scripts\install-gpu-image.ps1`""
    Write-Warning "powershell -NoProfile -ExecutionPolicy Bypass -File `"$AppDir\scripts\install-apps.ps1`" -Distro aias"
  }
}
# Keep settings added by hand (writer, model, gpu); setup owns only the keys below.
$file = "$data\applications.json"
$config = [pscustomobject]@{}
if (Test-Path $file) { Copy-Item $file "$file.bak" -Force; $config = Get-Content $file -Raw | ConvertFrom-Json }
$owned = [ordered]@{port=11402; domain=$domain; upstreamPort=11400; state=$state; root="$AppDir\apps"; distro=$Distro; image=$image}
foreach ($key in $owned.Keys) { $config | Add-Member -NotePropertyName $key -NotePropertyValue $owned[$key] -Force }
[IO.File]::WriteAllText($file, ($config | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
if (Get-ScheduledTask 'aias-applications' -ErrorAction SilentlyContinue) { Stop-ScheduledTask 'aias-applications'; Start-Sleep 3 }
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$AppDir\apps\dist\server.js`" --config `"$data\applications.json`"" -WorkingDirectory "$AppDir\apps"
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask 'aias-applications' -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask 'aias-applications'
for ($i=0; $i -lt 20; $i++) {
  try { $health=Invoke-RestMethod http://127.0.0.1:11402/health -TimeoutSec 3; if ($health.backend -eq 'go') { return } } catch {}
  Start-Sleep 1
}
throw 'Application gateway did not start.'
