$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$vendorRoot = Join-Path $projectRoot 'Web\vendor'
New-Item -ItemType Directory -Force -Path $vendorRoot | Out-Null
$licenseRoot = Join-Path $projectRoot 'Web\licenses'
New-Item -ItemType Directory -Force -Path $licenseRoot | Out-Null

$assets = @{
    (Join-Path $projectRoot 'node_modules\pdfjs-dist\build\pdf.min.mjs') = (Join-Path $vendorRoot 'pdf.min.mjs')
    (Join-Path $projectRoot 'node_modules\pdfjs-dist\build\pdf.worker.min.mjs') = (Join-Path $vendorRoot 'pdf.worker.min.mjs')
    (Join-Path $projectRoot 'node_modules\pdf-lib\dist\pdf-lib.esm.min.js') = (Join-Path $vendorRoot 'pdf-lib.esm.js')
}

foreach ($entry in $assets.GetEnumerator()) {
    if (-not (Test-Path -LiteralPath $entry.Key)) {
        throw "Missing dependency asset: $($entry.Key). Run pnpm install first."
    }

    Copy-Item -LiteralPath $entry.Key -Destination $entry.Value -Force
}

$assetDirectories = @('cmaps', 'standard_fonts', 'wasm')
foreach ($directory in $assetDirectories) {
    $source = Join-Path $projectRoot "node_modules\pdfjs-dist\$directory"
    $destination = Join-Path $vendorRoot $directory
    if (-not (Test-Path -LiteralPath $source)) {
        throw "Missing PDF.js support directory: $source"
    }

    if (Test-Path -LiteralPath $destination) {
        Remove-Item -LiteralPath $destination -Recurse -Force
    }

    Copy-Item -LiteralPath $source -Destination $destination -Recurse -Force
}

Copy-Item -LiteralPath (Join-Path $projectRoot 'node_modules\pdfjs-dist\LICENSE') -Destination (Join-Path $licenseRoot 'PDFJS-APACHE-2.0.txt') -Force
Copy-Item -LiteralPath (Join-Path $projectRoot 'node_modules\pdf-lib\LICENSE.md') -Destination (Join-Path $licenseRoot 'PDF-LIB-MIT.txt') -Force

Write-Host "PDF.js and pdf-lib assets copied to $vendorRoot"
