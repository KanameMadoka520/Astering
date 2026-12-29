"""Reproduce the upstream Web attribution evidence using saved npm release archives."""

import argparse
import base64
import hashlib
import hmac
import json
from pathlib import Path, PurePosixPath
import re
import tarfile


PROVENANCE = "web/credits-provenance.json"
PDF_NOTICE = "pdfmake-embedded-NOTICE.txt"
EMOJI_NOTICE = "emoji-data-NOTICE.txt"
SCHEMA = "astering.web-credits-provenance.1"
PDF_NAME = re.compile(r"((?:@[a-zA-Z0-9._-]+/)?[a-zA-Z0-9._-]+)/(.+)")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def checked_json(path):
    record = json.loads(path.read_bytes())
    require(record.get("schema") == SCHEMA, "Unknown Web provenance schema")
    return record


def npm_members(cache, record, requested):
    """Read known regular tar entries in memory, without extracting or executing them."""
    name = record["package"]
    version = record["version"]
    archive_path = cache / f"{name.replace('/', '--')}-{version}.tgz"
    require(archive_path.parent == cache and archive_path.stat().st_size <= 64 * 1024 * 1024,
            "Invalid npm archive path or size")
    with archive_path.open("rb") as handle:
        observed = "sha512-" + base64.b64encode(hashlib.file_digest(handle, "sha512").digest()).decode()
        require(hmac.compare_digest(observed, record["integrity"]), f"Incorrect npm SRI for {name}@{version}")
        handle.seek(0)
        out = {}
        expected = set(requested) | {"package.json"}
        with tarfile.open(fileobj=handle, mode="r|gz") as archive:
            for entry in archive:
                relative = entry.name.removeprefix("package/")
                if not entry.name.startswith("package/") or relative not in expected:
                    continue
                require(entry.isfile() and relative not in out and entry.size <= 16 * 1024 * 1024,
                        "Unexpected matching entry in npm archive")
                out[relative] = archive.extractfile(entry).read()
    require(out.keys() == expected, f"Missing required npm members for {name}@{version}")
    package = json.loads(out["package.json"])
    require((package["name"], package["version"]) == (name, version), "Wrong npm package identity")
    return out


def pdf_instances(source_map):
    """Group upstream mapped files by physical package instance, including nested copies."""
    parsed = json.loads(source_map)
    paths, bodies = parsed["sources"], parsed["sourcesContent"]
    require(len(paths) == len(bodies), "Incomplete pdfmake source map")
    outputs = {}
    prefix = "webpack://pdfmake/./node_modules/"
    for location, text in zip(paths, bodies):
        if not location.startswith(prefix):
            continue
        ancestors = location.removeprefix(prefix).split("/node_modules/")
        match = PDF_NAME.fullmatch(ancestors[-1])
        require(match is not None and isinstance(text, str), "Invalid PDF source identity or text")
        name, file = match.groups()
        require(".." not in PurePosixPath(file).parts, "Invalid PDF member path")
        instance = "/node_modules/".join(ancestors[:-1] + [name])
        members = outputs.setdefault(instance, {})
        require(file not in members, f"Duplicate PDF source for {instance}/{file}")
        members[file] = text.encode()
    return outputs


def package_source(files, name, mapped_path, *, method):
    if method == "dfa-index-source-map":
        source_map = json.loads(files["index.js.map"])
        lookup = dict(zip(source_map["sources"], source_map["sourcesContent"], strict=True))
        return lookup[mapped_path].encode()
    data = files[mapped_path]
    if method == "pdfkit-icc-webpack":
        old = b"new URL('./data/sRGB_IEC61966_2_1.icc', import.meta.url).href"
        new = b"'pdfkit/builtin/sRGB_IEC61966_2_1.icc'"
        require(data.count(old) == 1, "The documented pdfmake ICC rewrite no longer matches PDFKit")
        return data.replace(old, new, 1)
    require(method == "exact", f"Unknown {name} comparison method")
    return data


def notice_file(title, sections):
    parts = [title.encode() + b"\n"]
    grouped = {}
    for label, content in sorted(sections.items()):
        _, labels = grouped.setdefault(digest(content), (content, []))
        labels.append(label)
    for checksum, (content, labels) in sorted(grouped.items()):
        heading = "\n".join(labels)
        parts.extend((f"\n--- SHA-256 {checksum} ---\n{heading}\n\n".encode(), content, b"\n"))
    return b"".join(parts) + b"\n--- End of notices ---\n"


def pdf_notice(root, cache, proof):
    upstream = npm_members(cache, proof["archive"], ("build/pdfmake.js", "build/pdfmake.js.map"))
    require(digest(upstream["build/pdfmake.js"]) == proof["script_sha256"], "Unexpected official PDF bundle")
    source_map = upstream["build/pdfmake.js.map"]
    require(digest(source_map) == proof["map_sha256"], "Unexpected official PDF source map")
    installed = list((root / "web/node_modules/.pnpm").glob(
        f"pdfmake@{proof['archive']['version']}_patch_hash=*/node_modules/pdfmake/build/pdfmake.js.map"
    ))
    require(len(installed) == 1 and installed[0].read_bytes() == source_map,
            "Installed PDF package source map differs from the verified release")
    require(digest(installed[0].with_name("pdfmake.js").read_bytes()) == proof["patched_script_sha256"],
            "Unexpected locally patched PDF bundle")
    mapped = pdf_instances(source_map)
    notice = {}
    for path, expected in proof["release_files"].items():
        require(digest((cache / path).read_bytes()) == expected, f"Unexpected PDF build input {path}")
    for dependency in proof["dependencies"]:
        files = npm_members(cache, dependency["archive"], ())
        manifest = json.loads(files["package.json"])
        declarations = manifest[dependency.get("field", "dependencies")]
        for name, value in dependency["constraints"].items():
            require(declarations.get(name) == value, f"Unexpected declared dependency {name}")
    for path, expected in proof.get("standalone_texts", {}).items():
        content = (cache / path).read_bytes()
        require(digest(content) == expected, f"Unexpected independent attribution document {path}")
        notice[path] = content
    for instance, row in sorted(proof["instances"].items()):
        require({name: digest(data) for name, data in mapped[instance].items()} == row["sources"],
                f"PDF source set changed for {instance}")
        method = row["method"]
        keys = {"index.js.map"} if method == "dfa-index-source-map" else set(row["sources"])
        for archive in row["archives"]:
            sources = npm_members(cache, archive, keys | archive["texts"].keys())
            for file, body in mapped[instance].items():
                require(package_source(sources, instance, file, method=method) == body,
                        f"Published file differs for {instance}/{file}")
            for file, expected in archive["texts"].items():
                require(digest(sources[file]) == expected, f"Notice digest mismatch for {instance}/{file}")
                label = f"{instance} [{file}]"
                if label in notice and notice[label] != sources[file]:
                    label = f"{label} {digest(sources[file])[:12]}"
                notice[label] = sources[file]
        for file in row.get("copyright_headers", []):
            header = mapped[instance][file].split(b"*/", 1)[0] + b"*/"
            require(header.startswith(b"/* Copyright") and b"Apache License" in header,
                    f"Missing expected original rights header in {instance}/{file}")
            notice[f"{instance} [{file} copyright header]"] = header
    require(len(mapped) == proof["package_instances"], "Unrecognized PDF source map package count")
    return notice_file("PDF worker upstream component notices", notice)


def normalized_emoji(entries, shortcodes):
    retained = {"emoji", "group", "order", "shortcodes", "tags", "version", "emoticon"}
    for entry in entries:
        if "group" not in entry:
            continue
        result = {key: value for key, value in entry.items() if key in retained}
        result["annotation"] = entry["label"]
        codes = shortcodes.get(entry["hexcode"])
        if codes:
            result["shortcodes"] = codes if isinstance(codes, list) else [codes]
        if isinstance(result.get("emoticon"), list):
            result["emoticon"] = result["emoticon"][-1]
        if "skins" in entry:
            result["skins"] = [
                {key: value for key, value in row.items() if key in {"tone", "emoji", "version"}}
                for row in entry["skins"]
            ]
        yield result


def emoji_notice(root, cache, proof):
    wrapper = npm_members(cache, proof["archive"], (proof["member"], "LICENSE"))
    index = wrapper[proof["member"]]
    require(digest(index) == proof["index_sha256"]
            and digest(wrapper["LICENSE"]) == proof["wrapper_license_sha256"],
            "Unexpected upstream emoji index or project license")
    site_index = (root / "frontend/public/emojis.json").read_bytes()
    require(digest(site_index) == proof["local_sha256"] and site_index == index + b"\n",
            "Frozen emoji index differs by more than its historical final LF")
    data = npm_members(cache, proof["upstream_archive"], ("en/data.json", "en/shortcodes/emojibase.json", "LICENSE"))
    for member, expected in proof["upstream_inputs"].items():
        require(digest(data[member]) == expected, f"Unexpected upstream emoji input {member}")
    generated = list(normalized_emoji(json.loads(data["en/data.json"]), json.loads(data["en/shortcodes/emojibase.json"])))
    require(len(generated) == proof["entries"] and generated == json.loads(index),
            "English emoji fields cannot be reproduced from the pinned input")
    return notice_file("English emoji index upstream component notices", {
        "emoji-picker-element-data 1.6.0 [LICENSE]": wrapper["LICENSE"],
        "emojibase-data 15.3.0 [LICENSE]": data["LICENSE"],
    })


def verify(root, cache):
    proof = checked_json(root / PROVENANCE)
    for filename, row, actual in (
        (PDF_NOTICE, proof["pdfmake"], pdf_notice(root, cache, proof["pdfmake"])),
        (EMOJI_NOTICE, proof["emoji"], emoji_notice(root, cache, proof["emoji"])),
    ):
        require(digest(actual) == row["notice_sha256"] and actual == (root / "web/public/credits" / filename).read_bytes(),
                f"Frozen notice file differs from upstream evidence: {filename}")
    return {"pdfmake_reviewed": len(proof["pdfmake"]["instances"]), "emoji": proof["emoji"]["entries"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Astering source and its pinned Web install")
    parser.add_argument("cache", type=Path, help="Saved, versioned npm release archives")
    args = parser.parse_args()
    print(json.dumps(verify(args.source.resolve(), args.cache.resolve()), sort_keys=True))


if __name__ == "__main__":
    main()
