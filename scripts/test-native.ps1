# Smoke-test the packaged Windows control plane without requiring a CI GPU.
param([string]$AppDir)
$ErrorActionPreference = 'Stop'
$testDir = Join-Path $env:TEMP ('aias-native-test-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $testDir | Out-Null
try {
  & "$AppDir\runtime\python.exe" -c "import openvino_genai, fastapi, uvicorn; print('Installed inference dependencies ready')"
  if ($LASTEXITCODE -ne 0) { throw 'Installed OpenVINO dependencies are incomplete' }
  @{ device = 'GPU'; name = 'CI inventory fixture' } | ConvertTo-Json | Set-Content "$testDir\openvino.json"
  $env:AIAS_STATE = "$testDir\state"
  $env:AIAS_OUT = "$testDir\out"
  $env:AIAS_WEB = "$AppDir\web"
  $env:AIAS_CATALOG_SCAN = 'off'
  $env:AIAS_LISTEN = '127.0.0.1:11842'
  $env:AIAS_OPENVINO_PROBE = "$testDir\openvino.json"
  $env:AIAS_PYTHON = "$AppDir\runtime\python.exe"
  $env:AIAS_OPENVINO_WORKER = "$AppDir\openvino\worker.py"
  $process = Start-Process "$AppDir\aias-server.exe" -PassThru -RedirectStandardError "$testDir\server.log"
  for ($i=0; $i -lt 30; $i++) {
    try { $health = Invoke-RestMethod http://127.0.0.1:11842/health; break } catch { Start-Sleep 1 }
  }
  if ($health.backend -ne 'go') { throw 'Native health failed' }
  $body = @{username='user'; password='user'} | ConvertTo-Json
  Invoke-RestMethod http://127.0.0.1:11842/api/v1/session -Method Post -ContentType application/json -Body $body -SessionVariable session | Out-Null
  $hardware = Invoke-RestMethod http://127.0.0.1:11842/api/v1/hardware -WebSession $session
  if ($hardware.runtime_ram.total_bytes -le 0 -or $hardware.storage.free_bytes -le 0) { throw 'Windows resource inventory failed' }
  $recipes = Invoke-RestMethod http://127.0.0.1:11842/api/v1/recipes -WebSession $session
  if ($recipes.recipes[0].engine -ne 'openvino') { throw 'Native catalog failed' }
  $page = Invoke-WebRequest http://127.0.0.1:11842/ -UseBasicParsing
  if ($page.Content -notmatch '<title>AI App Store</title>') { throw 'Packaged web app is missing' }
  @{port=11843; domain=''; upstreamPort=11842; state="$testDir\applications"; root="$AppDir\apps"; image=(Get-Content "$AppDir\apps\runtime-image-tag.txt" -Raw).Trim()} | ConvertTo-Json | Set-Content "$testDir\applications.json"
  $gateway = Start-Process "$AppDir\node\node.exe" -ArgumentList @("`"$AppDir\apps\dist\server.js`"", '--config', "`"$testDir\applications.json`"") -PassThru -RedirectStandardError "$testDir\applications.log"
  for ($i=0; $i -lt 20; $i++) {
    try { $apps=Invoke-RestMethod http://127.0.0.1:11843/api/v1/apps -WebSession $session; break } catch { Start-Sleep 1 }
  }
  $expected = @('magicprompt','anime-background') + @((Get-Content "$AppDir\apps\catalog-validated.json" -Raw | ConvertFrom-Json) | ForEach-Object { $_.id })
  if ($apps.applications.Count -ne $expected.Count -or @($expected | Where-Object { $_ -notin $apps.applications.id }).Count) { throw 'Packaged application catalog failed' }
  $launchPage=Invoke-WebRequest http://127.0.0.1:11843/application.html -UseBasicParsing
  if ($launchPage.StatusCode -ne 200) { throw 'Application launch page missing' }
  Write-Host 'Native Windows control plane and web app passed'
} finally {
  if ($gateway -and -not $gateway.HasExited) { Stop-Process -Id $gateway.Id -Force; $gateway.WaitForExit() }
  if ($process -and -not $process.HasExited) { Stop-Process -Id $process.Id -Force; $process.WaitForExit() }
  Remove-Item $testDir -Recurse -Force
}
