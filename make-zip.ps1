$ErrorActionPreference = "Stop"
$root = Get-Location
$stage = Join-Path $env:TEMP "pmp-zip-stage"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path $stage | Out-Null

$excludeDirs = @("node_modules", ".git", ".output", ".wrangler", ".cloud-attachments", ".tanstack", "dist")
Get-ChildItem -Force $root | Where-Object {
  $name = $_.Name
  if ($excludeDirs -contains $name) { return $false }
  if ($name -like "*.zip") { return $false }
  return $true
} | ForEach-Object {
  Copy-Item -Recurse -Force $_.FullName (Join-Path $stage $_.Name)
}

# Drop nested old zips inside artifacts
Get-ChildItem -Recurse -Force $stage -Filter "*.zip" | Remove-Item -Force

$out = Join-Path $root "prakash-market-pulse-updated-2026-12-24_1500.zip"
if (Test-Path $out) { Remove-Item -Force $out }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $out -Force
Remove-Item -Recurse -Force $stage
Write-Output "Created $out"
