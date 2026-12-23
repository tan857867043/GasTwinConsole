# Generates 管道建模工具.ico (multi-size PNG-in-ICO) and 管道建模工具.png (512px preview)
# Design: dark rounded tile + bold yellow elbow pipe with flange rings + red valve handwheel
Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outIco = Join-Path $root '管道建模工具.ico'
$outPng = Join-Path $root '管道建模工具.png'

function New-PipeIconMaster {
  $size = 1024
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  # ---------- rounded tile ----------
  $pad = 40.0; $rad = 196.0
  $rect = New-Object System.Drawing.RectangleF($pad, $pad, ($size - 2 * $pad), ($size - 2 * $pad))
  $tile = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $rad * 2
  $tile.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
  $tile.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
  $tile.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
  $tile.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
  $tile.CloseFigure()

  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 12, 17, 25),
    [System.Drawing.Color]::FromArgb(255, 29, 42, 56),
    45.0)
  $g.FillPath($bg, $tile)

  # subtle grid inside the tile
  $g.SetClip($tile)
  $gridPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(22, 255, 255, 255), 3.0)
  for ($i = 140; $i -le 900; $i += 96) {
    $g.DrawLine($gridPen, $i, 40, $i, 984)
    $g.DrawLine($gridPen, 40, $i, 984, $i)
  }
  $g.ResetClip()

  # warm radial glow behind the pipe
  $glowPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $glowPath.AddEllipse(170, 190, 700, 700)
  $glowBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPath)
  $glowBrush.CenterColor = [System.Drawing.Color]::FromArgb(46, 242, 185, 15)
  $glowBrush.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 242, 185, 15))
  $g.FillPath($glowBrush, $glowPath)

  # tile edge highlight
  $edge = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(120, 242, 185, 15), 8.0)
  $g.DrawPath($edge, $tile)
  $edge2 = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(40, 255, 255, 255), 3.0)
  $g.DrawPath($edge2, $tile)

  # ---------- elbow pipe centerline ----------
  $pipe = New-Object System.Drawing.Drawing2D.GraphicsPath
  $pipe.AddLine(168, 690, 500, 690)
  $pipe.AddArc(300, 290, 400, 400, 90, -90)   # center (500,490) r=200 -> ends (700,490)
  $pipe.AddLine(700, 490, 700, 226)

  function Draw-Stroke([System.Drawing.Drawing2D.GraphicsPath]$path, [float]$w, [System.Drawing.Color]$c, [float]$dx, [float]$dy) {
    $pen = New-Object System.Drawing.Pen($c, $w)
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.TranslateTransform($dx, $dy)
    $g.DrawPath($pen, $path)
    $g.ResetTransform()
  }

  # soft drop shadow
  Draw-Stroke $pipe 206 ([System.Drawing.Color]::FromArgb(95, 0, 0, 0)) 16 24
  # dark outline
  Draw-Stroke $pipe 212 ([System.Drawing.Color]::FromArgb(255, 8, 12, 18)) 0 0
  # tube body: shadow side, main, highlight
  Draw-Stroke $pipe 188 ([System.Drawing.Color]::FromArgb(255, 156, 100, 6)) 0 0
  Draw-Stroke $pipe 162 ([System.Drawing.Color]::FromArgb(255, 242, 185, 15)) -4 -4
  Draw-Stroke $pipe 46  ([System.Drawing.Color]::FromArgb(255, 255, 226, 138)) -30 -34

  # ---------- flange rings ----------
  function New-VGradient([System.Drawing.RectangleF]$r, [System.Drawing.Color[]]$cols) {
    $b = New-Object System.Drawing.Drawing2D.LinearGradientBrush($r, $cols[0], $cols[1], 90.0)
    $cb = New-Object System.Drawing.Drawing2D.ColorBlend(3)
    $cb.Colors = $cols
    $cb.Positions = @(0.0, 0.45, 1.0)
    $b.InterpolationColors = $cb
    return $b
  }
  function Draw-RoundRect([System.Drawing.RectangleF]$r, [float]$rad, [System.Drawing.Brush]$brush, [System.Drawing.Pen]$pen) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $dd = $rad * 2
    $p.AddArc($r.X, $r.Y, $dd, $dd, 180, 90)
    $p.AddArc($r.Right - $dd, $r.Y, $dd, $dd, 270, 90)
    $p.AddArc($r.Right - $dd, $r.Bottom - $dd, $dd, $dd, 0, 90)
    $p.AddArc($r.X, $r.Bottom - $dd, $dd, $dd, 90, 90)
    $p.CloseFigure()
    if ($brush) { $g.FillPath($brush, $p) }
    if ($pen) { $g.DrawPath($pen, $p) }
    $p.Dispose()
  }
  $steelDark = [System.Drawing.Color]::FromArgb(255, 38, 48, 61)
  $steelMid  = [System.Drawing.Color]::FromArgb(255, 132, 148, 166)
  $steelLite = [System.Drawing.Color]::FromArgb(255, 178, 194, 210)
  $steelCols = @($steelDark, $steelMid, $steelDark)
  $outlinePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 8, 12, 18), 10.0)

  # left flange (vertical band on horizontal pipe)
  $rf = New-Object System.Drawing.RectangleF(214, 566, 60, 248)
  Draw-RoundRect $rf 20 (New-VGradient $rf $steelCols) $outlinePen
  $hl = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(120, 235, 245, 255))
  $g.FillRectangle($hl, 228, 588, 10, 204)
  # top flange (horizontal band on vertical pipe)
  $rt = New-Object System.Drawing.RectangleF(576, 356, 248, 60)
  Draw-RoundRect $rt 20 (New-VGradient $rt $steelCols) $outlinePen
  $g.FillRectangle($hl, 598, 366, 204, 10)

  # pipe end caps (dark openings)
  $capBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 10, 14, 20))
  $g.FillEllipse($capBrush, 168 - 8, 690 - 86, 34, 172)     # left end
  $g.FillEllipse($capBrush, 700 - 86, 226 - 8, 172, 34)     # top end
  $rimPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 242, 185, 15), 10.0)
  $g.DrawEllipse($rimPen, 168 - 8, 690 - 86, 34, 172)
  $g.DrawEllipse($rimPen, 700 - 86, 226 - 8, 172, 34)

  # ---------- valve handwheel (red) ----------
  $vx = 430.0; $vy = 486.0; $vr = 86.0
  # stem
  $sr = [System.Drawing.RectangleF]::new(($vx - 22), $vy, 44, 150)
  Draw-RoundRect $sr 14 (New-VGradient $sr @($steelDark, $steelMid, $steelDark)) $outlinePen
  # wheel shadow
  $shBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(80, 0, 0, 0))
  $g.FillEllipse($shBrush, $vx - $vr + 10, $vy - $vr + 16, $vr * 2, $vr * 2)
  # spokes
  $redDark = [System.Drawing.Color]::FromArgb(255, 128, 30, 24)
  $redMain = [System.Drawing.Color]::FromArgb(255, 224, 69, 58)
  $spokePen = New-Object System.Drawing.Pen($redDark, 34.0)
  $spokePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $spokePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  for ($k = 0; $k -lt 3; $k++) {
    $a = $k * [Math]::PI / 3.0
    $dx = [Math]::Cos($a) * ($vr - 10); $dy = [Math]::Sin($a) * ($vr - 10)
    $g.DrawLine($spokePen, [float]($vx - $dx), [float]($vy - $dy), [float]($vx + $dx), [float]($vy + $dy))
    $spokePen2 = New-Object System.Drawing.Pen($redMain, 20.0)
    $spokePen2.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $spokePen2.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $g.DrawLine($spokePen2, [float]($vx - $dx), [float]($vy - $dy), [float]($vx + $dx), [float]($vy + $dy))
    $spokePen2.Dispose()
  }
  # wheel rim
  $ringPenOuter = New-Object System.Drawing.Pen($redDark, 44.0)
  $g.DrawEllipse($ringPenOuter, [float]($vx - $vr), [float]($vy - $vr), [float]($vr * 2), [float]($vr * 2))
  $ringPen = New-Object System.Drawing.Pen($redMain, 28.0)
  $g.DrawEllipse($ringPen, [float]($vx - $vr), [float]($vy - $vr), [float]($vr * 2), [float]($vr * 2))
  # rim highlight arc
  $hlPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(200, 255, 150, 138), 10.0)
  $hlPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $hlPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawArc($hlPen, [float]($vx - $vr + 4), [float]($vy - $vr + 4), [float]($vr * 2 - 8), [float]($vr * 2 - 8), 200, 80)
  # hub
  $hubBrush = New-Object System.Drawing.SolidBrush($redMain)
  $g.FillEllipse($hubBrush, [float]($vx - 30), [float]($vy - 30), 60, 60)
  $g.DrawEllipse($ringPenOuter, [float]($vx - 30), [float]($vy - 30), 60, 60)
  $hubHl = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(230, 255, 176, 166))
  $g.FillEllipse($hubHl, [float]($vx - 14), [float]($vy - 18), 22, 22)

  $g.Dispose()
  return $bmp
}

$master = New-PipeIconMaster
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
  $b.Dispose()
}

# preview png (512)
$prev = New-Object System.Drawing.Bitmap(512, 512, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$pg = [System.Drawing.Graphics]::FromImage($prev)
$pg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$pg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$pg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$pg.DrawImage($master, 0, 0, 512, 512)
$pg.Dispose()
$prev.Save($outPng, [System.Drawing.Imaging.ImageFormat]::Png)
$prev.Dispose()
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
[System.IO.File]::WriteAllBytes($outIco, $fs.ToArray())
$bw.Dispose(); $fs.Dispose()

Write-Output ("icon written: " + $outIco + " (" + (Get-Item $outIco).Length + " bytes)")
Write-Output ("preview written: " + $outPng + " (" + (Get-Item $outPng).Length + " bytes)")