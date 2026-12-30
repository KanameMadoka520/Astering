import json
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import credits
from upstream_credits import notice_file, pdf_instances, redoc_sources, scalar_sources, viewer_proof


class CreditTests(unittest.TestCase):
    def setUp(self):
        private = TemporaryDirectory()
        self.addCleanup(private.cleanup)
        self.root = Path(private.name)

    def put(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data)
        return path

    def test_redoc_map_resolves_the_physical_lock_instance_and_git_dependency(self):
        path = "webpack://Redoc/./node_modules/@related/a/node_modules/value/index.js"
        other = "webpack://Redoc/./node_modules/value/index.js"
        data = json.dumps({"sources": [path, other], "sourcesContent": ["nested", "top"]})
        lock = {"packages": {
            "node_modules/@related/a/node_modules/value": {
                "version": "2.0.0", "integrity": "sha512-test", "resolved": "https://example.test/tar",
            },
            "node_modules/value": {"version": "1.0.0", "resolved": "git+https://example.test/value"},
        }}
        count, resolved, sources = redoc_sources(data, lock)
        self.assertEqual(count, 2)
        self.assertEqual(resolved["node_modules/@related/a/node_modules/value"][:3],
                         ("value", "2.0.0", "sha512-test"))
        self.assertEqual(resolved["node_modules/value"][:3], ("value", "1.0.0", None))
        self.assertEqual(sources["node_modules/value"], {"index.js": b"top"})
        lock["packages"]["node_modules/value"]["name"] = "aliased"
        with self.assertRaisesRegex(ValueError, "Aliased ReDoc dependency"):
            redoc_sources(data, lock)

    def test_scalar_module_statistics_reject_other_chunks_and_ambiguous_names(self):
        modules = [{
            "name": "../../node_modules/.pnpm/@scope+pkg@1.2.3-beta.1_a@0/node_modules/@scope/pkg/foo",
            "chunks": ["entry"],
        }, {"name": "../api-client/src/page.ts", "chunks": ["entry"]},
            {"name": "./src/runtime.ts", "chunks": ["entry"]}]
        stats = {"modules": modules, "chunks": [{"id": "entry", "entry": True, "files": ["standalone.js"]}],
                 "assets": [{"name": "standalone.js", "size": 20}]}
        self.assertEqual(scalar_sources(json.dumps(stats), 20), (3, ["@scope/pkg@1.2.3-beta.1"], ["api-client"]))
        modules[0]["chunks"] = ["other"]
        with self.assertRaisesRegex(ValueError, "different chunk"):
            scalar_sources(json.dumps(stats), 20)
        modules[0]["chunks"] = ["entry"]
        modules[0]["name"] = "../../node_modules/.pnpm/alias@1.2.3/node_modules/@scope/pkg/foo"
        with self.assertRaisesRegex(ValueError, "Unresolved Scalar instance"):
            scalar_sources(json.dumps(stats), 20)

    def test_normalized_viewer_notice_retains_the_original_byte_digest(self):
        raw = b"Copyright  part \r\n\r\n\tTwo words\rThird line\t\r\n\r\n"
        report = notice_file("Example", {"Source": raw}, normalize=True)
        self.assertIn(credits.sha256(raw).encode(), report)
        self.assertIn(b"Copyright  part\n\n\tTwo words\nThird line\n", report)
        self.assertNotIn(b"\r", report)
        self.assertIn(raw, notice_file("Original", {"Source": raw}))

    def test_viewers_inventory_preserves_sites_original_notices_and_unresolved_items(self):
        source = Path(__file__).resolve().parents[3]
        proof = viewer_proof(source / credits.VIEWER_PROVENANCE)
        notices = self.root / "site/credits"
        shutil.copytree(source / "web/public/credits", notices)
        inventory = credits.Inventory(notices.parent)
        credits.add_viewers(inventory, source, proof)
        components = {item["id"]: item for item in inventory.entries}
        self.assertEqual(len(components), 269)
        self.assertEqual(components["embedded:docs:redoc"]["issues"], [])
        self.assertEqual(components["embedded:docs:redoc"]["source"],
                         "compat/v81/pkg/routes/api/v1/redoc/redoc.standalone.js")
        self.assertEqual(components["embedded:docs:scalar"]["module_evidence"]["records"], 2117)
        self.assertIn("scalar-LICENSE.txt", {
            item["path"] for item in components["embedded:docs:scalar:@scalar/components@0.19.4"]["texts"]
        })
        neverpanic = components["embedded:docs:scalar:neverpanic@0.0.5"]
        self.assertEqual(neverpanic["version"], "0.0.5")
        self.assertEqual(neverpanic["license"], "MIT")
        self.assertEqual(neverpanic["issues"], [])
        self.assertEqual(neverpanic["same_code_license"]["version"], "0.0.6")
        self.assertIn("neverpanic-upstream-0.0.6-LICENSE.txt", {item["path"] for item in neverpanic["texts"]})
        self.assertIn("license-text-unavailable", components["embedded:docs:scalar:packrup@0.1.2"]["issues"])
        (notices / "neverpanic-upstream-0.0.6-LICENSE.txt").write_text("unverified")
        with self.assertRaisesRegex(ValueError, "Upstream attribution bytes differ"):
            credits.add_viewers(credits.Inventory(notices.parent), source, proof)
        shutil.copyfile(source / "web/public/credits/neverpanic-upstream-0.0.6-LICENSE.txt",
                        notices / "neverpanic-upstream-0.0.6-LICENSE.txt")
        (notices / credits.VIEWER_NOTICE).write_text("Altered notice")
        with self.assertRaisesRegex(ValueError, "Upstream attribution bytes differ"):
            credits.add_viewers(credits.Inventory(notices.parent), source, proof)

    def test_rust_notices_are_bound_to_the_exact_crate_and_text(self):
        body = self.put("notices/example.txt", "License text\n")
        source = "https://example.test/notice"
        records = {"sample@1.2.3": {"checksum": "abcd", "files": {
            "example.txt": {"sha256": credits.file_hash(body), "url": source},
        }}}
        def notices(version, checksum):
            return credits.rust_notices(self.root, records, "sample", version, checksum)

        self.assertEqual(notices("1.2.3", "abcd"), ({"example.txt": body}, {"example.txt": source}))
        self.assertEqual(notices("1.2.4", "abcd"), ({}, {}))
        with self.assertRaisesRegex(ValueError, "locked archive"):
            notices("1.2.3", "ffff")
        body.write_bytes(b"Changed notice")
        with self.assertRaisesRegex(ValueError, "frozen record"):
            notices("1.2.3", "abcd")
        records["sample@1.2.3"]["files"] = {"../other.txt": {}}
        with self.assertRaisesRegex(ValueError, "filename"):
            notices("1.2.3", "abcd")

    def test_target_graph_excludes_dev_and_separates_build_dependencies(self):
        entry = self.root / "server/crates/app/Cargo.toml"
        packages = [
            {"id": name, "manifest_path": str(location), "name": name, "source": origin,
             "targets": [{"kind": [kind]}]}
            for name, kind, origin, location in (
                ("astering", "bin", None, entry),
                ("sql", "lib", "registry", self.root / "sql"),
                ("shared", "lib", "registry", self.root / "shared"),
                ("macro", "proc-macro", "registry", self.root / "macro"),
                ("tool", "lib", "registry", self.root / "tool"),
                ("test", "lib", "registry", self.root / "test"),
            )
        ]
        edges = {
            "astering": {"sql": None, "tool": "build", "macro": None, "test": "dev"},
            "sql": {"shared": None},
            "tool": {"shared": None},
            "macro": {"shared": None},
        }
        resolve = {"nodes": [
            {"id": package["id"], "deps": [
                {"pkg": dest, "dep_kinds": [{"kind": kind}]}
                for dest, kind in edges.get(package["id"], {}).items()
            ]}
            for package in packages
        ]}
        rows = credits.rust_graph({"packages": packages, "resolve": resolve}, entry)
        self.assertEqual({package["id"]: scopes for package, scopes in rows}, {
            "sql": ["rust-runtime"], "tool": ["rust-build"], "macro": ["rust-build"],
            "shared": ["rust-build", "rust-runtime"],
        })

    def test_lock_uses_package_identities_and_ignores_importers_and_snapshots(self):
        path = self.put("pnpm-lock.yaml", """lockfileVersion: '9.0'
importers:
  app: {}
packages:
  '@scope/sub@1.2.3':
    resolution: {integrity: sha512-YQ==}
  tool@1.0.0:
    resolution: {integrity: sha512-Yg==}
snapshots:
  invented@1.0.0: {}
""")
        self.assertEqual(credits.npm_lock(path), {
            ("@scope/sub", "1.2.3"): "sha512-YQ==", ("tool", "1.0.0"): "sha512-Yg==",
        })

    def chunk_fixture(self):
        self.put("web/node_modules/example/package.json", '{"name":"example","version":"1"}')
        names = {
            "assets/main-1234.js": ["src/main.ts"],
            "assets/pdf-worker-1234.js": ["src/pdf-worker.ts", "node_modules/example/lib.js"],
            "assets/livePcmCapture-1234.js": ["src/notes/livePcmCapture.js"],
            "sw.js": ["worker/sw.ts"],
        }
        chunks = {}
        for name, modules in names.items():
            path = self.put(f"site/{name}", name)
            chunks[name] = {
                "sha256": credits.file_hash(path),
                "modules": [{"id": module, "rendered": 1} for module in modules],
            }
        chunks["assets/main-1234.js"]["modules"].append(
            {"id": "node_modules/build-only/index.js", "rendered": 0}
        )
        return {"schema": credits.MODULES_SCHEMA, "chunks": chunks}

    def test_chunks_cover_dynamic_worker_worklet_sw_and_skip_elided_modules(self):
        sidecar = self.chunk_fixture()
        installed, internal = credits.web_modules(self.root / "web", self.root / "site", sidecar)
        self.assertEqual(installed, {
            self.root / "web/node_modules/example": {"assets/pdf-worker-1234.js"},
        })
        self.assertEqual(internal["worker/sw.ts"], {"sw.js"})
        self.assertEqual(internal["src/notes/livePcmCapture.js"], {"assets/livePcmCapture-1234.js"})
        sidecar["chunks"].pop("assets/pdf-worker-1234.js")
        with self.assertRaisesRegex(ValueError, "differs from the delivered chunks"):
            credits.web_modules(self.root / "web", self.root / "site", sidecar)

    def test_modified_delivered_bytes_cannot_reuse_a_sidecar(self):
        sidecar = self.chunk_fixture()
        self.put("site/sw.js", "different")
        with self.assertRaisesRegex(ValueError, "hash differs for sw.js"):
            credits.web_modules(self.root / "web", self.root / "site", sidecar)

    def test_npm_package_must_exist_in_lock_even_if_a_local_package_is_present(self):
        sidecar = self.chunk_fixture()
        self.put("site/credits/existing.txt", "a notice")
        self.put("web/pnpm-lock.yaml", """lockfileVersion: '9.0'
packages:
  other@1:
    resolution: {integrity: sha512-YQ==}
""")
        with self.assertRaisesRegex(ValueError, "absent from pnpm-lock.yaml: example"):
            credits.add_web(credits.Inventory(self.root / "site"), self.root, self.root / "site", sidecar)

    def test_embedded_versions_require_all_sources_and_ignore_wrong_versions(self):
        files = {"index.js": b"const a = 1", "other.js": b"export default 2"}
        for version in ("1", "2"):
            base = f"web/node_modules/.pnpm/example@{version}/node_modules/example"
            self.put(base + "/package.json", json.dumps({"name": "example", "version": version}))
            self.put(base + "/index.js", files["index.js"].decode())
            self.put(base + "/other.js", files["other.js"].decode() if version == "1" else "export default 3")
        self.assertEqual(set(credits.embedded_candidates(self.root / "web", "example", files)), {"1"})
        self.assertEqual(credits.embedded_candidates(
            self.root / "web", "example", {**files, "missing.js": b"a"}
        ), {})

    def test_pdf_source_map_tracks_nested_copies_and_excludes_virtual_empty_stream(self):
        source_map = json.dumps({
            "sources": [
                "webpack://pdfmake/./node_modules/base64-js/index.js",
                "webpack://pdfmake/./node_modules/linebreak/node_modules/base64-js/lib/b64.js",
                "webpack://pdfmake/ignored|/runner/pdfmake/node_modules/sax/lib|stream",
            ],
            "sourcesContent": ["top-level", "legacy nested copy", "/* (ignored) */"],
        })
        self.assertEqual(pdf_instances(source_map), {
            "base64-js": {"index.js": b"top-level"},
            "linebreak/node_modules/base64-js": {"lib/b64.js": b"legacy nested copy"},
        })

    def test_verified_emoji_credit_uses_both_licenses_and_rejects_tampering(self):
        path = self.put("emojis.json", "verified index\n")
        notice = self.put("site/credits/emoji-data-NOTICE.txt", "Apache notice\nMIT notice\n")
        proof = {
            "archive": {"package": "emoji-picker-element-data", "version": "1.6.0", "integrity": "sha512-test"},
            "upstream_archive": {"package": "emojibase-data", "version": "15.3.0", "integrity": "sha512-base"},
            "local_sha256": credits.file_hash(path),
            "notice_sha256": credits.file_hash(notice),
            "index_sha256": credits.sha256(b"verified index"),
            "upstream_inputs": {},
        }
        inventory = credits.Inventory(self.root / "site")
        credits.add_emoji(inventory, path, ["assets/emojis-AbCdEf01.json"], proof)
        self.assertEqual([row["license"] for row in inventory.entries], ["Apache-2.0", "MIT"])
        self.assertEqual([row["issues"] for row in inventory.entries], [[], []])
        self.assertTrue(all(row["texts"][0]["path"] == notice.name for row in inventory.entries))
        notice.write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "attribution bytes differ"):
            credits.add_emoji(inventory, path, ["assets/emojis-AbCdEf01.json"], proof)

    def test_artwork_byte_mismatch_is_rejected(self):
        source = self.put("web/font.woff2", "source")
        self.put("site/assets/font-abcdef.woff2", "changed")
        with self.assertRaisesRegex(ValueError, "differs from the frozen source"):
            credits.copied_asset(self.root / "site", "assets/font-*.woff2", source)

    def test_notices_deduplicate_bytes_and_inventory_is_deterministic(self):
        existing = self.put("existing/LICENSE", "One shared upstream licence")
        common = self.put("common/LICENSE", "A different shared licence")
        outputs = []
        for name, owners in (("a", ("owner-two", "owner-one")), ("b", ("owner-one", "owner-two"))):
            self.put(f"{name}/credits/prior.txt", existing.read_text())
            output = self.root / name / "credits"
            inventory = credits.Inventory(self.root / name)
            for owner in owners:
                inventory.add({"id": owner}, [("LICENSE", common), ("NOTICE", existing)])
            inventory.output({"source": "frozen"}, "x86_64-unknown-linux-gnu")
            data = (output / credits.COMPONENTS).read_bytes()
            text = (output / credits.NOTICES).read_bytes()
            outputs.append((data, text))
            self.assertEqual(text.count(common.read_bytes()), 1)
            self.assertEqual(text.count(existing.read_bytes()), 0)
            files = json.loads(data)["components"][0]["texts"]
            self.assertEqual(files[1]["path"], "prior.txt")
            self.assertEqual(files[0]["section"], credits.file_hash(common))
            with self.assertRaisesRegex(ValueError, "Refusing to overwrite"):
                inventory.output({}, "x86_64-unknown-linux-gnu")
        self.assertEqual(*outputs)

    def test_rust_standard_library_preserves_upstream_html_as_plain_text_asset(self):
        source = self.put("toolchain/COPYRIGHT-library.html", "<html>Copyright notice</html>")
        self.put("site/credits/existing.txt", "a notice")
        inventory = credits.Inventory(self.root / "site")
        body = credits.add_standard_library(inventory, {"version": "1.90.0", "doc": source.parent})
        sizes = inventory.output({}, "x86_64-unknown-linux-gnu", body)
        output = self.root / "site/credits" / credits.RUST_COPYRIGHT
        self.assertEqual(output.read_bytes(), source.read_bytes())
        self.assertEqual(output.suffix, ".txt")
        self.assertEqual(sizes["rust_copyright_bytes"], source.stat().st_size)
        component = json.loads((output.parent / credits.COMPONENTS).read_bytes())["components"][0]
        self.assertEqual(component["texts"][0]["sha256"], credits.file_hash(output))
        missing = credits.Inventory(self.root / "site")
        self.assertIsNone(credits.add_standard_library(missing, {"version": "1.90.0"}))
        self.assertEqual(missing.entries[0]["issues"], ["license-text-unavailable"])


if __name__ == "__main__":
    unittest.main()
