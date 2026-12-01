# Usage Harbor installer for Windows.
#   irm https://usage-harbor.vercel.app/install.ps1 | iex
# It downloads the latest release from GitHub, checks it against SHA256SUMS.txt and runs the installer silently.
# Running it again updates the app. Settings and history live outside the app folder and are kept.
# UH_DRY_RUN=1 prints the download URL and stops. UH_VERSION and UH_ARCH override detection.

# iex runs in the caller's session, so a script block keeps these settings from leaking into it.
& {
  $ErrorActionPreference = 'Stop'
  # The progress bar makes Invoke-WebRequest many times slower in Windows PowerShell 5.1.
  $ProgressPreference = 'SilentlyContinue'
  $repo = 'Arittra-Bag/UsageHarbor'

  $arch = $env:UH_ARCH
  if (-not $arch) {
    # The registry holds the real architecture even when PowerShell itself runs emulated.
    $arch = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE
  }
  $arch = if ($arch -match '^(arm64|aarch64)$') { 'arm64' } else { 'x64' }

  $dry = $env:UH_DRY_RUN -eq '1'
  $version = $env:UH_VERSION
  if (-not $version) {
    if ($dry) {
      # A dry run makes no network call, so it cannot know the latest version.
      $version = '<latest>'
    } else {
      Write-Host 'Finding the latest Usage Harbor release...'
      # A failed lookup leaves the version empty, so the clear message below is shown, not a raw web error.
      try { $version = (Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest").tag_name } catch { $version = '' }
    }
  }
  $version = $version -replace '^v'
  $name = "UsageHarbor-$version-Windows-$arch.exe"
  $base = "https://github.com/$repo/releases/download/v$version"
  if ($dry) {
    "$base/$name"
    return
  }
  if ($version -notmatch '^[0-9A-Za-z.-]+$') {
    throw 'Could not find the latest release. Check your connection and try again, or set UH_VERSION, for example $env:UH_VERSION = "1.0.5".'
  }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('usage-harbor-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $file = Join-Path $tmp $name
    $sums = Join-Path $tmp 'SHA256SUMS.txt'
    Write-Host "Downloading $name..."
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $file
    Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS.txt" -OutFile $sums

    Write-Host 'Checking the SHA-256 checksum...'
    $line = Get-Content $sums | Where-Object { ((($_ -split '\s+', 2)[1]) -replace '^\*') -eq $name } | Select-Object -First 1
    if (-not $line) { throw "$name is not listed in SHA256SUMS.txt. Nothing was installed." }
    if ((Get-FileHash -Path $file -Algorithm SHA256).Hash -ne ($line -split '\s+')[0]) {
      throw "The checksum of $name does not match SHA256SUMS.txt. Nothing was installed."
    }

    Write-Host 'Installing...'
    # WaitForExit waits for the installer alone. Start-Process -Wait would also wait for anything it starts.
    $installer = Start-Process -FilePath $file -ArgumentList '/S' -PassThru
    # Windows PowerShell can only read the exit code afterwards if the handle was held while the installer ran.
    $null = $installer.Handle
    $installer.WaitForExit()
    if ($installer.ExitCode) { throw "The installer failed with exit code $($installer.ExitCode)." }

    # A one-click per-user installer names its folder after the package name, not the product name.
    $app = Join-Path $env:LOCALAPPDATA 'Programs\usage-harbor\Usage Harbor.exe'
    if (-not (Test-Path $app)) { throw "The installer finished, but $app was not found." }
    Write-Host "Usage Harbor $version is installed. Opening it..."
    Start-Process -FilePath $app
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
}
