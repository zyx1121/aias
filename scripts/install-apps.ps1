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
# The MSI carries the CPU application image. An NVIDIA host fetches the CUDA image named in
# runtime-image-cuda.json: parts under 2 GiB on the release, each pinned by SHA-256. Offline, or when
# the download fails, applications run on the CPU image and setup can be run again later.
function Install-CudaImage($spec) {
  if ($spec.image -cnotmatch '^aias-apps:sha-[a-f0-9]{40}$' -or $spec.base -cnotmatch '^https://github\.com/zyx1121/aias/releases/download/v[0-9]+\.[0-9]+\.[0-9]+(-[a-z]+\.[0-9]+)?$' -or @($spec.parts).Count -lt 1) { throw 'Invalid CUDA image manifest.' }
  $ErrorActionPreference = 'Continue'
  & wsl.exe -d $Distro -u root --exec docker image inspect $spec.image *> $null
  $present = $LASTEXITCODE -eq 0
  $ErrorActionPreference = 'Stop'
  if ($present) { return $spec.image }
  $cache = Join-Path $data 'cache\cuda-image'
  New-Item -ItemType Directory -Force $cache | Out-Null
  $files = @()
  foreach ($part in $spec.parts) {
    if ($part.name -cnotmatch '^aias-apps-[a-f0-9]{40}-cuda\.tar\.gz\.part[0-9]{2}$' -or $part.sha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid CUDA image part.' }
    $file = Join-Path $cache $part.name
    # A whole part with the wrong bytes cannot resume: download it again.
    if ((Test-Path $file) -and (Get-Item $file).Length -ge $part.size -and (Get-FileHash $file -Algorithm SHA256).Hash -ne $part.sha256) { Remove-Item $file }
    if (-not (Test-Path $file) -or (Get-FileHash $file -Algorithm SHA256).Hash -ne $part.sha256) {
      Write-Host "Downloading $($part.name) ($([math]::Round($part.size / 1GB, 1)) GB)"
      & curl.exe -fL --retry 5 --retry-all-errors -C - -o $file "$($spec.base)/$($part.name)"
      if ($LASTEXITCODE -ne 0) { throw "Download of $($part.name) failed." }
      if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $part.sha256) { Remove-Item $file; throw "Checksum mismatch for $($part.name)." }
    }
    $files += (Invoke-AppWsl wslpath -a $file).Trim()
  }
  # No double quotes inside: Windows PowerShell 5.1 does not escape them for native commands. The paths have no spaces.
  Invoke-AppWsl bash -c 'set -o pipefail; cat -- $@ | docker load' load @files | Out-Host
  Invoke-AppWsl docker image inspect $spec.image | Out-Null
  foreach ($part in $spec.parts) { Remove-Item (Join-Path $cache $part.name) }
  return $spec.image
}
$image = (Get-Content "$AppDir\apps\runtime-image-tag.txt" -Raw).Trim()
$cuda = "$AppDir\apps\runtime-image-cuda.json"
if ($Distro -eq 'aias' -and (Test-Path $cuda)) {
  try { $image = Install-CudaImage (Get-Content $cuda -Raw | ConvertFrom-Json) }
  catch { Write-Warning "The CUDA application image is not installed ($($_.Exception.Message)). Applications run on CPU until setup runs again." }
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
