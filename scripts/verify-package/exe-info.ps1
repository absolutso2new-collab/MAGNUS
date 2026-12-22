param([string]$Exe, [string]$Icon, [string]$ElectronExe)
# Reads the name and the version of an exe and compares its icon (32x32, drawn on white) with an .ico file and with the default
# icon of Electron: the mean difference of the colour channels, 0..255. Prints one line of JSON.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function Render([System.Drawing.Image]$img) {
  $bmp = New-Object System.Drawing.Bitmap(32, 32)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::White)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, (New-Object System.Drawing.Rectangle(0, 0, 32, 32)))
  $g.Dispose()
  return $bmp
}
# the 32x32 frame of an .ico file (the frames of our icon are PNG)
function IcoFrame([string]$path) {
  $b = [System.IO.File]::ReadAllBytes($path)
  $n = [BitConverter]::ToUInt16($b, 4)
  for ($i = 0; $i -lt $n; $i++) {
    $o = 6 + $i * 16
    if ($b[$o] -eq 32) {
      $size = [BitConverter]::ToUInt32($b, $o + 8); $off = [BitConverter]::ToUInt32($b, $o + 12)
      $ms = New-Object System.IO.MemoryStream(, $b[$off..($off + $size - 1)])
      return [System.Drawing.Image]::FromStream($ms)
    }
  }
  throw 'no 32x32 frame in the icon'
}
function PixelDiff($a, $b) {
  $sum = 0
  for ($x = 0; $x -lt 32; $x++) { for ($y = 0; $y -lt 32; $y++) {
    $pa = $a.GetPixel($x, $y); $pb = $b.GetPixel($x, $y)
    $sum += [Math]::Abs($pa.R - $pb.R) + [Math]::Abs($pa.G - $pb.G) + [Math]::Abs($pa.B - $pb.B)
  } }
  return [Math]::Round($sum / (1024 * 3), 2)
}

$v = (Get-Item -LiteralPath $Exe).VersionInfo
$fromExe = Render ([System.Drawing.Icon]::ExtractAssociatedIcon($Exe).ToBitmap())
$fromIco = Render (IcoFrame $Icon)
$result = [ordered]@{ productName = $v.ProductName; fileVersion = $v.FileVersion; fileDescription = $v.FileDescription; iconDiffFromAssets = (PixelDiff $fromExe $fromIco) }
if ($ElectronExe -and (Test-Path -LiteralPath $ElectronExe)) {
  $result.iconDiffFromElectron = PixelDiff $fromExe (Render ([System.Drawing.Icon]::ExtractAssociatedIcon($ElectronExe).ToBitmap()))
}
[pscustomobject]$result | ConvertTo-Json -Compress
