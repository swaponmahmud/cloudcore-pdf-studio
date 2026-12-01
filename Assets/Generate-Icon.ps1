$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$assetRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$iconPath = Join-Path $assetRoot 'CloudCorePdfStudio.ico'
$pngPath = Join-Path $assetRoot 'CloudCorePdfStudio.png'
$webIconPath = Join-Path (Split-Path -Parent $assetRoot) 'Web\brand-icon.png'

function New-RoundedPath([float] $x, [float] $y, [float] $width, [float] $height, [float] $radius) {
    $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $diameter = $radius * 2
    $path.AddArc($x, $y, $diameter, $diameter, 180, 90)
    $path.AddArc($x + $width - $diameter, $y, $diameter, $diameter, 270, 90)
    $path.AddArc($x + $width - $diameter, $y + $height - $diameter, $diameter, $diameter, 0, 90)
    $path.AddArc($x, $y + $height - $diameter, $diameter, $diameter, 90, 90)
    $path.CloseFigure()
    return $path
}

function New-SolidBrush([string] $hex) {
    return [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($hex))
}

function New-GradientBrush([System.Drawing.RectangleF] $bounds, [string] $start, [string] $end, [float] $angle) {
    return [System.Drawing.Drawing2D.LinearGradientBrush]::new(
        $bounds,
        [System.Drawing.ColorTranslator]::FromHtml($start),
        [System.Drawing.ColorTranslator]::FromHtml($end),
        $angle)
}

function New-ProductBitmap([int] $size) {
    # Draw on a stable 256-unit grid and oversample shell sizes for clean edges.
    $artSize = [Math]::Max(256, $size)
    $surface = [System.Drawing.Bitmap]::new($artSize, $artSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($surface)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.Clear([System.Drawing.Color]::Transparent)
    $graphics.ScaleTransform($artSize / 256.0, $artSize / 256.0)

    $tile = New-RoundedPath 8 8 240 240 55
    $tileBrush = New-GradientBrush ([System.Drawing.RectangleF]::new(8, 8, 240, 240)) '#3679EE' '#111C4A' 58
    $tileEdge = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(88, 170, 203, 255), 2)
    $graphics.FillPath($tileBrush, $tile)
    $graphics.DrawPath($tileEdge, $tile)

    # A second sheet provides separation against the blue tile.
    $backSheet = New-RoundedPath 47 55 119 166 15
    $backBrush = New-GradientBrush ([System.Drawing.RectangleF]::new(47, 55, 119, 166)) '#87B0FF' '#5481D5' 85
    $graphics.FillPath($backBrush, $backSheet)

    $sheet = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $sheet.AddBezier(58, 54, 58, 44, 64, 38, 74, 38)
    $sheet.AddLine(74, 38, 140, 38)
    $sheet.AddLine(140, 38, 185, 83)
    $sheet.AddLine(185, 83, 185, 195)
    $sheet.AddBezier(185, 195, 185, 205, 179, 211, 169, 211)
    $sheet.AddLine(169, 211, 74, 211)
    $sheet.AddBezier(74, 211, 64, 211, 58, 205, 58, 195)
    $sheet.CloseFigure()

    $shadowBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(70, 7, 21, 62))
    $shadowTransform = $graphics.Save()
    $graphics.TranslateTransform(5, 7)
    $graphics.FillPath($shadowBrush, $sheet)
    $graphics.Restore($shadowTransform)

    $sheetBrush = New-GradientBrush ([System.Drawing.RectangleF]::new(58, 38, 127, 173)) '#FFFFFF' '#D7E6FF' 70
    $graphics.FillPath($sheetBrush, $sheet)

    $fold = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $fold.AddLine(140, 38, 185, 83)
    $fold.AddLine(185, 83, 151, 83)
    $fold.AddBezier(151, 83, 145, 83, 140, 78, 140, 72)
    $fold.CloseFigure()
    $foldBrush = New-GradientBrush ([System.Drawing.RectangleF]::new(140, 38, 45, 45)) '#EEF5FF' '#A5C1F4' 95
    $graphics.FillPath($foldBrush, $fold)

    $linePen = [System.Drawing.Pen]::new([System.Drawing.ColorTranslator]::FromHtml('#91ADDA'), 10)
    $linePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $linePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    if ($size -ge 48) {
        $label = [System.Drawing.Drawing2D.GraphicsPath]::new()
        $font = [System.Drawing.FontFamily]::new('Segoe UI')
        $label.AddString('PDF', $font, [int][System.Drawing.FontStyle]::Bold, 32, [System.Drawing.PointF]::new(77, 94), [System.Drawing.StringFormat]::GenericTypographic)
        $labelBrush = New-SolidBrush '#244C98'
        $graphics.FillPath($labelBrush, $label)
        $labelBrush.Dispose()
        $label.Dispose()
        $font.Dispose()
        $graphics.DrawLine($linePen, 84, 147, 153, 147)
        $graphics.DrawLine($linePen, 84, 168, 131, 168)
    } else {
        $graphics.DrawLine($linePen, 84, 110, 155, 110)
        $graphics.DrawLine($linePen, 84, 136, 147, 136)
        $graphics.DrawLine($linePen, 84, 162, 128, 162)
    }

    # Draw the pencil horizontally in its own coordinates, then angle it over the page.
    $pencilTransform = $graphics.Save()
    $graphics.TranslateTransform(130, 217)
    $graphics.RotateTransform(-47)

    $pencil = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $pencil.AddLine(3, 0, 31, -16)
    $pencil.AddLine(31, -16, 118, -16)
    $pencil.AddBezier(118, -16, 137, -16, 137, 16, 118, 16)
    $pencil.AddLine(118, 16, 31, 16)
    $pencil.CloseFigure()

    $pencilOutline = [System.Drawing.Pen]::new([System.Drawing.ColorTranslator]::FromHtml('#172D62'), 8)
    $pencilOutline.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $pencilBrush = New-GradientBrush ([System.Drawing.RectangleF]::new(4, -16, 128, 32)) '#FFE6A0' '#FF9F4F' 90
    $graphics.DrawPath($pencilOutline, $pencil)
    $graphics.FillPath($pencilBrush, $pencil)

    $pencilTip = [System.Drawing.PointF[]] @(
        [System.Drawing.PointF]::new(3, 0),
        [System.Drawing.PointF]::new(31, -16),
        [System.Drawing.PointF]::new(31, 16))
    $tipBrush = New-SolidBrush '#FFF1CF'
    $graphics.FillPolygon($tipBrush, $pencilTip)

    $pencilLead = [System.Drawing.PointF[]] @(
        [System.Drawing.PointF]::new(3, 0),
        [System.Drawing.PointF]::new(14, -6.3),
        [System.Drawing.PointF]::new(14, 6.3))
    $leadBrush = New-SolidBrush '#263B67'
    $graphics.FillPolygon($leadBrush, $pencilLead)

    $bandBrush = New-SolidBrush '#C16D38'
    $graphics.FillRectangle($bandBrush, 104, -16, 5, 32)
    $graphics.Restore($pencilTransform)

    $bandBrush.Dispose()
    $leadBrush.Dispose()
    $tipBrush.Dispose()
    $pencilBrush.Dispose()
    $pencilOutline.Dispose()
    $pencil.Dispose()
    $linePen.Dispose()
    $foldBrush.Dispose()
    $fold.Dispose()
    $sheetBrush.Dispose()
    $shadowBrush.Dispose()
    $sheet.Dispose()
    $backBrush.Dispose()
    $backSheet.Dispose()
    $tileEdge.Dispose()
    $tileBrush.Dispose()
    $tile.Dispose()
    $graphics.Dispose()

    if ($size -eq $artSize) { return $surface }

    $bitmap = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $reduction = [System.Drawing.Graphics]::FromImage($bitmap)
    $reduction.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $reduction.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
    $reduction.DrawImage($surface, 0, 0, $size, $size)
    $reduction.Dispose()
    $surface.Dispose()
    return $bitmap
}

$preview = New-ProductBitmap 512
$preview.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
$preview.Dispose()

$webIcon = New-ProductBitmap 96
$webIcon.Save($webIconPath, [System.Drawing.Imaging.ImageFormat]::Png)
$webIcon.Dispose()

$sizes = @(16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
$images = foreach ($size in $sizes) {
    $bitmap = New-ProductBitmap $size
    $stream = [System.IO.MemoryStream]::new()
    $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    $bitmap.Dispose()
    [PSCustomObject]@{ Size = $size; Bytes = $stream.ToArray() }
    $stream.Dispose()
}

$file = [System.IO.File]::Create($iconPath)
$writer = [System.IO.BinaryWriter]::new($file)
$writer.Write([uint16] 0)
$writer.Write([uint16] 1)
$writer.Write([uint16] $images.Count)
$offset = 6 + (16 * $images.Count)
foreach ($image in $images) {
    $writer.Write([byte] $(if ($image.Size -ge 256) { 0 } else { $image.Size }))
    $writer.Write([byte] $(if ($image.Size -ge 256) { 0 } else { $image.Size }))
    $writer.Write([byte] 0)
    $writer.Write([byte] 0)
    $writer.Write([uint16] 1)
    $writer.Write([uint16] 32)
    $writer.Write([uint32] $image.Bytes.Length)
    $writer.Write([uint32] $offset)
    $offset += $image.Bytes.Length
}
foreach ($image in $images) {
    $writer.Write($image.Bytes)
}
$writer.Dispose()
$file.Dispose()

Write-Output "Generated $iconPath, $pngPath and $webIconPath"
