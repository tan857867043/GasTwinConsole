# Generates desktop/icon.ico (multi-size PNG-in-ICO) and desktop/icon.png
# Design: dark rounded tile + cyan pipeline network (trunk + two branches + nodes)
Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'desktop'

function New-IconBitmap([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = $size / 1024.0

  # --- rounded tile background ---
  $pad = 40 * $s
  $rad = 190 * $s
  $rect = New-Object System.Drawing.RectangleF($pad, $pad, ($size - 2 * $pad), ($size - 2 * $pad))
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $rad * 2
  $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
  $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
  $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
  $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
  $path.CloseFigure()

  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 9, 24, 42),
    [System.Drawing.Color]::FromArgb(255, 14, 52, 84),
    45.0)
  $g.FillPath($bg, $path)

  # subtle inner highlight border
  $edge = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 70, 170, 225), (6 * $s))
  $g.DrawPath($edge, $path)

  # --- pipeline network (coordinates in 1024 space) ---
  function P([float]$x, [float]$y) {
    return New-Object System.Drawing.PointF(($x * $s), ($y * $s))
  }
  $cGlow = [System.Drawing.Color]::FromArgb(55, 60, 210, 255)
  $cMain = [System.Drawing.Color]::FromArgb(255, 70, 214, 255)
  $cSub  = [System.Drawing.Color]::FromArgb(255, 140, 228, 255)

  # trunk: left -> center -> right
  $trunk = @((P 205 512), (P 819 512))
  # branch up: center -> up -> right
  $up = @((P 512 512), (P 512 300), (P 700 300))
  # branch down
  $dn = @((P 512 512), (P 512 724), (P 700 724))

  function Draw-Pipe($pts, [float]$w, $color, $glow) {
    $penG = New-Object System.Drawing.Pen($glow, ($w * 2.4))
    $penG.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $penG.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $penG.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawLines($penG, [System.Drawing.PointF[]]$pts)
    $pen = New-Object System.Drawing.Pen($color, $w)
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawLines($pen, [System.Drawing.PointF[]]$pts)
  }

  Draw-Pipe $up (46 * $s) $cSub $cGlow
  Draw-Pipe $dn (46 * $s) $cSub $cGlow
  Draw-Pipe $trunk (66 * $s) $cMain $cGlow

  # --- nodes ---
  function Draw-Node([float]$x, [float]$y, [float]$r) {
    $cx = $x * $s; $cy = $y * $s; $rr = $r * $s
    $halo = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(60, 80, 220, 255))
    $g.FillEllipse($halo, ($cx - $rr * 1.9), ($cy - $rr * 1.9), ($rr * 3.8), ($rr * 3.8))
    $ring = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 12, 40, 66))
    $g.FillEllipse($ring, ($cx - $rr), ($cy - $rr), ($rr * 2), ($rr * 2))
    $core = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 235, 250, 255))
    $g.FillEllipse($core, ($cx - $rr * 0.52), ($cy - $rr * 0.52), ($rr * 1.04), ($rr * 1.04))
    $ringPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 86, 220, 255), ($r * 0.26 * $s))
    $g.DrawEllipse($ringPen, ($cx - $rr), ($cy - $rr), ($rr * 2), ($rr * 2))
  }
  Draw-Node 205 512 62
  Draw-Node 819 512 62
  Draw-Node 700 300 50
  Draw-Node 700 724 50
  Draw-Node 512 512 84

  $g.Dispose()
  return $bmp
}

# master render at 1024, then downscale
$master = New-IconBitmap 1024
$sizes = @(256, 128, 64, 48, 32, 16)
$pngs = @()
foreach ($sz in $sizes) {
  $b = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($master, 0, 0, $sz, $sz)
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngs += ,@($sz, $ms.ToArray())
  if ($sz -eq 256) {
    [System.IO.File]::WriteAllBytes((Join-Path $outDir 'icon.png'), $ms.ToArray())
  }
  $b.Dispose()
}
$master.Dispose()

# write ICO container (PNG-in-ICO)
$fs = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$pngs.Count)
$offset = 6 + 16 * $pngs.Count
foreach ($p in $pngs) {
  $sz = $p[0]; $data = $p[1]
  $wByte = if ($sz -ge 256) { 0 } else { $sz }
  $bw.Write([Byte]$wByte)
  $bw.Write([Byte]$wByte)
  $bw.Write([Byte]0)
  $bw.Write([Byte]0)
  $bw.Write([UInt16]1)
  $bw.Write([UInt16]32)
  $bw.Write([UInt32]$data.Length)
  $bw.Write([UInt32]$offset)
  $offset += $data.Length
}
foreach ($p in $pngs) { $bw.Write([byte[]]$p[1]) }
$bw.Flush()
[System.IO.File]::WriteAllBytes((Join-Path $outDir 'icon.ico'), $fs.ToArray())
$bw.Dispose(); $fs.Dispose()

Write-Output ("icon written: " + (Join-Path $outDir 'icon.ico') + " (" + (Get-Item (Join-Path $outDir 'icon.ico')).Length + " bytes)")
