"""Offline standard-library tests for the Android field record generator."""

import argparse
import json
from pathlib import Path
import re
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO

import generate


CANDIDATE = {
    "version": "3.0.0-dev",
    "revision": "3fbcffdfa97301c765828bbb58cffb6629fe6a5b",
    "archiveSha256": "a" * 64,
    "executableSha256": "b" * 64,
}
EXPECTED_STEPS = [
    "setup-apk-https-login", "E037-1", "E037-2", "E037-3", "E037-4",
    "E146-1", "E146-2", "E146-3", "E146-4",
]


def data_from_html(html):
    return json.loads(re.search(r'<script type="application/json" id="field-data">(.*?)</script>', html)[1])


class FieldRecord(unittest.TestCase):
    def test_extracts_the_handbook_steps_in_both_languages(self):
        data = data_from_html(generate.generate(generate.GUIDES, CANDIDATE, {}))
        self.assertEqual(data["candidate"], CANDIDATE)
        self.assertEqual([step["id"] for step in data["steps"]], EXPECTED_STEPS)
        for step in data["steps"]:
            with self.subTest(step=step["id"]):
                self.assertEqual(set(step["instructions"]), {"zh-CN", "en"})
                self.assertNotEqual(step["instructions"]["zh-CN"], step["instructions"]["en"])
                self.assertNotIn("**", step["instructions"]["en"])

    def test_detects_guide_order_drift(self):
        with tempfile.TemporaryDirectory() as directory:
            guides = Path(directory)
            for lang in generate.SUPPORTED_LANGUAGES:
                name = f"ANDROID-FIELD.{lang}.md"
                source = (generate.GUIDES / name).read_text(encoding="utf-8")
                if lang == "en":
                    source = source.replace("| E037-1 |", "| E037-11 |")
                (guides / name).write_text(source, encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "different check IDs"):
                generate.generate(guides, CANDIDATE, {})

    def test_only_local_inline_resources_and_escaped_data(self):
        version = '</script><img src="https://example.test/a">'
        html = generate.generate(generate.GUIDES, {**CANDIDATE, "version": version}, {})
        self.assertEqual(data_from_html(html)["candidate"]["version"], version)
        self.assertNotIn("<img", html)
        self.assertIn("connect-src 'none'", html)
        self.assertIn("form-action 'none'", html)
        for tag in ("script", "style"):
            content = re.search(rf"<{tag}>(.*?)</{tag}>", html, re.DOTALL)[1]
            self.assertIn(f"{tag}-src '{generate.csp_hash(content)}'", html)
        self.assertNotRegex(html, r"<(?:script|img|link)[^>]+(?:src|href)=[\"']")
        self.assertNotRegex(html, r"\b(?:localStorage|sessionStorage|indexedDB|fetch|XMLHttpRequest)\b")

    def test_checks_digests_and_does_not_replace_an_existing_file(self):
        with self.assertRaises(argparse.ArgumentTypeError):
            generate.proof_sha("example")
        self.assertEqual(generate.proof_sha("AB" * 32), "ab" * 32)
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "android field.html"
            args = [str(output), "--version", CANDIDATE["version"], "--revision", CANDIDATE["revision"],
                    "--archive-sha256", CANDIDATE["archiveSha256"]]
            generate.main(args)
            original = output.read_text(encoding="utf-8")
            self.assertEqual(data_from_html(original)["candidate"]["executableSha256"], "")
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                generate.main(args)
            self.assertEqual(output.read_text(encoding="utf-8"), original)


if __name__ == "__main__":
    unittest.main()
