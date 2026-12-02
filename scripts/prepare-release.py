"""Rename the six verified CI installers for a release, add a copy of each without the version, and write SHA256SUMS.txt.

Usage: prepare-release.py <downloaded artifacts> <output folder> <version>
"""
import hashlib
from pathlib import Path
import re
import shutil
import sys

root, output = map(Path, sys.argv[1:3])
version = sys.argv[3]
if not re.fullmatch(r"\d+\.\d+\.\d+", version):
    raise SystemExit(f"Version must look like 1.2.3, got {version!r}")
output.mkdir()
targets = {
    "macos-arm64": "macOS-arm64.dmg",
    "macos-x64": "macOS-x64.dmg",
    "windows-arm64": "Windows-arm64.exe",
    "windows-x64": "Windows-x64.exe",
    "ubuntu-arm64": "Ubuntu-arm64.deb",
    "ubuntu-x64": "Ubuntu-amd64.deb",
}
checksums = []
for job, suffix in targets.items():
    extension = suffix.rsplit(".", 1)[1]
    files = list((root / f"usage-harbor-{job}").glob(f"*.{extension}"))
    if len(files) != 1 or not files[0].is_file() or files[0].is_symlink():
        raise SystemExit(f"Expected exactly one .{extension} installer for {job}")
    source = files[0]
    # electron-builder puts the package.json version in every installer name.
    if version not in source.name:
        raise SystemExit(f"{source.name} was not built as version {version}")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    target = f"UsageHarbor-{version}-{suffix}"
    source.rename(output / target)
    checksums.append(f"{digest}  {target}")
    # The same file without the version, so releases/latest/download/<name> always serves the newest installer.
    stable = f"UsageHarbor-{suffix}"
    shutil.copyfile(output / target, output / stable)
    checksums.append(f"{digest}  {stable}")
# newline keeps LF on Windows too, as sha256sum -c reads a CR as part of the name.
(output / "SHA256SUMS.txt").write_text("\n".join(checksums) + "\n", newline="\n")
