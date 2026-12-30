"""Generate a deterministic, offline component and attribution inventory."""

import argparse
from collections import defaultdict, deque
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tomllib

from upstream_credits import (
    EMOJI_NOTICE, PDF_NOTICE, PROVENANCE, VIEWER_NOTICE, VIEWER_PROVENANCE,
    V81_COMPAT, checked_json, pdf_instances, viewer_proof,
)


MODULES_SCHEMA = "astering.web-modules.1"
SCHEMA = "astering.components.1"
COMPONENTS = "COMPONENTS.json"
NOTICES = "THIRD-PARTY-NOTICES.txt"
RUST_COPYRIGHT = "RUST-STD-COPYRIGHT.html.txt"
JS_OUTPUT = re.compile(r"assets/[\w.-]+\.js", re.ASCII)
LICENSE_NAME = re.compile(
    r"^(?:licen[cs]es?|copying|copyright|notice|unlicense|third-party-license)(?:[^a-z]|$)", re.I
)
NPM_NAME = r"(?:@[a-zA-Z0-9._-]+/)?[a-zA-Z0-9._-]+"
TARGETS = {"x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu"}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_hash(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def fail(message):
    raise ValueError(message)


def cargo_metadata(server, target, *, env=None):
    if target not in TARGETS:
        fail("Unsupported Linux target")
    if env is None:
        env = {
            key: os.environ[key]
            for key in ("PATH", "HOME", "RUSTUP_HOME", "CARGO_HOME", "RUSTC", "RUSTUP_TOOLCHAIN")
            if key in os.environ
        }
    def run(*command):
        return subprocess.run(
            command, cwd=server, env={**env, "CARGO_NET_OFFLINE": "true"},
            check=True, capture_output=True, timeout=120,
        ).stdout

    rustc = env.get("RUSTC", "rustc")
    sysroot = Path(os.fsdecode(run(rustc, "--print", "sysroot").rstrip()))
    version = run(rustc, "--version").decode().split()[1]
    return {
        "target": target,
        "metadata": json.loads(run(
            "cargo", "metadata", "--offline", "--locked", "--format-version", "1",
            "--filter-platform", target,
        )),
        "std": {"version": version, "doc": sysroot / "share/doc/rust"},
    }


def rust_graph(metadata, entry):
    packages = {package["id"]: package for package in metadata["packages"]}
    nodes = {node["id"]: node for node in metadata["resolve"]["nodes"]}
    roots = [
        key for key, package in packages.items()
        if Path(package["manifest_path"]).resolve() == entry and package["name"] == "astering"
    ]
    if len(roots) != 1:
        fail("Cargo metadata does not describe the frozen Astering entry")
    scopes = defaultdict(set)
    remaining = deque([(roots[0], "rust-runtime")])
    while remaining:
        key, scope = remaining.popleft()
        if scope in scopes[key]:
            continue
        scopes[key].add(scope)
        for edge in nodes[key]["deps"]:
            dependency = packages[edge["pkg"]]
            proc = any("proc-macro" in target["kind"] for target in dependency["targets"])
            for relation in edge["dep_kinds"]:
                kind = relation["kind"]
                if kind in (None, "build"):
                    next_scope = "rust-build" if proc or kind == "build" else scope
                    remaining.append((edge["pkg"], next_scope))
    return [(packages[key], sorted(value)) for key, value in scopes.items() if packages[key]["source"]]


def rust_lock(path):
    lock = tomllib.loads(path.read_text())
    return {
        (package["name"], package["version"], package["source"]): package.get("checksum")
        for package in lock["package"] if "source" in package
    }


def npm_lock(path):
    """Read the exact package identity and integrity in pnpm v9 package records."""
    data = path.read_text()
    if not re.search(r"^lockfileVersion: ['\"]?9\.0['\"]?$", data, re.M):
        fail("Expected a pnpm v9 lockfile")
    match = re.search(r"^packages:\n(.*?)(?=^\S|\Z)", data, re.M | re.S)
    if not match:
        fail("Missing pnpm package records")
    locked = {}
    entry = re.compile(rf"^  '?({NPM_NAME})@([^'\s:]+)'?:[^\n]*\n((?: {{4}}[^\n]*\n|\n)*)", re.M)
    for package in entry.finditer(match[1]):
        integrity = re.search(r"\bintegrity: ([a-z0-9-]+[A-Za-z0-9/+]+={0,2})(?=[,}\s])", package[3])
        locked[package[1], package[2]] = integrity[1] if integrity else None
    if not locked:
        fail("No pnpm package identities found")
    return locked


def contained(root, path):
    resolved = path.resolve(strict=True)
    if not resolved.is_relative_to(root) or not resolved.is_file():
        fail("Unexpected path in a component source")
    return resolved


def license_files(root, declared=None):
    candidates = sorted(path for path in root.iterdir() if path.is_file() and LICENSE_NAME.match(path.name))
    for folder in ("LICENSES", "licenses"):
        candidates.extend(path for path in (root / folder).glob("*.txt") if path.is_file())
    if declared:
        candidates.append(root / declared)
    result = {}
    for path in candidates:
        if path.is_file():
            resolved = contained(root, path)
            result[resolved.relative_to(root).as_posix()] = resolved
    return result


def declaration(metadata):
    value = metadata.get("license")
    if isinstance(value, dict):
        value = value.get("type")
    return value if isinstance(value, str) and value else None


class Inventory:
    def __init__(self, site):
        self.credits = site / "credits"
        self.entries = []
        self.texts = {}
        self.existing = {
            file_hash(path): path.name
            for path in sorted(self.credits.glob("*.txt"))
            if path.name != NOTICES and not path.is_symlink() and path.is_file()
        }

    def text(self, path, label, owner):
        data = path.read_bytes()
        if not data or len(data) > 1024 * 1024 or b"\0" in data:
            fail("Invalid size or format for a local attribution text")
        digest = sha256(data)
        reference = {"name": label, "sha256": digest}
        if digest in self.existing:
            return {**reference, "path": self.existing[digest]}
        _, names = self.texts.setdefault(digest, (data, set()))
        names.add((owner, label))
        return {**reference, "path": NOTICES, "section": digest}

    def add(self, component, files=(), issues=()):
        record = dict(component)
        record["texts"] = record.get("texts", []) + [
            self.text(path, label, record["id"]) for label, path in sorted(files)
        ]
        record["issues"] = sorted(set(issues))
        self.entries.append(record)

    def output(self, inputs, target, rust_copyright=None):
        if len({row["id"] for row in self.entries}) != len(self.entries):
            fail("Component identity is ambiguous")
        report = {
            "schema": SCHEMA,
            "target": target,
            "inputs": inputs,
            "components": sorted(self.entries, key=lambda row: row["id"]),
        }
        header = (
            "Astering runtime distribution component notices\n"
            "Component identities, delivered paths, and open provenance findings "
            "are in COMPONENTS.json. Existing individual notices remain beside this file.\n"
        ).encode()
        sections = [header]
        for digest, (data, labels) in sorted(self.texts.items()):
            names = "\n".join(f"{owner} — {label}" for owner, label in sorted(labels))
            sections.extend((f"\n--- SHA-256 {digest} ---\n{names}\n\n".encode(), data, b"\n"))
        notices = b"".join(sections)
        manifest = (json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()
        destinations = [(self.credits / COMPONENTS, manifest), (self.credits / NOTICES, notices)]
        if rust_copyright is not None:
            destinations.append((self.credits / RUST_COPYRIGHT, rust_copyright))
        if any(path.exists() or path.is_symlink() for path, _ in destinations):
            fail("Refusing to overwrite an existing component inventory")
        for path, data in destinations:
            with path.open("xb") as handle:
                handle.write(data)
        return {
            "components": len(self.entries),
            "with_issues": sum(bool(item["issues"]) for item in self.entries),
            "manifest_bytes": len(manifest),
            "notice_bytes": len(notices),
            "rust_copyright_bytes": len(rust_copyright or b""),
        }


def rust_notices(server, supplements, name, version, checksum):
    """Some crates omit the workspace notice from the published archive."""
    entry = supplements.get(f"{name}@{version}")
    if entry is None:
        return {}, {}
    if not checksum or entry["checksum"] != checksum:
        fail("Rust notice does not match the locked archive")
    files, origins = {}, {}
    for label, notice in entry["files"].items():
        if not re.fullmatch(r"[A-Za-z0-9._-]+\.txt", label):
            fail("Invalid Rust notice filename")
        path = contained(server, server / "notices" / label)
        if file_hash(path) != notice["sha256"] or not notice["url"].startswith("https://"):
            fail("Rust attribution source or text differs from the frozen record")
        files[label] = path
        origins[label] = notice["url"]
    return files, origins


def add_rust(inventory, source, cargo):
    server = source / "server"
    lock = rust_lock(server / "Cargo.lock")
    supplements = json.loads(contained(server, server / "notices/cargo.json").read_bytes())
    for package, scopes in rust_graph(cargo["metadata"], server / "crates/app/Cargo.toml"):
        name, version, origin = (package[key] for key in ("name", "version", "source"))
        identity = name, version, origin
        if identity not in lock:
            fail("Cargo metadata package missing from Cargo.lock")
        root = Path(package["manifest_path"]).resolve(strict=True).parent
        files = license_files(root, package.get("license_file"))
        origins = {}
        if not files:
            files, origins = rust_notices(server, supplements, name, version, lock[identity])
        issues = []
        if declaration(package) is None:
            issues.append("license-declaration-unavailable")
        if not files:
            issues.append("license-text-unavailable")
        inventory.add({
            "id": f"cargo:{name}@{version}",
            "version": version,
            "license": declaration(package),
            "scopes": scopes,
            "source": "Cargo.lock",
            "checksum": lock[identity],
            **({"notice_sources": origins} if origins else {}),
        }, files.items(), issues)


def add_standard_library(inventory, std):
    version = std.get("version")
    reference = "share/doc/rust/COPYRIGHT-library.html"
    copyright = None
    component = {
        "id": "toolchain:rust-std",
        "version": version,
        "license": "MIT OR Apache-2.0",
        "scopes": ["rust-runtime"],
        "source": f"Rust sysroot/{reference}",
        "artifacts": ["astering"],
    }
    files = []
    if "doc" in std:
        root = Path(std["doc"])
        if (root / "COPYRIGHT-library.html").is_file():
            path = contained(root.resolve(), root / "COPYRIGHT-library.html")
            copyright = path.read_bytes()
            if not copyright or len(copyright) > 10 * 1024 * 1024 or b"\0" in copyright:
                fail("Invalid Rust standard library copyright document")
        for name in ("MIT.txt", "Apache-2.0.txt"):
            path = root / "licenses" / name
            if path.is_file():
                files.append((name, contained(root.resolve(), path)))
    if copyright is not None:
        component["texts"] = [{
            "name": "Rust standard library upstream copyright notices",
            "path": RUST_COPYRIGHT,
            "sha256": sha256(copyright),
        }]
    inventory.add(component, files, [] if copyright is not None else ["license-text-unavailable"])
    return copyright


def npm_root(web, module):
    parts = PurePosixPath(module).parts
    if not parts or parts[0] != "node_modules":
        return None
    last = max(index for index, name in enumerate(parts) if name == "node_modules")
    if last + 1 == len(parts) or ".." in parts:
        fail("Invalid npm module path")
    end = last + (3 if parts[last + 1].startswith("@") else 2)
    root = web.joinpath(*parts[:end]).resolve()
    if not root.is_relative_to((web / "node_modules").resolve()):
        fail("npm package escapes the installed dependencies")
    return root


def web_modules(web, site, sidecar):
    if sidecar.get("schema") != MODULES_SCHEMA:
        fail("Unknown Vite module inventory")
    chunks = sidecar["chunks"]
    actual = {path.relative_to(site).as_posix() for path in site.rglob("*.js") if path.is_file()}
    if "sw.js" not in actual or actual != chunks.keys() or any(
        name != "sw.js" and not JS_OUTPUT.fullmatch(name) for name in actual
    ):
        fail("Vite module inventory differs from the delivered chunks")
    installed = defaultdict(set)
    in_tree = defaultdict(set)
    for name, info in chunks.items():
        path = contained(site, site / name)
        if file_hash(path) != info["sha256"]:
            fail(f"Vite module inventory hash differs for {name}")
        for entry in info["modules"]:
            module = entry["id"]
            if entry["rendered"] == 0:
                continue
            root = npm_root(web, module)
            if root:
                installed[root].add(name)
            else:
                in_tree[module].add(name)
    if not installed:
        fail("Vite module inventory has no delivered npm components")
    return installed, in_tree


def add_web(inventory, source, site, sidecar, provenance=None):
    web = source / "web"
    locked = npm_lock(web / "pnpm-lock.yaml")
    installed, in_tree = web_modules(web, site, sidecar)
    packages = {}
    for root, chunks in installed.items():
        metadata = json.loads(contained(root, root / "package.json").read_text())
        key = metadata["name"], metadata["version"]
        if key not in locked:
            fail(f"Vite emitted an npm package absent from pnpm-lock.yaml: {key[0]}")
        packages.setdefault(key, []).append((root, metadata, chunks))
    for (name, version), selections in sorted(packages.items()):
        artifacts = set().union(*(row[2] for row in selections))
        root, metadata, _ = selections[0]
        texts = {
            (label, file_hash(file)): file
            for directory, _, _ in selections
            for label, file in license_files(directory).items()
        }
        issues = [] if texts else ["license-text-unavailable"]
        license_value = declaration(metadata)
        if license_value is None:
            issues.append("license-declaration-unavailable")
        inventory.add({
            "id": f"npm:{name}@{version}",
            "version": version,
            "license": license_value,
            "scopes": ["web-runtime"],
            "source": "pnpm-lock.yaml and Vite chunks",
            "integrity": locked[name, version],
            "artifacts": sorted(artifacts),
        }, ((key[0], path) for key, path in texts.items()), issues)
        if name == "pdfmake":
            add_pdf(inventory, web, root, artifacts, provenance)
    for name in ("vite", "rolldown"):
        helpers = sorted(module for module in in_tree if module.startswith(name + "/"))
        if not helpers:
            continue
        # Record the small emitted runtime helpers, not the build tool's other inputs.
        root = (web / "node_modules/vite").resolve()
        if name == "rolldown":
            root = (root.parent / name).resolve()
        metadata = json.loads(contained(root, root / "package.json").read_text())
        version = metadata["version"]
        if metadata["name"] != name or (name, version) not in locked:
            fail("Generated browser runtime helper missing from pnpm-lock.yaml")
        texts = license_files(root)
        inventory.add({
            "id": f"generated:{name}@{version}",
            "version": version,
            "license": declaration(metadata),
            "scopes": ["web-runtime"],
            "source": "Vite emitted runtime helpers",
            "helpers": helpers,
            "integrity": locked[name, version],
            "artifacts": sorted(set().union(*(in_tree[helper] for helper in helpers))),
        }, texts.items(), [] if texts else ["license-text-unavailable"])
    return in_tree


def embedded_candidates(web, name, files):
    roots = (web / "node_modules" / ".pnpm").glob("*/node_modules/" + name)
    matches = {}
    directory = (web / "node_modules").resolve()
    for path in roots:
        root = path.resolve()
        if not root.is_relative_to(directory) or not (root / "package.json").is_file():
            continue
        data = json.loads(contained(root, root / "package.json").read_text())
        if data.get("name") != name:
            continue
        if all(
            (root / file).is_file()
            and contained(root, root / file).read_bytes() == content
            for file, content in files.items()
        ):
            matches[data["version"]] = (root, data)
    return matches


def origin_notice(inventory, filename, provenance):
    location = contained(inventory.credits, inventory.credits / filename)
    if file_hash(location) != provenance["notice_sha256"]:
        fail(f"Upstream attribution bytes differ for {filename}")
    return location


def add_pdf(inventory, web, root, artifacts, provenance):
    distribution = root / "build/pdfmake.js"
    evidence = root / "build/pdfmake.js.map"
    if not evidence.is_file():
        if provenance:
            fail("Missing pdfmake source map for the verified release")
        inventory.add({
            "id": "embedded:pdfmake",
            "scopes": ["web-runtime"],
            "artifacts": sorted(artifacts),
        }, issues=["embedded-source-inventory-unavailable"])
        return
    map_data = contained(root, evidence).read_bytes()
    map_hash = sha256(map_data)
    script_hash = file_hash(contained(root, distribution))
    sources = json.loads(map_data)["sources"]
    packages = pdf_instances(map_data)
    verified_rows = provenance["instances"] if provenance else {}
    if provenance:
        if (
            provenance["map_sha256"] != map_hash
            or provenance["patched_script_sha256"] != script_hash
            or len(packages) != provenance["package_instances"]
            or not verified_rows.keys() <= packages.keys()
        ):
            fail("PDF bundle has changed since the verified upstream review")
        notice = origin_notice(inventory, PDF_NOTICE, provenance)
    for instance, files in sorted(packages.items()):
        name = instance.rsplit("/node_modules/", 1)[-1]
        row = verified_rows.get(instance)
        version, metadata, texts = None, {}, {}
        issues = []
        details = {}
        if row:
            if {path: sha256(content) for path, content in files.items()} != row["sources"]:
                fail(f"PDF source set has changed since the verified upstream review: {instance}")
            version, metadata = row["version"], {"license": row["license"]}
            details = {
                "comparison": row["method"],
                "upstream_archive_candidates": [
                    {"version": record["version"], "integrity": record["integrity"]}
                    for record in row["archives"]
                ],
            }
            if any(record["texts"] for record in row["archives"]) or row.get("copyright_headers"):
                texts[f"{instance} upstream notices"] = notice
            if row.get("notice_gap"):
                issues.append("license-text-unavailable")
                details["notice_gap"] = row["notice_gap"]
        else:
            verified = embedded_candidates(web, name, files)
            if len(verified) == 1:
                version, (directory, metadata) = next(iter(verified.items()))
                texts = license_files(directory)
        if version is None:
            issues.append("embedded-version-unverified")
        if not texts:
            credit = inventory.credits / f"{name}-LICENSE.txt"
            if "/" not in name and credit.is_file():
                texts[credit.name] = contained(inventory.credits, credit)
            else:
                issues.append("license-text-unavailable")
        inventory.add({
            "id": f"embedded:pdfmake:{instance}",
            "version": version,
            "license": declaration(metadata),
            "scopes": ["web-runtime"],
            "source": "pdfmake/build/pdfmake.js.map",
            "source_map_sha256": map_hash,
            "artifacts": sorted(artifacts),
            **details,
        }, texts.items(), issues)
    if any("/src/3rd-party/svg-to-pdfkit/source.js" in path for path in sources):
        license_path = root / "src/3rd-party/svg-to-pdfkit/LICENSE"
        data = json.loads((root / "package.json").read_text())
        vendored = data.get("devDependencies", {}).get("svg-to-pdfkit", "")
        commit = re.fullmatch(r"github:alafr/SVG-to-PDFKit#([a-f0-9]{40})", vendored)
        files = [("SVG-to-PDFKit LICENSE", contained(root, license_path))] if license_path.is_file() else []
        inventory.add({
            "id": "embedded:pdfmake:svg-to-pdfkit",
            "scopes": ["web-runtime"],
            "source": "pdfmake/src/3rd-party/svg-to-pdfkit",
            "revision_declared_by_pdfmake": commit[1] if commit else None,
            "artifacts": sorted(artifacts),
        }, files, [] if files else ["license-text-unavailable"])
    inventory.add({
        "id": "asset:pdfmake-browser-bundle",
        "scopes": ["web-runtime"],
        "source": "web/patches/pdfmake-0.3.13.patch",
        "source_sha256": script_hash,
        "source_map_sha256": map_hash,
        **({"published_source_sha256": provenance["script_sha256"]} if provenance else {}),
        "artifacts": sorted(artifacts),
    })


def copied_asset(site, pattern, source):
    artifacts = sorted(site.glob(pattern))
    for path in artifacts:
        if file_hash(contained(site, path)) != file_hash(source):
            fail(f"Attributed asset differs from the frozen source: {path.name}")
    return [path.relative_to(site).as_posix() for path in artifacts]


def add_assets(inventory, source, site, in_tree, emoji_proof=None):
    rows = (
        ("anybody", "assets/anybody-*.woff2", "web/src/art/anybody.woff2",
         "OFL-1.1", ("anybody-LICENSE.txt",), ()),
        ("martian-mono", "assets/martian-mono-*.woff2", "web/src/art/martian-mono.woff2",
         "OFL-1.1", ("martian-mono-LICENSE.txt",), ()),
        ("noto-sans-sc", "assets/NotoSansSC-*.ttf", "assets/public/fonts/NotoSansSC.ttf",
         "OFL-1.1", ("OFL-NotoSansSC.txt",), ()),
        ("yhmx-station-image", "assets/scene-01-*.webp", "web/src/art/scene-01.webp",
         "CC-BY-NC-4.0", ("YHMX.txt", "CC-BY-NC-4.0.txt"), ()),
        ("yhmx-notebook-recorder", "assets/field-recorder-????????.webp", "web/src/notes/field-recorder.webp",
         "CC-BY-NC-4.0", ("YHMX.txt", "YHMX-MIT.txt", "CC-BY-NC-4.0.txt"), ()),
        ("yhmx-notebook-recorder-compact", "assets/field-recorder-sm-*.webp", "web/src/notes/field-recorder-sm.webp",
         "CC-BY-NC-4.0", ("YHMX.txt", "YHMX-MIT.txt", "CC-BY-NC-4.0.txt"), ()),
        ("astering-orbit", "assets/assistant-orbit-*.svg", "assets/arona/assistant-orbit.svg",
         "AGPL-3.0-or-later", (), ()),
        ("emoji-index", "assets/emojis-*.json", "assets/public/emojis.json",
         None, (), ("asset-provenance-unavailable", "license-text-unavailable")),
    )
    attributed = set()
    for name, pattern, reference, license_value, credit_names, initial_issues in rows:
        if not list(site.glob(pattern)):
            continue
        path = contained(source, source / reference)
        matched = copied_asset(site, pattern, path)
        attributed.update(matched)
        if name == "emoji-index" and emoji_proof:
            add_emoji(inventory, path, matched, emoji_proof)
            continue
        texts, issues = [], list(initial_issues)
        for credit in credit_names:
            local = inventory.credits / credit
            if local.is_file():
                texts.append((credit, contained(inventory.credits, local)))
            else:
                issues.append("attribution-text-unavailable")
        if name == "anybody":
            matched.extend(in_tree.get("src/shell/Brand.svelte", ()))
        inventory.add({
            "id": f"asset:{name}",
            "license": license_value,
            "scopes": ["web-runtime"],
            "source": reference,
            "source_sha256": file_hash(path),
            "artifacts": sorted(set(matched)),
        }, texts, issues)
    geometry = sorted(in_tree.get("src/terrain/miniature.js", ()))
    relief = []
    for path in sorted((source / "web/src/workspace/relief").glob("*.webp")):
        relief.extend(copied_asset(site, f"assets/{path.stem}-*.webp", contained(source, path)))
    if geometry or relief:
        reference = source / "web/src/terrain/miniature.js"
        inventory.add({
            "id": "asset:yhmx-miniature-geometry",
            "version": "bf356537acc4a16eaa1f3c57a5946316db4f0755",
            "license": "MIT",
            "scopes": ["web-runtime"],
            "source": "web/src/terrain/miniature.js",
            "source_sha256": file_hash(contained(source, reference)),
            "artifacts": sorted(set(geometry + relief)),
        }, [(name, contained(inventory.credits, inventory.credits / name)) for name in ("YHMX.txt", "YHMX-MIT.txt")])
    brand = []
    brand_sources = [site / "favicon.ico", site / "images/brand/logo-mono.svg"]
    brand_sources.extend(sorted((site / "images/icons").glob("*.png")))
    for path in brand_sources:
        if path.is_file():
            relative = path.relative_to(site).as_posix()
            brand.extend(copied_asset(site, relative, contained(source, source / "assets/public" / relative)))
    if brand:
        inventory.add({
            "id": "asset:astering-brand",
            "scopes": ["web-runtime"],
            "source": "docs/brand-identity.md",
            "artifacts": sorted(brand),
        })
    for name in ("worker/sw.ts", "src/notes/livePcmCapture.js"):
        artifacts = in_tree.get(name, set())
        if not artifacts:
            fail(f"Missing delivered first-party script: {name}")
        source_path = contained(source, source / "web" / name)
        # The worklet JS is copied, while sw.ts is transformed and given an asset list.
        if name.endswith(".js"):
            digest = file_hash(source_path)
            raw = [item for item in artifacts if file_hash(site / item) == digest]
            if len(raw) != 1:
                fail("Emitted AudioWorklet bytes differ from the frozen source")
        inventory.add({
            "id": f"script:{name}",
            "scopes": ["web-runtime"],
            "source": f"web/{name}",
            "source_sha256": file_hash(source_path),
            "artifacts": sorted(artifacts),
        })
    for path in sorted((site / "assets").rglob("*")):
        if path.suffix not in {".ttf", ".woff", ".woff2", ".otf", ".wasm", ".glb"}:
            continue
        name = path.relative_to(site).as_posix()
        if name not in attributed:
            inventory.add({
                "id": f"asset:unidentified:{name}",
                "scopes": ["web-runtime"],
                "artifacts": [name],
                "source_sha256": file_hash(contained(site, path)),
            }, issues=["asset-provenance-unavailable", "license-text-unavailable"])


def add_emoji(inventory, path, artifacts, proof):
    digest = file_hash(path)
    if digest != proof["local_sha256"]:
        fail("Frozen emoji index has changed since the verified upstream review")
    notice = origin_notice(inventory, EMOJI_NOTICE, proof)
    wrapper, base = proof["archive"], proof["upstream_archive"]
    inventory.add({
        "id": "asset:emoji-index",
        "version": wrapper["version"],
        "license": "Apache-2.0",
        "scopes": ["web-runtime"],
        "source": "assets/public/emojis.json",
        "source_sha256": digest,
        "upstream_package": wrapper["package"],
        "upstream_integrity": wrapper["integrity"],
        "upstream_sha256": proof["index_sha256"],
        "upstream_change": "one final LF",
        "artifacts": artifacts,
    }, [(f"{wrapper['package']} upstream LICENSE", notice)])
    inventory.add({
        "id": f"embedded:emoji:{base['package']}",
        "version": base["version"],
        "license": "MIT",
        "scopes": ["web-runtime"],
        "source": "emojibase-data en/data.json and en/shortcodes/emojibase.json",
        "upstream_inputs": proof["upstream_inputs"],
        "upstream_integrity": base["integrity"],
        "artifacts": artifacts,
    }, [(f"{base['package']} upstream LICENSE", notice)])


def add_viewers(inventory, source, proof=None):
    original_api = Path("pkg/routes/api")
    api = source / V81_COMPAT / original_api
    # The frozen JS matched byte-for-byte against these versioned upstream archives.
    viewers = (
        ("redoc", "2.5.2", "v1/redoc/redoc.standalone.js",
         "6beb5aea23b71d09122ee35de8f326e38aec050e774f3bfba1f34e5c36608986",
         ("redoc-LICENSE.txt", "redoc.standalone.js.LICENSE.txt")),
        ("scalar", "1.44.20", "v2/scalar/scalar.standalone.js",
         "f349c815d31be09d11e386726da989e3af50c2f1885910764b51f5b0fae9e28e",
         ("scalar-LICENSE.txt",)),
    )
    notice = origin_notice(inventory, VIEWER_NOTICE, proof) if proof else None
    for name, version, relative, expected, credits in viewers:
        path = contained(source, api / relative)
        digest = file_hash(path)
        if digest != expected:
            fail(f"Update the verified version and attribution of the embedded {name} bundle")
        files = [(credit, contained(inventory.credits, inventory.credits / credit)) for credit in credits]
        component = {
            "id": f"embedded:docs:{name}",
            "version": version,
            "license": "MIT",
            "scopes": ["server-runtime"],
            "source": path.relative_to(source).as_posix(),
            "source_sha256": digest,
            "artifacts": ["astering"],
        }
        if not proof:
            inventory.add(component, files, ["embedded-source-inventory-unavailable"])
            continue

        evidence = proof["viewers"][name]
        if (evidence["source"], evidence["archive"]["version"], evidence["script_sha256"]) != (
            (original_api / relative).as_posix(), version, digest
        ):
            fail(f"The upstream evidence belongs to a different {name} bundle")
        component["archive"] = {
            "url": evidence["archive"]["url"], "integrity": evidence["archive"]["integrity"],
        }
        component["upstream_source_commit"] = evidence["source_commit"]
        component["module_evidence"] = {
            "archive_member": evidence["modules"], "sha256": evidence["modules_sha256"],
            "records": evidence["module_count"],
        }
        inventory.add(component, files + [(VIEWER_NOTICE, notice)])
        if name == "redoc":
            members = set(evidence["instances"].values())
        else:
            members = set(evidence["registry_packages"])
            for workspace in evidence["workspaces"].values():
                inventory.add({
                    "id": f"embedded:docs:{name}:{workspace['package']}@{workspace['version']}",
                    "version": workspace["version"], "license": workspace["license"],
                    "scopes": ["server-runtime"], "artifacts": ["astering"],
                    "embedded_in": component["id"], "source": workspace["manifest"]["url"],
                    "source_sha256": workspace["manifest"]["sha256"],
                }, files)
        for identity in sorted(members):
            if "#" in identity:
                key, commit = identity.split("#", 1)
                fork = evidence["git_dependencies"][key]
                inventory.add({
                    "id": f"embedded:docs:{name}:{identity}",
                    "version": fork["version"], "license": fork["license"],
                    "scopes": ["server-runtime"], "artifacts": ["astering"],
                    "embedded_in": component["id"], "source": fork["source"]["url"],
                    "source_sha256": fork["source"]["sha256"], "upstream_source_commit": commit,
                    "notice_sections": {"README license section": sha256(fork["attribution"].encode())},
                }, [(VIEWER_NOTICE, notice)], ["license-text-unavailable"])
                continue
            release = proof["packages"][identity]
            sections = dict(release["texts"])
            if "upstream_notice" in release:
                sections[release["upstream_notice"]["notice"]["url"]] = release["upstream_notice"]["notice"]["sha256"]
            issues = []
            license_name = release["license"] or release.get("license_from_text", {}).get("name")
            attribution = release.get("partial_attribution")
            texts = [(VIEWER_NOTICE, notice)] if sections or attribution else []
            extension = {}
            if name == "scalar" and identity == "neverpanic@0.0.5":
                # The next upstream tag added LICENSE without changing the shipped JS.
                # Preserve the actual embedded release and record the evidence separately.
                for filename, digest in (
                    ("neverpanic-upstream-0.0.6-LICENSE.txt",
                     "d653353747e9370b5a28e6e949763930bec86849fbd8baa20d4b416539403cdd"),
                    ("ADDITIONAL-THIRD-PARTY-NOTICES.txt",
                     "f333ceb91fb748f6c24287752b1a3e9d56b9f71745d0ab94139cd0a3838142b9"),
                    ("SPDX-MIT-reference.txt",
                     "b05785f9f18e6716bab63424b11454513b9943a222595b70411009202fc592b5"),
                ):
                    texts.append((filename, origin_notice(inventory, filename, {"notice_sha256": digest})))
                license_name = "MIT"
                extension["same_code_license"] = {
                    "version": "0.0.6",
                    "commit": "46d970d194d1b9e451d4bbc3279e7212d3a1803e",
                    "module": "dist/index.js",
                    "sha256": "0b0a8265a1d4a55e4824b5fda04f58798055249d5954765d223ca6d58ed3a0a2",
                }
            if not license_name:
                issues.append("license-declaration-unavailable")
            if not sections and not extension:
                issues.append("license-text-unavailable")
            inventory.add({
                "id": f"embedded:docs:{name}:{identity}",
                "version": release["version"], "license": license_name,
                "scopes": ["server-runtime"], "artifacts": ["astering"],
                "embedded_in": component["id"], "source": release["url"],
                "integrity": release["integrity"], "notice_sections": sections,
                **extension,
                **({"attribution_section": sha256(attribution["text"].encode())} if attribution else {}),
            }, texts, issues)


def generate(source, site, web_modules_path, cargo):
    """Write site/credits documents from a frozen build before archiving."""
    source = source.resolve(strict=True)
    site = site.resolve(strict=True)
    credits = site / "credits"
    if not credits.is_dir() or credits.is_symlink() or cargo.get("target") not in TARGETS:
        fail("Expected the built site credits directory and a supported Cargo target")
    module_data = json.loads(web_modules_path.read_bytes())
    proof_path = source / PROVENANCE
    provenance = checked_json(contained(source, proof_path)) if proof_path.is_file() else {}
    inventory = Inventory(site)
    add_rust(inventory, source, cargo)
    copyright = add_standard_library(inventory, cargo.get("std", {}))
    in_tree = add_web(inventory, source, site, module_data, provenance.get("pdfmake"))
    add_assets(inventory, source, site, in_tree, provenance.get("emoji"))
    viewer_path = source / VIEWER_PROVENANCE
    viewers = viewer_proof(contained(source, viewer_path)) if viewer_path.is_file() else None
    add_viewers(inventory, source, viewers)
    return inventory.output({
        "server/Cargo.lock": file_hash(source / "server/Cargo.lock"),
        "web/pnpm-lock.yaml": file_hash(source / "web/pnpm-lock.yaml"),
        "vite_chunk_inventory_sha256": file_hash(web_modules_path),
        **({PROVENANCE: file_hash(proof_path)} if provenance else {}),
        **({VIEWER_PROVENANCE: file_hash(viewer_path)} if viewers else {}),
    }, cargo["target"], copyright)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Frozen source tree, including installed Web packages")
    parser.add_argument("site", type=Path, help="Staged Vite web root")
    parser.add_argument("web_modules", type=Path, help="Vite credits sidecar")
    parser.add_argument("--target", choices=sorted(TARGETS), required=True)
    args = parser.parse_args()
    cargo = cargo_metadata(args.source / "server", args.target)
    print(json.dumps(generate(args.source, args.site, args.web_modules, cargo), sort_keys=True))


if __name__ == "__main__":
    main()
