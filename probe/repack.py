"""repack.py <unpacked deb> <old version> <new version>: renumbers a package, inside the app too."""

import json
import re
import struct
import sys
from pathlib import Path

root, old, new = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
assert len(old) == len(new), "the version is patched in place"

asar = root / "opt/Fresta/resources/app.asar"
data = bytearray(asar.read_bytes())
header_size = struct.unpack_from("<I", data, 4)[0]
length = struct.unpack_from("<I", data, 12)[0]
entry = json.loads(data[16 : 16 + length])["files"]["package.json"]
start = 8 + header_size + int(entry["offset"])
end = start + entry["size"]
text, count = re.subn(
    rb'("version":\s*")' + re.escape(old.encode()) + rb'"',
    lambda found: found.group(1) + new.encode() + b'"',
    bytes(data[start:end]),
)
assert count == 1, f"version found {count} times"
data[start:end] = text
asar.write_bytes(data)

control = root / "DEBIAN/control"
fields, count = re.subn(r"(?m)^Version: .*$", f"Version: {new}", control.read_text())
assert count == 1
control.write_text(fields)
