$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$stamp = Get-Date -Format "yyyy-MM-dd_HHmm"
$zipPath = Join-Path $root "prakash-market-pulse-updated-$stamp.zip"
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }

$includeDirs = @(".lovable", "artifacts", "drizzle", "public", "src", "supabase")
$includeFiles = @(
  ".env.example", ".gitignore", ".prettierignore", ".prettierrc",
  "AGENTS.md", "bun.lock", "bunfig.toml", "components.json",
  "DATABASE_MIGRATION_GUIDE.md", "drizzle.config.ts", "eslint.config.js",
  "GITHUB_LOVABLE_UPDATE_GUIDE.md", "IMPLEMENTATION_TEST_REPORT.md",
  "make-zip.ps1", "package.json", "prakash_market_pulse_complete_migration.sql",
  "QUICK_START.md", "README.md", "roadmap.md", "tsconfig.json",
  "vite.config.ts", "vitest.config.ts"
)
$excludeDirNames = @("node_modules", ".git", ".output", ".wrangler", ".tanstack", ".cloud-attachments")
$excludeExt = @(".zip")

$files = New-Object System.Collections.Generic.List[string]
foreach ($f in $includeFiles) {
  $p = Join-Path $root $f
  if (Test-Path -LiteralPath $p -PathType Leaf) { $files.Add($p) }
}
foreach ($d in $includeDirs) {
  $dir = Join-Path $root $d
  if (-not (Test-Path -LiteralPath $dir)) { continue }
  Get-ChildItem -LiteralPath $dir -Recurse -File -Force | ForEach-Object {
    $rel = $_.FullName.Substring($root.Length + 1)
    $parts = $rel -split '[\\/]'
    $skip = $false
    foreach ($part in $parts) { if ($excludeDirNames -contains $part) { $skip = $true; break } }
    if ($skip) { return }
    if ($excludeExt -contains $_.Extension.ToLowerInvariant()) { return }
    $files.Add($_.FullName)
  }
}

$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($file in $files) {
    $rel = ($file.Substring($root.Length + 1)) -replace '\\', '/'
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $zip, $file, $rel, [System.IO.Compression.CompressionLevel]::Optimal
    ) | Out-Null
  }
} finally {
  $zip.Dispose()
}
Write-Output $zipPath
