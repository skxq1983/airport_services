import hashlib
import json
from pathlib import Path, PurePosixPath

root=Path(__file__).resolve().parents[1]
manifest=json.loads((root/"manifest.json").read_text(encoding="utf-8"))
failures=[]
for name,expected in manifest["sha256"].items():
    path=PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError(name)
    f=root.joinpath(*path.parts)
    if not f.is_file() or hashlib.sha256(f.read_bytes()).hexdigest()!=expected:
        failures.append(name)
print(f"{len(manifest['sha256'])} files checked, {len(failures)} mismatches")
if failures:
    print("\n".join(failures))
    raise SystemExit(1)
