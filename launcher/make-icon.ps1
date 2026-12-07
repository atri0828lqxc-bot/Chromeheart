# Generate ChromeHeart.ico (16/32/48 BMP entries + 256 PNG entry)
# Design: blue rounded square + white SiO2 tetrahedron (same as MakeIcon in AstrWebApp.cs)
Add-Type -AssemblyName System.Drawing

function Render([int]$size) {
    $s = $size / 32.0
    $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

    $r = 8 * $s; $d = 2 * $r
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $d, $d, 180, 90)
    $path.AddArc($size - $d, 0, $d, $d, 270, 90)
    $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
    $path.AddArc(0, $size - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    $bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 91, 140, 255))
    $g.FillPath($bg, $path)
    $path.Dispose()

    $p1 = New-Object System.Drawing.PointF([single](14 * $s), [single](4 * $s))
    $p2 = New-Object System.Drawing.PointF([single](4 * $s), [single](24 * $s))
    $p3 = New-Object System.Drawing.PointF([single](25 * $s), [single](28 * $s))
    $p4 = New-Object System.Drawing.PointF([single](27 * $s), [single](12 * $s))
    $ps = New-Object System.Drawing.PointF([single](18 * $s), [single](17 * $s))
    $white = [System.Drawing.Color]::White

    $pen = New-Object System.Drawing.Pen($white, [single](1.5 * $s))
    $g.DrawLine($pen, $p1, $p2); $g.DrawLine($pen, $p1, $p3); $g.DrawLine($pen, $p1, $p4)
    $g.DrawLine($pen, $p2, $p3); $g.DrawLine($pen, $p3, $p4)
    $pen.Dispose()
    $dash = New-Object System.Drawing.Pen($white, [single](1.3 * $s))
    $dash.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
    $g.DrawLine($dash, $p2, $p4)
    $dash.Dispose()

    $wb = New-Object System.Drawing.SolidBrush($white)
    $ro = 2 * $s; $rs = 3 * $s
    foreach ($p in @($p1, $p2, $p3, $p4)) { $g.FillEllipse($wb, $p.X - $ro, $p.Y - $ro, 2 * $ro, 2 * $ro) }
    $g.FillEllipse($wb, $ps.X - $rs, $ps.Y - $rs, 2 * $rs, 2 * $rs)
    $wb.Dispose()
    $g.Dispose()
    return $bmp
}

function Get-BmpEntryBytes($bmp) {
    $w = $bmp.Width; $h = $bmp.Height
    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)
    $bw.Write([int32]40); $bw.Write([int32]$w); $bw.Write([int32]($h * 2))
    $bw.Write([int16]1); $bw.Write([int16]32); $bw.Write([int32]0)
    $bw.Write([int32]0); $bw.Write([int32]0); $bw.Write([int32]0); $bw.Write([int32]0)
    for ($y = $h - 1; $y -ge 0; $y--) {
        for ($x = 0; $x -lt $w; $x++) {
            $c = $bmp.GetPixel($x, $y)
            $bw.Write([byte]$c.B); $bw.Write([byte]$c.G); $bw.Write([byte]$c.R); $bw.Write([byte]$c.A)
        }
    }
    $rowBytes = [int]([Math]::Ceiling($w / 8.0) / 4.0) * 4
    $bw.Write((New-Object byte[] ($rowBytes * $h)))
    $bw.Flush(); $b = $ms.ToArray(); $ms.Dispose(); return ,$b
}

function Get-PngEntryBytes($bmp) {
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $b = $ms.ToArray(); $ms.Dispose(); return ,$b
}

$sizes = @(16, 32, 48, 256)
$datas = @()
foreach ($sz in $sizes) {
    $bmp = Render $sz
    if ($sz -eq 256) { $b = Get-PngEntryBytes $bmp } else { $b = Get-BmpEntryBytes $bmp }
    $bmp.Dispose()
    $datas += ,$b
}

$out = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($out)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]
    $bw.Write([byte]($sz % 256)); $bw.Write([byte]($sz % 256))
    $bw.Write([byte]0); $bw.Write([byte]0)
    $bw.Write([uint16]1); $bw.Write([uint16]32)
    $bw.Write([uint32]$datas[$i].Length); $bw.Write([uint32]$offset)
    $offset += $datas[$i].Length
}
foreach ($d in $datas) { $bw.Write($d) }
$bw.Flush()
$icoPath = Join-Path $PSScriptRoot 'ChromeHeart.ico'
[System.IO.File]::WriteAllBytes($icoPath, $out.ToArray())
$bw.Dispose(); $out.Dispose()

$pv = Render 256
$pv.Save((Join-Path $PSScriptRoot 'icon-preview.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$pv.Dispose()
Write-Host ("ICO written: " + $icoPath + " (" + (Get-Item $icoPath).Length + " bytes)")
