<#
Rasterize the startup mark for NSIS. Only the Windows build output is written.
The regular and HiDPI artwork use the same logical coordinates as pages.nsh.
#>
[CmdletBinding()]
param(
  [string]$OutputDirectory = (Join-Path $PSScriptRoot '../.desktop-build/targets/win-x64/installer-ui')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$output = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force $output | Out-Null
$source = Join-Path $PSScriptRoot '../renderer/assets/muse-mark.svg'
[xml]$mark = [IO.File]::ReadAllText($source)
$particles = $mark.GetElementsByTagName('rect')
if ($mark.DocumentElement.GetAttribute('viewBox') -ne '0 0 192 192' -or $particles.Count -eq 0) {
  throw 'Expected a 192-unit Muse particle mark.'
}

# The SVG generator emits rounded squares in absolute viewBox coordinates.
function Draw-Mark([Drawing.Graphics]$graphics, [Drawing.Color]$ink, [single]$centreX, [single]$centreY, [single]$size) {
  $state = $graphics.Save()
  $culture = [Globalization.CultureInfo]::InvariantCulture
  try {
    $graphics.TranslateTransform(($centreX - $size / 2), ($centreY - $size / 2))
    $graphics.ScaleTransform(($size / 192), ($size / 192))
    foreach ($particle in $particles) {
      $x = [single]::Parse($particle.GetAttribute('x'), $culture)
      $y = [single]::Parse($particle.GetAttribute('y'), $culture)
      $w = [single]::Parse($particle.GetAttribute('width'), $culture)
      $h = [single]::Parse($particle.GetAttribute('height'), $culture)
      $d = [single](2 * [single]::Parse($particle.GetAttribute('rx'), $culture))
      $alpha = [int](255 * [single]::Parse($particle.GetAttribute('opacity'), $culture))
      $brush = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb($alpha, $ink))
      $path = [Drawing.Drawing2D.GraphicsPath]::new()
      try {
        $path.AddArc($x, $y, $d, $d, 180, 90)
        $path.AddArc(($x + $w - $d), $y, $d, $d, 270, 90)
        $path.AddArc(($x + $w - $d), ($y + $h - $d), $d, $d, 0, 90)
        $path.AddArc($x, ($y + $h - $d), $d, $d, 90, 90)
        $path.CloseFigure()
        $graphics.FillPath($brush, $path)
      } finally { $path.Dispose(); $brush.Dispose() }
    }
  } finally { $graphics.Restore($state) }
}

function Write-BrandBitmap([string]$name, [int]$scale, [bool]$dark, [bool]$sidebar = $false) {
  $width = if ($sidebar) { 164 } else { 600 }
  $height = if ($sidebar) { 314 } else { 196 }
  $background = if ($dark) { [Drawing.Color]::FromArgb(21, 21, 23) } else { [Drawing.Color]::White }
  $ink = if ($dark) { [Drawing.Color]::FromArgb(247, 247, 247) } else { [Drawing.Color]::FromArgb(24, 24, 24) }
  $image = [Drawing.Bitmap]::new(($width * $scale), ($height * $scale), [Drawing.Imaging.PixelFormat]::Format24bppRgb)
  try {
    $graphics = [Drawing.Graphics]::FromImage($image)
    try {
      $graphics.Clear($background)
      $graphics.ScaleTransform($scale, $scale)
      $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      if ($sidebar) {
        Draw-Mark $graphics $ink 82 128 76
      } else {
        Draw-Mark $graphics $ink 300 72 76
        $graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
        $font = [Drawing.Font]::new('Segoe UI Semibold', 31, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
        $brush = [Drawing.SolidBrush]::new($ink)
        $format = [Drawing.StringFormat]::GenericTypographic
        try {
          $format.Alignment = [Drawing.StringAlignment]::Center
          $format.LineAlignment = [Drawing.StringAlignment]::Center
          $graphics.DrawString('Muse', $font, $brush, [Drawing.RectangleF]::new(0, 116, 600, 46), $format)
        } finally { $format.Dispose(); $brush.Dispose(); $font.Dispose() }
      }
    } finally { $graphics.Dispose() }
    $image.Save((Join-Path $output "$name.bmp"), [Drawing.Imaging.ImageFormat]::Bmp)
  } finally { $image.Dispose() }
}

Write-BrandBitmap 'brand' 1 $false
Write-BrandBitmap 'brand-2x' 2 $false
Write-BrandBitmap 'brand-dark' 1 $true
Write-BrandBitmap 'brand-dark-2x' 2 $true
Write-BrandBitmap 'uninstaller-sidebar' 1 $false $true
