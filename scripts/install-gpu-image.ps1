#Requires -RunAsAdministrator
# Download the CUDA application image for an NVIDIA host and load it into Docker in the WSL distro.
# The MSI carries only the CPU image: a file in an MSI cabinet must stay under 2 GB, and the CUDA image
# is about 4.5 GB compressed. apps\runtime-image-cuda.json names the image and its release parts, each
# under 2 GiB and pinned by SHA-256. A download that stops resumes on the next run.
# Prints the image tag on success. Run it again by hand after setup when the PC was offline:
#   powershell -NoProfile -ExecutionPolicy Bypass -File "<AIAS Store>\scripts\install-gpu-image.ps1"
param(
  [string]$AppDir = (Split-Path $PSScriptRoot -Parent),
  [string]$Distro = 'aias',
  # Not under aias\cache: install.ps1 empties that on every run, and these parts must survive for a resume.
  [string]$Cache = (Join-Path $env:ProgramData 'aias\downloads\cuda-image')
)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
function Invoke-AppWsl {
  $ErrorActionPreference = 'Continue'
  & wsl.exe -d $Distro -u root --exec @args
  if ($LASTEXITCODE -ne 0) { throw "wsl $($args[0]) exited $LASTEXITCODE" }
}
$spec = Get-Content (Join-Path $AppDir 'apps\runtime-image-cuda.json') -Raw | ConvertFrom-Json
if ($spec.image -cnotmatch '^aias-apps:sha-[a-f0-9]{40}$' -or $spec.base -cnotmatch '^https://github\.com/zyx1121/aias/releases/download/v[0-9]+\.[0-9]+\.[0-9]+(-[a-z]+\.[0-9]+)?$' -or @($spec.parts).Count -lt 1) { throw 'Invalid CUDA image manifest.' }
foreach ($part in $spec.parts) {
  if ($part.name -cnotmatch '^aias-apps-[a-f0-9]{40}-cuda\.tar\.gz\.part[0-9]{2}$' -or $part.sha256 -cnotmatch '^[a-f0-9]{64}$' -or -not ($part.size -gt 0)) { throw 'Invalid CUDA image part.' }
}
$ErrorActionPreference = 'Continue'
& wsl.exe -d $Distro -u root --exec docker image inspect $spec.image *> $null
$present = $LASTEXITCODE -eq 0
$ErrorActionPreference = 'Stop'
# Parts are only needed until the image is loaded. A part that cannot be deleted now is deleted on the next run.
function Remove-Parts { foreach ($part in $spec.parts) { Remove-Item (Join-Path $Cache $part.name) -ErrorAction SilentlyContinue } }
if ($present) { Remove-Parts; Write-Host "The GPU application image $($spec.image) is already installed."; Write-Output $spec.image; return }

$total = ($spec.parts | Measure-Object -Property size -Sum).Sum
$release = $spec.base -replace '/releases/download/', '/releases/tag/'
New-Item -ItemType Directory -Force $Cache | Out-Null
$drive = Get-PSDrive ((Resolve-Path $Cache).Path.Substring(0, 1))
# The parts, plus the unpacked image in the distro's disk, about 3 times the download.
if ($drive.Free -lt 4 * $total) { throw "Not enough disk space: the GPU application image needs about $([math]::Ceiling(4 * $total / 1GB)) GB free on $($drive.Name):." }
Write-Host "Downloading the GPU application image: $(@($spec.parts).Count) parts, $([math]::Round($total / 1GB, 1)) GB."
$files = @()
$index = 0
foreach ($part in $spec.parts) {
  $index++
  $file = Join-Path $Cache $part.name
  # A whole part with the wrong bytes cannot resume: download it again.
  if ((Test-Path $file) -and (Get-Item $file).Length -ge $part.size -and (Get-FileHash $file -Algorithm SHA256).Hash -ne $part.sha256) { Remove-Item $file }
  if ((Test-Path $file) -and (Get-FileHash $file -Algorithm SHA256).Hash -eq $part.sha256) {
    Write-Host "Part $index of $(@($spec.parts).Count) is already downloaded and checked."
  } else {
    Write-Host "Part $index of $(@($spec.parts).Count): $($part.name), $([math]::Round($part.size / 1GB, 2)) GB"
    & curl.exe -fL --progress-bar --retry 5 --retry-all-errors --retry-delay 5 --connect-timeout 20 -C - -o $file "$($spec.base)/$($part.name)"
    $code = $LASTEXITCODE
    if ($code -ne 0) {
      throw "Download of part $index stopped (curl exit $code). Check the network and run this script again: it resumes. Offline, download the parts from $release on another PC and copy them to $Cache first."
    }
    if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $part.sha256) { Remove-Item $file; throw "Part $index does not match its SHA-256 and was deleted. Run this script again to download it." }
    Write-Host "Part $index checked (SHA-256 $($part.sha256.Substring(0, 12)))."
  }
  $files += (Invoke-AppWsl wslpath -a $file).Trim()
}
Write-Host 'Loading the GPU application image into Docker.'
# No double quotes inside: Windows PowerShell 5.1 does not escape them for native commands. The paths have no spaces.
Invoke-AppWsl bash -c 'set -o pipefail; cat -- $@ | docker load' load @files | Out-Host
Invoke-AppWsl docker image inspect $spec.image | Out-Null
Remove-Parts
Write-Host "The GPU application image $($spec.image) is installed."
Write-Output $spec.image
