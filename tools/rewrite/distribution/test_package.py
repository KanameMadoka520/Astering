from pathlib import Path
import shutil
import tempfile
import unittest

from assemble import INPUTS, RECIPE, REPO, check_recipe
from package import WEB_FILES, allowed, archive, describe, sha, verify

REV = "1" * 40


class Archives(unittest.TestCase):
    def setUp(self):
        clean = tempfile.TemporaryDirectory()
        self.addCleanup(clean.cleanup)
        self.work = Path(clean.name)

    def test_only_the_committed_build_recipe_can_pack_a_revision(self):
        names = {"assemble.py", "credits.py", "upstream_credits.py", "package.py"}
        self.assertEqual({Path(p).name for p in RECIPE}, names)
        for name in RECIPE:
            self.assertIn(name, INPUTS)
            path = self.work / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(REPO / name, path)
        check_recipe(self.work)
        for name in RECIPE:
            path = self.work / name
            path.write_bytes(path.read_bytes() + b"\n")
            with self.assertRaisesRegex(ValueError, "Build recipe differs"):
                check_recipe(self.work)
            path.unlink()
            with self.assertRaisesRegex(ValueError, "Build recipe differs"):
                check_recipe(self.work)
            shutil.copyfile(REPO / name, path)

    def runtime(self, name):
        root = self.work / name
        (root / "site/assets").mkdir(parents=True)
        for file in ("astering", "LICENSE", "Dockerfile"):
            (root / file).write_text(file)
        for file in WEB_FILES:
            (root / "site" / file).write_text(file)
        (root / "site/assets/site.js").write_text("export {}")
        return root

    def pack(self, root, name):
        dest = self.work / name
        archive(root, dest, {"epoch": 1, "revision": REV})
        return dest

    def test_inventory(self):
        one = self.pack(self.runtime("one"), "one.tar.gz")
        two = self.pack(self.runtime("two"), "two.tar.gz")
        self.assertEqual(sha(one), sha(two))
        self.assertEqual(verify(one, REV, sha(two))["files"]["site/assets/site.js"]["size"], 9)
        with self.assertRaisesRegex(ValueError, "Wrong source"):
            verify(one, "2" * 40, sha(one))
        with self.assertRaisesRegex(ValueError, "checksum"):
            verify(one, REV, "0" * 64)

    def test_inputs(self):
        for path in [
            "a",
            "/astering",
            "site/../LICENSE",
            "site/.env.js",
            "site/credits/.token.txt",
            "site/assets/../x.js",
            "site/assets/a.js.map",
            "site/assets/a.js.br",
            "site/assets/a-Abcd1234.js.gz.br",
            "site/assets/a-Abcd1234.wasm.br",
            "site/credits/LICENSE.txt.gz",
            "site/credits/cargo-metadata.json",
            "site/credits/other/COMPONENTS.json",
            "site/credits/RUST-STD-COPYRIGHT.html",
            "site/assets/NotoSansSC.ttf",
            "site/assets/other-ab123_cd.ttf",
            "site/fonts/NotoSansSC-ab123_cd.ttf",
            "site/images/secret.js",
            "site/assets//a.js",
            "site/images/cookie.json",
            "site/.vite/manifest.json",
        ]:
            self.assertFalse(allowed(path), path)
        for path in [
            "site/assets/util-EdA38.js",
            "site/assets/main-A_a1b2c3.css.br",
            "site/assets/main-aBcD1234.js.gz",
            "site/assets/NotoSansSC-ab123_cd.ttf",
            "site/images/brand/a.webp",
            "site/credits/three-LICENSE.txt",
            "site/credits/COMPONENTS.json",
            "site/credits/THIRD-PARTY-NOTICES.txt",
            "site/credits/RUST-STD-COPYRIGHT.html.txt",
        ]:
            self.assertTrue(allowed(path), path)

    def test_notice_files_are_paired_and_bound_to_runtime(self):
        root = self.runtime("inventory")
        dest = self.work / "comp.tgz"
        credits = root / "site/credits"
        credits.mkdir()
        (credits / "COMPONENTS.json").write_bytes(b"{}")
        metadata = {"epoch": 1, "revision": REV}
        with self.assertRaisesRegex(ValueError, "component inventory"):
            archive(root, dest, metadata)
        metadata["inventory"] = dict(
            components=1, with_issues=0, manifest_bytes=2, notice_bytes=1, rust_copyright_bytes=0
        )
        with self.assertRaisesRegex(ValueError, "component notice"):
            archive(root, dest, metadata)
        (credits / "THIRD-PARTY-NOTICES.txt").write_bytes(b"A")
        (credits / "RUST-STD-COPYRIGHT.html.txt").write_bytes(b"B")
        with self.assertRaisesRegex(ValueError, "component notice"):
            archive(root, dest, metadata)
        metadata["inventory"]["rust_copyright_bytes"] = 1
        archive(root, dest, metadata)
        self.assertEqual(verify(dest, REV, sha(dest))["inventory"], metadata["inventory"])

    def test_pdf_font_bytes(self):
        root = self.runtime("pdf")
        name = "site/assets/NotoSansSC-ab123_cd.ttf"
        font = root / name
        font.write_text("not the approved font")
        with self.assertRaisesRegex(ValueError, "PDF font checksum"):
            describe(root)
        source = Path(__file__).resolve().parents[3] / "frontend/public/fonts/NotoSansSC.ttf"
        shutil.copyfile(source, font)
        self.assertIn(name, describe(root))

    def test_encoding_variants_match_original_inventory(self):
        root = self.runtime("encoded")
        name = "site/assets/main-aBcD1234.js"
        (root / (name + ".br")).write_bytes(b"br")
        with self.assertRaisesRegex(ValueError, "asset encoding"):
            describe(root)
        (root / name).write_bytes(b"original")
        with self.assertRaisesRegex(ValueError, "asset encoding"):
            describe(root)
        (root / (name + ".gz")).write_bytes(b"gz")
        self.assertIn(name, describe(root))
        (root / (name + ".br")).write_bytes(b"x" * 10)
        with self.assertRaisesRegex(ValueError, "asset encoding"):
            describe(root)

    def test_no_links(self):
        root = self.runtime("linked")
        (root / "site/assets/renamed.js").symlink_to(root / "LICENSE")
        with self.assertRaisesRegex(ValueError, "Symlink"):
            describe(root)

    def test_incomplete(self):
        root = self.runtime("missing")
        (root / "site/sw.js").unlink()
        with self.assertRaisesRegex(ValueError, "inventory"):
            self.pack(root, "missing.tar.gz")


if __name__ == "__main__":
    unittest.main()
