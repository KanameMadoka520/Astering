#!/usr/bin/env python3
"""Generate a self-contained field record from the two Android acceptance guides."""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
from string import Template


TOOL = Path(__file__).resolve().parent
GUIDES = TOOL.parents[2] / "docs/rewrite"
SETUP = "setup-apk-https-login"
STEP = re.compile(r"^\|\s*(E[0-9]{3}-[0-9]+)\s*\|\s*(.*?)\s*\|\s*$", re.MULTILINE)
SUPPORTED_LANGUAGES = ("zh-CN", "en")


def plain_text(markdown):
    markdown = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", markdown)
    return markdown.replace("**", "").replace("`", "").strip()


def extract_steps(path):
    guide = path.read_text(encoding="utf-8")
    start = re.search(rf"^\d+\.\s+\*\*`{SETUP}`\*\*。?\s*(.+)$", guide, re.MULTILINE)
    if start is None:
        raise ValueError(f"{path.name} has no {SETUP} instruction")
    steps = [(SETUP, plain_text(start[1]))]
    steps.extend((step, plain_text(body)) for step, body in STEP.findall(guide))
    ids = [step for step, _ in steps]
    if len(set(ids)) != len(ids) or any(not body for _, body in steps):
        raise ValueError(f"{path.name} has duplicate or empty checks")
    if {step.split("-")[0] for step in ids[1:]} != {"E037", "E146"}:
        raise ValueError(f"{path.name} must include both E037 and E146")
    return steps


def proof_sha(value):
    if not re.fullmatch(r"[0-9a-f]{64}", value, re.IGNORECASE | re.ASCII):
        raise argparse.ArgumentTypeError("expected a 64-digit SHA-256 digest")
    return value.lower()


def git_revision(value):
    if not re.fullmatch(r"[0-9a-f]{7,64}", value, re.IGNORECASE | re.ASCII):
        raise argparse.ArgumentTypeError("expected a Git commit of 7 to 64 hexadecimal digits")
    return value.lower()


def label(value):
    if not (value.strip() and len(value) <= 80 and value.isprintable()):
        raise argparse.ArgumentTypeError("expected a nonempty label of up to 80 printable characters")
    return value.strip()


def csp_hash(text):
    digest = hashlib.sha256(text.encode("utf-8")).digest()
    return "sha256-" + base64.b64encode(digest).decode("ascii")


def script_data(data):
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return payload.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def generate(guides, candidate, apk_defaults):
    translated = {lang: extract_steps(guides / f"ANDROID-FIELD.{lang}.md") for lang in SUPPORTED_LANGUAGES}
    ids = [step for step, _ in translated["zh-CN"]]
    if ids != [step for step, _ in translated["en"]]:
        raise ValueError("the Chinese and English guides have different check IDs or order")
    texts = {lang: dict(rows) for lang, rows in translated.items()}
    steps = [{"id": step, "instructions": {lang: texts[lang][step] for lang in SUPPORTED_LANGUAGES}} for step in ids]
    data = {"candidate": candidate, "apkDefaults": apk_defaults, "steps": steps}
    template = Template((TOOL / "record.html").read_text(encoding="utf-8"))
    style = (TOOL / "record.css").read_text(encoding="utf-8")
    script = "\n".join((TOOL / name).read_text(encoding="utf-8") for name in ("receipt.js", "record.js"))
    return template.substitute(
        data=script_data(data), style=style, script=script, style_hash=csp_hash(style), script_hash=csp_hash(script),
    )


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="write a new standalone HTML file")
    parser.add_argument("--version", required=True, type=label, help="candidate product version")
    parser.add_argument("--revision", required=True, type=git_revision, help="candidate Git commit")
    parser.add_argument("--archive-sha256", required=True, type=proof_sha, help="Linux runtime archive digest")
    parser.add_argument("--executable-sha256", type=proof_sha, help="Rust runtime executable digest")
    parser.add_argument("--apk-version", type=label, default="2.7.1-aster.78")
    parser.add_argument("--apk-version-code", type=label, default="78")
    parser.add_argument("--apk-package", type=label, default="space.tcymc.astering")
    parser.add_argument("--apk-sha256", type=proof_sha, default=None)
    parser.add_argument("--signer-sha256", type=proof_sha, default=None, help="APK signing certificate digest")
    parser.add_argument("--guides", type=Path, default=GUIDES, help="directory containing both Android field guides")
    args = parser.parse_args(argv)
    candidate = {
        "version": args.version, "revision": args.revision, "archiveSha256": args.archive_sha256,
        "executableSha256": args.executable_sha256 or "",
    }
    apk_defaults = {
        "apkPackage": args.apk_package, "apkVersion": args.apk_version, "apkVersionCode": args.apk_version_code,
        "apkSha256": args.apk_sha256 or "", "apkSigningCertSha256": args.signer_sha256 or "",
    }
    try:
        html = generate(args.guides, candidate, apk_defaults)
        with args.output.open("x", encoding="utf-8") as file:
            file.write(html)
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
