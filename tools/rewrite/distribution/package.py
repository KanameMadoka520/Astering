"""Deterministic local runtime archives. No source tree, caches, data or secrets as inputs."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import tarfile

SCHEMA = "astering.runtime.1"
INVENTORY = {
    "site/credits/COMPONENTS.json": "manifest_bytes",
    "site/credits/THIRD-PARTY-NOTICES.txt": "notice_bytes",
    "site/credits/RUST-STD-COPYRIGHT.html.txt": "rust_copyright_bytes",
}
ROOT_FILES = {"astering", "LICENSE", "Dockerfile", "RECORD.json"}
WEB_FILES = {"favicon.ico", "manifest.webmanifest", "index.html", "sw.js", "web-version.json"}
EXTENSIONS = {
    "assets": {".js", ".css", ".woff2", ".webp", ".svg", ".png", ".json", ".wasm", ".glb"},
    "credits": {".txt"},
    "images": {".svg", ".png", ".webp", ".ico"},
}
PDF_FONT = re.compile(r"site/assets/NotoSansSC-[a-zA-Z0-9_-]{8}\.ttf")
ENCODED = re.compile(
    r"site/assets/[a-zA-Z0-9_][a-zA-Z0-9_.-]*-[a-zA-Z0-9_-]{8}\.(?:js|css)\.(?:br|gz)"
)
PDF_FONT_SHA256 = "a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da"
MAX_BYTES = 512 * 1024 * 1024


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def allowed(name):
    parts = PurePosixPath(name).parts
    if (
        not parts
        or "/".join(parts) != name
        or any(not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", p) for p in parts)
    ):
        return False
    if len(parts) == 1:
        return name in ROOT_FILES
    if parts[0] != "site":
        return False
    if len(parts) == 2:
        return parts[1] in WEB_FILES
    return (
        PDF_FONT.fullmatch(name) is not None
        or name == "site/credits/COMPONENTS.json"
        or ENCODED.fullmatch(name) is not None
        or PurePosixPath(name).suffix in EXTENSIONS.get(parts[1], set())
    )


def verify_encodings(files):
    for name in files:
        if not ENCODED.fullmatch(name):
            continue
        base = name[:-3]
        check(
            base in files
            and base + ".gz" in files
            and base + ".br" in files
            and 0 < files[name]["size"] < files[base]["size"],
            "Incomplete or oversized asset encoding",
        )


def verify_pdf_font(name, checksum):
    if PDF_FONT.fullmatch(name):
        check(checksum == PDF_FONT_SHA256, "Unexpected PDF font checksum")


def describe(root):
    files = {}
    for item in sorted(root.rglob("*")):
        check(not item.is_symlink(), "Symlink in runtime")
        if item.is_dir():
            continue
        name = item.relative_to(root).as_posix()
        check(item.is_file() and allowed(name), f"Invalid runtime entry {name}")
        checksum = sha(item)
        verify_pdf_font(name, checksum)
        files[name] = {"size": item.stat().st_size, "sha256": checksum}
    verify_encodings(files)
    return files


def verify_site(site, version):
    """Match published files to Vite, service worker, app version and manifest."""

    def read(path):
        return json.loads((site / path).read_text())

    check(read("web-version.json") == {"version": version}, "Client/server version mismatch")
    manifest = read("manifest.webmanifest")
    check(manifest["name"] == "Astering" and manifest["scope"] == "/", "Unexpected application")
    for icon in manifest["icons"]:
        src = icon["src"].removeprefix("/")
        check(allowed("site/" + src) and (site / src).is_file(), "Missing application icon")
    vite = read(".vite/manifest.json")
    check(vite["index.html"]["isEntry"], "Missing Vite entry")
    for resource in vite.values():
        for path in [resource["file"], *resource.get("css", []), *resource.get("assets", [])]:
            check(allowed("site/" + path) and (site / path).is_file(), f"Missing Vite asset {path}")
            if PDF_FONT.fullmatch("site/" + path):
                verify_pdf_font("site/" + path, sha(site / path))
        for key in resource.get("imports", []) + resource.get("dynamicImports", []):
            check(key in vite, "Missing Vite module")
    html = (site / "index.html").read_text()
    check(vite["index.html"]["file"] in html, "HTML is from another bundle")
    sw = (site / "sw.js").read_text().splitlines()[0]
    check(sw.startswith("const build = ") and sw.endswith(";"), "Worker lacks the build manifest")
    build = json.loads(sw.removeprefix("const build = ")[:-1])
    check(build["version"] == version, "Mismatched worker")
    assets = sorted(
        p.relative_to(site).as_posix()
        for p in (site / "assets").rglob("*")
        if p.is_file() and not ENCODED.fullmatch("site/" + p.relative_to(site).as_posix())
    )
    check(assets and build["files"] == assets, "Worker inventory is incomplete")
    return build["id"]


def verify_inventory(files, metadata):
    # Older development archives have neither a manifest nor the new headers.
    if "inventory" not in metadata and INVENTORY.keys().isdisjoint(files):
        return
    counts = metadata.get("inventory")
    check(
        isinstance(counts, dict)
        and counts.keys() == set(INVENTORY.values()) | {"components", "with_issues"}
        and all(type(value) is int and value >= 0 for value in counts.values())
        and counts["components"] > 0
        and counts["with_issues"] <= counts["components"]
        and counts["manifest_bytes"] > 0
        and counts["notice_bytes"] > 0,
        "Missing or malformed component inventory",
    )
    for path, key in INVENTORY.items():
        check(
            files.get(path, {}).get("size", 0) == counts[key],
            "Inconsistent component notice " + path,
        )


def archive(root, destination, metadata):
    records = describe(root)
    verify_inventory(records, metadata)
    check("RECORD.json" not in records, "Refusing to overwrite an existing record")
    record = dict(schema=SCHEMA, **metadata, files=records)
    (root / "RECORD.json").write_text(json.dumps(record, sort_keys=True, indent=2) + "\n")
    with destination.open("xb") as packed:
        with gzip.GzipFile(filename="", mode="wb", fileobj=packed, mtime=0) as zipped:
            with tarfile.open(fileobj=zipped, mode="w|", format=tarfile.PAX_FORMAT) as tar:
                for name in sorted([*records, "RECORD.json"]):
                    file = root / name
                    info = tarfile.TarInfo(name)
                    info.mode = 0o555 if name == "astering" else 0o444
                    info.size = file.stat().st_size
                    info.mtime = record["epoch"]
                    with file.open("rb") as body:
                        tar.addfile(info, body)
    verify(destination, metadata["revision"])
    return sha(destination)


def verify(path, revision, digest=None):
    """Check integrity without extracting or running any archive member."""
    check(re.fullmatch(r"[0-9a-f]{40}", revision), "Expected a full Git commit")
    if digest is not None:
        check(
            re.fullmatch("[0-9a-f]{64}", digest) and sha(path) == digest, "Wrong archive checksum"
        )
    epoch = None
    size = 0
    files, record = {}, None
    with tarfile.open(path, mode="r|gz") as tar:
        for member in tar:
            name = member.name
            check(allowed(name) and member.isreg() and not member.issparse(), "Unexpected entry")
            check(member.mode == (0o555 if name == "astering" else 0o444), "Unexpected file mode")
            check(member.uid == member.gid == 0, "Invalid ownership")
            if epoch is None:
                epoch = member.mtime
            check(member.mtime == epoch, "Inconsistent build clock")
            size += member.size
            check(
                len(files) < 20000 and 0 < member.size <= size <= MAX_BYTES, "Invalid runtime size"
            )
            body = tar.extractfile(member)
            if name == "RECORD.json":
                check(record is None and member.size < 4194304, "Invalid record")
                record = json.loads(body.read())
            else:
                check(name not in files, "Duplicate entry")
                checksum = hashlib.sha256()
                for block in iter(lambda: body.read(65536), b""):
                    checksum.update(block)
                file_digest = checksum.hexdigest()
                verify_pdf_font(name, file_digest)
                files[name] = {"size": member.size, "sha256": file_digest}
    check(record is not None and record["schema"] == SCHEMA, "Unknown archive format")
    check(record["revision"] == revision and record["epoch"] == epoch, "Wrong source snapshot")
    required = (ROOT_FILES - {"RECORD.json"}) | {"site/" + name for name in WEB_FILES}
    check(required <= files.keys() and record["files"] == files, "Runtime inventory mismatch")
    verify_inventory(files, record)
    verify_encodings(files)
    return record


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Check a local bundle without extracting it.")
    parser.add_argument("archive", type=Path)
    parser.add_argument("--commit", required=True, help="Full expected Git commit")
    parser.add_argument("--sha256", required=True, help="Expected SHA-256 from the build")
    args = parser.parse_args()
    record = verify(args.archive, args.commit, args.sha256)
    print(record["version"], record["revision"], record["platform"], len(record["files"]))
