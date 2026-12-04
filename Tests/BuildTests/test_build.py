"""Exercise the distributable archive and release-version contract."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("parser_build", ROOT / "scripts/build.py")
BUILDER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BUILDER)


class ReleaseBuildTests(unittest.TestCase):
    def test_archive_contains_only_declared_runtime_files(self):
        runtime = ROOT / "Sources/NoriParser/Runtime"
        manifest = json.loads((runtime / "manifest.json").read_text())
        expected = {"manifest.json", manifest["importScript"]}
        for entry in manifest["runtimes"].values():
            expected.update(entry["scripts"])
        with tempfile.TemporaryDirectory() as folder:
            archive = BUILDER.build(Path(folder))
            with zipfile.ZipFile(archive) as package:
                self.assertEqual(set(package.namelist()), expected)
                for name in expected:
                    self.assertEqual(package.read(name), (runtime / name).read_bytes())

    def test_build_is_reproducible_and_metadata_matches_downloads(self):
        with tempfile.TemporaryDirectory() as folder:
            first = Path(folder) / "first"
            second = Path(folder) / "second"
            archive = BUILDER.build(first)
            other = BUILDER.build(second)
            self.assertEqual(archive.read_bytes(), other.read_bytes())
            release = json.loads((first / "release.json").read_text())
            self.assertEqual(release["file"], archive.name)
            self.assertEqual(release["sha256"], hashlib.sha256(archive.read_bytes()).hexdigest())
            self.assertEqual(release["bytes"], archive.stat().st_size)
            for line in (first / "SHA256SUMS").read_text().splitlines():
                digest, name = line.split("  ", 1)
                self.assertEqual(digest, hashlib.sha256((first / name).read_bytes()).hexdigest())
            self.assertEqual((first / "release.json").read_bytes(), (second / "release.json").read_bytes())

    def test_release_tag_must_match_manifest_before_writing_output(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "dist"
            with self.assertRaisesRegex(ValueError, "does not match"):
                BUILDER.build(output, tag="v999999.0.0")
            self.assertFalse(output.exists())
            manifest = json.loads((ROOT / "Sources/NoriParser/Runtime/manifest.json").read_text())
            self.assertTrue(BUILDER.build(output, tag=f"v{manifest['version']}").is_file())


if __name__ == "__main__":
    unittest.main()
