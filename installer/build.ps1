param([string]$Version = '0.3.0-dev.1', [string]$MsiVersion = '0.3.1', [string]$Wix = 'wix', [string]$Payload = "$PSScriptRoot\payload")
$ErrorActionPreference = 'Stop'
$Payload = (Resolve-Path $Payload).Path
if (-not (Test-Path "$Payload\AIAS.exe") -or -not (Test-Path "$Payload\server-image.tar.gz")) { throw 'Build the Linux image and Windows launcher on the development VM first.' }
Copy-Item "$Payload\AIAS.exe" "$Payload\AIAS-Setup.exe" -Force
$out = Join-Path $PSScriptRoot 'Output'
New-Item -ItemType Directory -Force $out | Out-Null
$ns = 'http://wixtoolset.org/schemas/v4/wxs'
$xml = New-Object Xml.XmlDocument
$wixRoot = $xml.CreateElement('Wix', $ns); $xml.AppendChild($wixRoot) | Out-Null
$fragment = $xml.CreateElement('Fragment', $ns); $wixRoot.AppendChild($fragment) | Out-Null
$directory = $xml.CreateElement('DirectoryRef', $ns); $directory.SetAttribute('Id', 'INSTALLFOLDER'); $fragment.AppendChild($directory) | Out-Null
$group = $xml.CreateElement('ComponentGroup', $ns); $group.SetAttribute('Id', 'Payload'); $fragment.AppendChild($group) | Out-Null
$directories = @{ '' = $directory }
function New-Id([string]$value) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return 'P' + ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($value))).Replace('-', '').Substring(0, 30)) } finally { $sha.Dispose() }
}
foreach ($file in Get-ChildItem $Payload -File -Recurse | Sort-Object FullName) {
  $relative = $file.FullName.Substring($Payload.Length + 1)
  $parent = ''
  $parts = $relative.Split('\')
  for ($i = 0; $i -lt $parts.Length - 1; $i++) {
    $path = if ($parent) { "$parent\$($parts[$i])" } else { $parts[$i] }
    if (-not $directories.ContainsKey($path)) {
      $node = $xml.CreateElement('Directory', $ns); $node.SetAttribute('Id', (New-Id "dir/$path")); $node.SetAttribute('Name', $parts[$i]); $directories[$parent].AppendChild($node) | Out-Null; $directories[$path] = $node
    }
    $parent = $path
  }
  $id = New-Id $relative
  $component = $xml.CreateElement('Component', $ns); $component.SetAttribute('Id', $id); $component.SetAttribute('Guid', '*'); $directories[$parent].AppendChild($component) | Out-Null
  $node = $xml.CreateElement('File', $ns); $node.SetAttribute('Id', "F$id"); $node.SetAttribute('Source', $file.FullName); $node.SetAttribute('KeyPath', 'yes')
  if ($relative -eq 'AIAS-Setup.exe') { $node.SetAttribute('Id', 'SetupLauncher') }
  if ($relative -eq 'AIAS.exe') {
    $shortcut = $xml.CreateElement('Shortcut', $ns); $shortcut.SetAttribute('Id', 'StartMenuAIAS'); $shortcut.SetAttribute('Directory', 'ProgramMenuFolder'); $shortcut.SetAttribute('Name', 'AIAS'); $shortcut.SetAttribute('Advertise', 'yes'); $shortcut.SetAttribute('WorkingDirectory', 'INSTALLFOLDER'); $node.AppendChild($shortcut) | Out-Null
  }
  $component.AppendChild($node) | Out-Null
  $ref = $xml.CreateElement('ComponentRef', $ns); $ref.SetAttribute('Id', $id); $group.AppendChild($ref) | Out-Null
}
$xml.Save("$out\Payload.wxs")
& $Wix extension add WixToolset.UI.wixext/6.0.2 WixToolset.Util.wixext/6.0.2
if ($LASTEXITCODE -ne 0) { throw 'WiX extension installation failed.' }
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  & $Wix build installer/Package.wxs "$out\Payload.wxs" -arch x64 -d "MsiVersion=$MsiVersion" -d "ReleaseVersion=$Version" -ext WixToolset.UI.wixext -ext WixToolset.Util.wixext -o "$out\aias-$Version-x64.msi"
  if ($LASTEXITCODE -ne 0) { throw 'MSI build failed.' }
  Get-FileHash "$out\aias-$Version-x64.msi" -Algorithm SHA256
} finally { Pop-Location }
