"""Stage the six verified installer artifacts and generate release checksums."""
from pathlib import Path
import hashlib
import shutil
import sys

root = Path(sys.argv[1])
output = Path(sys.argv[2])
output.mkdir()
artifacts = {
    "macos-arm64": ("dmg", "macOS-arm64"),
    "macos-x64": ("dmg", "macOS-x64"),
    "ubuntu-arm64": ("deb", "Ubuntu-arm64"),
    "ubuntu-x64": ("deb", "Ubuntu-amd64"),
    "windows-arm64": ("exe", "Windows-arm64"),
    "windows-x64": ("exe", "Windows-x64"),
}
checksums = []
for label, (extension, platform) in artifacts.items():
    files = list((root / ("usage-harbor-" + label)).glob("*." + extension))
    if len(files) != 1 or not files[0].is_file() or files[0].is_symlink():
        raise SystemExit("Expected exactly one installer for " + label)
    target = output / f"UsageHarbor-0.1.0-preview.1-{platform}.{extension}"
    shutil.copyfile(files[0], target)
    with target.open("rb") as installer:
        checksums.append(f"{hashlib.file_digest(installer, 'sha256').hexdigest()}  {target.name}")
(output / "SHA256SUMS.txt").write_text("\n".join(checksums) + "\n")
