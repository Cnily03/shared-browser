param([string]$OutputDirectory = "dist")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root $OutputDirectory
$manifest = Get-Content (Join-Path $root "manifest.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$zip = Join-Path $output "shared-browser-$($manifest.version).zip"
New-Item -ItemType Directory -Force -Path $output | Out-Null
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path (Join-Path $root "manifest.json"), (Join-Path $root "src") -DestinationPath $zip
Write-Host "Created $zip"
