"""feed.py <deb> <version> <folder>: the update feed electron-updater reads on x64 Linux."""

import base64
import hashlib
import shutil
import sys
from pathlib import Path

deb, version, folder = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
name = "Fresta-linux-amd64.deb"
data = deb.read_bytes()
sha = base64.b64encode(hashlib.sha512(data).digest()).decode()
shutil.copyfile(deb, folder / name)
(folder / "latest-linux.yml").write_text(
    f"version: {version}\nfiles:\n  - url: {name}\n    sha512: {sha}\n    size: {len(data)}\n"
    f"path: {name}\nsha512: {sha}\n"
)
