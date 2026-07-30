param(
  [string]$ChromePath = "",
  [string]$KeyPath = "shared-browser.pem",
  [string]$OutputDirectory = "dist"
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$output = [IO.Path]::GetFullPath((Join-Path $root $OutputDirectory))
$staging = Join-Path $output "extension"
$profile = Join-Path $output "chrome-pack-profile"
$key = [IO.Path]::GetFullPath((Join-Path $root $KeyPath))

if (-not $ChromePath) {
  $candidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )
  $ChromePath = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $ChromePath -or -not (Test-Path -LiteralPath $ChromePath)) {
  throw "Chrome was not found. Use -ChromePath to specify chrome.exe."
}

New-Item -ItemType Directory -Force -Path $output | Out-Null
if (Test-Path -LiteralPath $staging) {
  $resolved = [IO.Path]::GetFullPath($staging)
  if (-not $resolved.StartsWith($output + [IO.Path]::DirectorySeparatorChar)) { throw "Refusing to clean a path outside the output directory." }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
New-Item -ItemType Directory -Path $staging | Out-Null
Copy-Item -LiteralPath (Join-Path $root "manifest.json") -Destination $staging
Copy-Item -LiteralPath (Join-Path $root "src") -Destination $staging -Recurse

$generatedCrx = "$staging.crx"
$generatedPem = "$staging.pem"
if (Test-Path -LiteralPath $generatedCrx) { Remove-Item -LiteralPath $generatedCrx -Force }
if (Test-Path -LiteralPath $generatedPem) { Remove-Item -LiteralPath $generatedPem -Force }
$arguments = @("--headless", "--disable-gpu", "--no-first-run", "--user-data-dir=$profile", "--pack-extension=$staging")
if (Test-Path -LiteralPath $key) { $arguments += "--pack-extension-key=$key" }
$process = Start-Process -FilePath $ChromePath -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden
if ($process.ExitCode -ne 0) { throw "Chrome packaging failed with exit code $($process.ExitCode)." }

if (-not (Test-Path -LiteralPath $generatedCrx)) { throw "Chrome did not create a CRX file." }
if (Test-Path -LiteralPath $generatedPem) { Move-Item -LiteralPath $generatedPem -Destination $key -Force }
$manifest = Get-Content (Join-Path $root "manifest.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$release = Join-Path $output "shared-browser-$($manifest.version).crx"
Move-Item -LiteralPath $generatedCrx -Destination $release -Force
Write-Host "Created $release"
Write-Host "Signing key: $key. Back it up; later versions must use the same key."
