param(
  [Parameter(Mandatory)][string] $Installer,
  [Parameter(Mandatory)][string] $InstalledApp
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$brandPath = (Resolve-Path 'build/UsageHarbor.ico').Path
foreach ($path in @($Installer, $InstalledApp)) {
  $icon = [System.Drawing.Icon]::ExtractAssociatedIcon((Resolve-Path $path).Path)
  if ($null -eq $icon) { throw "No icon found in $path" }
  $expected = [System.Drawing.Icon]::new($brandPath, $icon.Width, $icon.Height)
  $actualPixels = $icon.ToBitmap()
  $brandPixels = $expected.ToBitmap()
  try {
    $orange = 0
    $matches = 0
    $opaque = 0
    for ($y = 0; $y -lt $brandPixels.Height; $y++) {
      for ($x = 0; $x -lt $brandPixels.Width; $x++) {
        $brand = $brandPixels.GetPixel($x, $y)
        if ($brand.A -lt 240) { continue }
        $actual = $actualPixels.GetPixel($x, $y)
        $opaque++
        if ($actual.A -ge 240 -and [Math]::Abs($actual.R - $brand.R) -le 16 -and
            [Math]::Abs($actual.G - $brand.G) -le 16 -and [Math]::Abs($actual.B - $brand.B) -le 16) {
          $matches++
          if ($brand.R -gt 215 -and $brand.G -lt 120 -and $brand.B -lt 50) { $orange++ }
        }
      }
    }
    if ($matches -lt 0.85 * $opaque -or $orange -eq 0) {
      throw "Unexpected icon in ${path}: $matches/$opaque matching opaque pixels, $orange matching accent pixels"
    }
    Write-Output "Verified the Usage Harbor icon in $path"
  } finally {
    $brandPixels.Dispose()
    $actualPixels.Dispose()
    $expected.Dispose()
    $icon.Dispose()
  }
}
