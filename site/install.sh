#!/bin/sh
# Usage Harbor installer for macOS and Linux (Ubuntu and Debian).
#   curl -fsSL https://usage-harbor.vercel.app/install.sh | sh
# It downloads the latest release from GitHub, checks it against SHA256SUMS.txt and installs it.
# Running it again updates the app. Settings and history live outside the app and are kept.
# UH_DRY_RUN=1 prints the download URL and stops. UH_VERSION, UH_OS and UH_ARCH override detection.
set -eu

repo="Arittra-Bag/UsageHarbor"
bundle="Usage Harbor.app"
tmp=""
mounted=""
stage=""
keep=""

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# The only place this script deletes anything: the temp folder, or a bundle named exactly "Usage Harbor.app".
remove() {
  doomed="$1"
  case "$doomed" in
    "") die "Refusing to remove an empty path." ;;
    "$tmp" | */"$bundle") rm -rf "$doomed" ;;
    *) die "Refusing to remove $doomed" ;;
  esac
}

detach() {
  [ -n "$mounted" ] || return 0
  hdiutil detach "$tmp/mnt" -quiet || hdiutil detach "$tmp/mnt" -force -quiet || true
  mounted=""
}

cleanup() {
  detach
  if [ -n "$stage" ]; then
    # A failed or interrupted swap puts the old app back when no new app is in place.
    [ ! -e "$stage/old/$bundle" ] || [ -e "$app" ] || mv "$stage/old/$bundle" "$app"
    # The old copy is only deleted when an app is in place.
    [ ! -e "$stage/old/$bundle" ] || [ ! -e "$app" ] || remove "$stage/old/$bundle"
    rmdir "$stage/old" 2>/dev/null || true
    [ ! -e "$stage/$bundle" ] || remove "$stage/$bundle"
    rmdir "$stage" 2>/dev/null || true
  fi
  [ -z "$tmp" ] || [ -n "$keep" ] || remove "$tmp"
}

install_mac() {
  say "Opening the disk image..."
  mkdir "$tmp/mnt"
  hdiutil attach "$tmp/$name" -readonly -nobrowse -noautoopen -mountpoint "$tmp/mnt" -quiet
  mounted=1
  [ -d "$tmp/mnt/$bundle" ] || die "The disk image has no $bundle. Nothing was installed."

  if pgrep -x "Usage Harbor" >/dev/null 2>&1; then
    say "Quitting the running Usage Harbor..."
    osascript -e 'tell application id "com.usageharbor.desktop" to quit' >/dev/null 2>&1 || true
    waited=0
    while pgrep -x "Usage Harbor" >/dev/null 2>&1; do
      waited=$((waited + 1))
      [ "$waited" -le 15 ] || die "Usage Harbor is still running. Quit it from the menu bar, then run this again."
      sleep 1
    done
  fi

  # UH_TEST_DEST is for the tests only, so they never touch /Applications.
  dest="${UH_TEST_DEST:-/Applications}"
  # A copy that lives only in ~/Applications is updated there, so no second copy appears.
  if [ ! -w "$dest" ] || { [ -e "$HOME/Applications/$bundle" ] && [ ! -e "$dest/$bundle" ]; }; then
    dest="$HOME/Applications"
    mkdir -p "$dest"
  fi
  app="$dest/$bundle"
  say "Installing to $app..."
  # The new copy is complete in the same folder before the old app is touched.
  stage=$(mktemp -d "$dest/.usage-harbor-install.XXXXXX")
  ditto "$tmp/mnt/$bundle" "$stage/$bundle"
  # The old app is moved aside and only deleted once the new one is in place.
  mkdir "$stage/old"
  [ ! -e "$app" ] || mv "$app" "$stage/old/$bundle"
  mv "$stage/$bundle" "$app"
  # The new app is in place, so an old copy that cannot be fully deleted is only a warning.
  [ ! -e "$stage/old/$bundle" ] || remove "$stage/old/$bundle" || say "Usage Harbor is installed, but the old copy in $stage/old could not be removed."
  rmdir "$stage/old" "$stage" 2>/dev/null || true
  stage=""
  detach

  say "Usage Harbor $version is installed. Opening it..."
  open "$app" || say "Open it from $dest."
}

install_linux() {
  if command -v pgrep >/dev/null 2>&1 && pgrep -x usage-harbor >/dev/null 2>&1; then
    die "Usage Harbor is running. Close its window, then run this again."
  fi
  if ! command -v apt-get >/dev/null 2>&1; then
    keep=1
    die "apt-get was not found, so nothing was installed. The checked package is at $tmp/$name"
  fi
  # apt reads the package as the _apt user, which cannot enter a private temp folder.
  chmod 755 "$tmp"
  if [ "$(id -u)" = 0 ]; then
    apt-get install -y "$tmp/$name"
  else
    if ! command -v sudo >/dev/null 2>&1; then
      keep=1
      die "sudo was not found, so nothing was installed. As root run: apt-get install \"$tmp/$name\""
    fi
    say "Installing with apt-get. sudo may ask for your password."
    sudo apt-get install -y "$tmp/$name"
  fi
  say "Usage Harbor $version is installed. Open it from your app menu."
}

# Everything runs from main, so a download cut short cannot run half a script.
main() {
  os="${UH_OS:-$(uname -s)}"
  arch="${UH_ARCH:-$(uname -m)}"
  case "$os" in
    Darwin)
      # A shell under Rosetta reports x86_64 on an Apple Silicon Mac.
      if [ -z "${UH_ARCH:-}" ] && [ "$(sysctl -in sysctl.proc_translated 2>/dev/null)" = 1 ]; then arch=arm64; fi
      [ "$arch" = arm64 ] || arch=x64
      platform=macOS
      ext=dmg
      ;;
    Linux)
      case "$arch" in
        x86_64 | amd64) arch=amd64 ;;
        aarch64 | arm64) arch=arm64 ;;
        *) die "There is no Usage Harbor package for $arch Linux. Packages exist for x86_64 and aarch64." ;;
      esac
      platform=Ubuntu
      ext=deb
      ;;
    *) die "There is no Usage Harbor installer for $os here. This script covers macOS, Ubuntu and Debian. On Windows use install.ps1." ;;
  esac

  dry="${UH_DRY_RUN:-}"
  version="${UH_VERSION:-}"
  if [ -z "$version" ]; then
    if [ "$dry" = 1 ]; then
      # A dry run makes no network call, so it cannot know the latest version.
      version="<latest>"
    else
      say "Finding the latest Usage Harbor release..."
      version=$(curl --proto '=https' --tlsv1.2 -fsSL "https://api.github.com/repos/$repo/releases/latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)
    fi
  fi
  version="${version#v}"
  name="UsageHarbor-$version-$platform-$arch.$ext"
  base="https://github.com/$repo/releases/download/v$version"
  if [ "$dry" = 1 ]; then
    say "$base/$name"
    exit 0
  fi
  case "$version" in
    "" | *[!0-9A-Za-z.-]*) die "Could not find the latest release. Check your connection and try again, or set UH_VERSION, for example UH_VERSION=1.0.5." ;;
    *) ;; # Any other version is well formed, so the install goes on.
  esac

  tmp=$(mktemp -d)
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM

  say "Downloading $name (connecting to GitHub)..."
  curl --proto '=https' --tlsv1.2 -fL --progress-bar -o "$tmp/$name" "$base/$name" || die "Could not download $base/$name"
  curl --proto '=https' --tlsv1.2 -fsSL -o "$tmp/SHA256SUMS.txt" "$base/SHA256SUMS.txt" || die "Could not download $base/SHA256SUMS.txt"

  say "Checking the SHA-256 checksum..."
  want=$(awk -v f="$name" '{ n = $2; sub(/^\*/, "", n) } n == f { print $1; exit }' "$tmp/SHA256SUMS.txt")
  [ -n "$want" ] || die "$name is not listed in SHA256SUMS.txt. Nothing was installed."
  if [ "$os" = Darwin ]; then
    got=$(shasum -a 256 "$tmp/$name")
  else
    got=$(sha256sum "$tmp/$name")
  fi
  [ "${got%% *}" = "$want" ] || die "The checksum of $name does not match SHA256SUMS.txt. Nothing was installed."

  if [ "$os" = Darwin ]; then install_mac; else install_linux; fi
}

main "$@"
