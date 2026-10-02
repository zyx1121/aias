param([string]$AppDir = (Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference = 'Stop'
$data = Join-Path $env:ProgramData 'aias'
$env:AIAS_STATE = Join-Path $data 'state'
$env:AIAS_OUT = Join-Path $data 'out'
$env:AIAS_WEB = Join-Path $AppDir 'web'
$env:AIAS_LISTEN = '127.0.0.1:11400'
$env:AIAS_HARDWARE_FILE = Join-Path $data 'hardware.json'
$env:AIAS_OPENVINO_PROBE = Join-Path $data 'openvino.json'
$env:AIAS_OPENVINO_WORKER = Join-Path $AppDir 'openvino\worker.py'
$env:AIAS_PYTHON = Join-Path $AppDir 'runtime\python.exe'
$config = Join-Path $data 'node.json'
if (Test-Path $config) {
  $node = Get-Content -Raw $config | ConvertFrom-Json
  $env:AIAS_PUBLIC_DOMAIN = $node.domain
}
$ErrorActionPreference = 'Continue'
& "$AppDir\aias-server.exe" *> (Join-Path $data 'server.log')
exit $LASTEXITCODE
