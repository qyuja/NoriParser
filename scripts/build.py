#!/usr/bin/env python3
"""Build a reproducible parser archive; native app code is never included."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import zipfile


def build(output: Path, *, tag: str | None = None) -> Path:
    resources = Path(__file__).resolve().parents[1] / "Sources/NoriParser/Runtime"
    manifest = json.loads((resources / "manifest.json").read_text())
    version = manifest["version"]
    if not isinstance(version, str) or not re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version):
        raise ValueError("Parser releases require a stable X.Y.Z version")
    if tag and tag != f"v{version}":
        raise ValueError(f"Release tag {tag!r} does not match manifest version v{version}")
    names = {"manifest.json", manifest["importScript"]}
    for runtime in manifest["runtimes"].values():
        names.update(runtime["scripts"])
    for name in names:
        if Path(name).name != name or "\\" in name or not (resources / name).is_file():
            raise ValueError(f"Invalid or missing parser asset: {name}")
    output.mkdir(parents=True, exist_ok=True)
    archive = output / f"nori-parser-{manifest['version']}.zip"
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as package:
        for name in sorted(names):
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, (resources / name).read_bytes())
    contents = archive.read_bytes()
    release = {"format": "nori-parser-release", "version": manifest["version"],
               "hostAPIVersion": manifest["hostAPIVersion"], "file": archive.name,
               "sha256": hashlib.sha256(contents).hexdigest(), "bytes": len(contents)}
    (output / "release.json").write_text(json.dumps(release, ensure_ascii=False, indent=2) + "\n")
    checksums = [f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}"
                 for path in [archive, output / "release.json"]]
    (output / "SHA256SUMS").write_text("\n".join(checksums) + "\n")
    return archive


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("dist"))
    parser.add_argument("--tag", help="Release tag; must equal v plus the manifest version")
    arguments = parser.parse_args()
    print(build(arguments.output, tag=arguments.tag))
