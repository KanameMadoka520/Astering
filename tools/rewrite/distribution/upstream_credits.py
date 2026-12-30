"""Reproduce the upstream Web attribution evidence using saved npm release archives."""

import argparse
import base64
import hashlib
import hmac
import json
from pathlib import Path, PurePosixPath
import re
import tarfile


V81_COMPAT = Path("compat/v81")
PROVENANCE = "web/credits-provenance.json"
VIEWER_PROVENANCE = "web/viewer-provenance.json"
VIEWER_NOTICE = "embedded-api-viewers-NOTICE.txt"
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


def notice_whitespace(content):
    lines = content.replace(b"\r\n", b"\n").replace(b"\r", b"\n").split(b"\n")
    return b"\n".join(line.rstrip(b" \t") for line in lines).rstrip(b"\n") + b"\n"


def notice_file(title, sections, *, normalize=False):
    parts = [title.encode() + b"\n"]
    grouped = {}
    for label, content in sorted(sections.items()):
        _, labels = grouped.setdefault(digest(content), (content, []))
        labels.append(label)
    for checksum, (content, labels) in sorted(grouped.items()):
        heading = "\n".join(labels)
        if normalize:
            content = notice_whitespace(content)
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
    site_index = (root / "assets/public/emojis.json").read_bytes()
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


def viewer_proof(path):
    proof = json.loads(path.read_bytes())
    require(proof.get("schema") == "astering.embedded-api-viewers.1", "Unknown viewer provenance schema")
    require(set(proof["viewers"]) == {"redoc", "scalar"}, "Unexpected set of embedded API viewers")
    return proof


def redoc_sources(data, lock):
    source_map = json.loads(data)
    paths = source_map["sources"]
    bodies = source_map["sourcesContent"]
    require(len(paths) == len(set(paths)), "Duplicate ReDoc source path")
    npm = {}
    mapped = {}
    root = "webpack://Redoc/"
    prefix = root + "./node_modules/"
    for path, body in zip(paths, bodies, strict=True):
        require(isinstance(body, str) and path.startswith(root), "Incomplete ReDoc source map")
        if not path.startswith(prefix):
            require(path.startswith((root + "./src/", root + "webpack/", root + "external umd ")) or
                    path.startswith(root + "./"), "Unexpected ReDoc source map path")
            continue
        physical = path.removeprefix(prefix).split("/node_modules/")
        member = PDF_NAME.fullmatch(physical[-1])
        require(member is not None, "Invalid ReDoc npm source path")
        name, file = member.groups()
        require(".." not in PurePosixPath(file).parts, "Invalid ReDoc npm member path")
        instance = "node_modules/" + "/node_modules/".join(physical[:-1] + [name])
        locked = lock["packages"][instance]
        require(not locked.get("name") or locked["name"] == name, f"Aliased ReDoc dependency {instance}")
        npm[instance] = (name, locked["version"], locked.get("integrity"), locked["resolved"])
        mapped.setdefault(instance, {})[file] = body.encode()
    return len(paths), npm, mapped


def scalar_sources(data, reported_size):
    stats = json.loads(data)
    chunks = stats["chunks"]
    require(stats["assets"] == [{"name": "standalone.js", "size": reported_size}] and
            len(chunks) == 1 and chunks[0]["files"] == ["standalone.js"] and chunks[0]["entry"],
            "Scalar module statistics are for another build")
    chunk = chunks[0]["id"]
    registry_prefix = "../../node_modules/.pnpm/"
    versions = set()
    workspaces = set()
    for module in stats["modules"]:
        path = module["name"]
        require(module["chunks"] == [chunk], "Scalar stats include a different chunk")
        if path.startswith(registry_prefix):
            slug, file = path.removeprefix(registry_prefix).split("/node_modules/", 1)
            match = PDF_NAME.fullmatch(file)
            require(match is not None, "Invalid Scalar npm module")
            name = match[1]
            prefix = name.replace("/", "+") + "@"
            version = re.fullmatch(r"(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)(?:[_()].*)?",
                                   slug.removeprefix(prefix))
            require(slug.startswith(prefix) and version is not None, f"Unresolved Scalar instance {slug}")
            versions.add(f"{name}@{version[1]}")
        elif path.startswith("../") and not path.startswith("../../"):
            directory, separator, _ = path.removeprefix("../").partition("/")
            require(separator and re.fullmatch(r"[a-z0-9-]+", directory), "Invalid Scalar workspace path")
            workspaces.add(directory)
        else:
            require(path.startswith("./"), "Unclassified Scalar module path")
    return len(stats["modules"]), sorted(versions), sorted(workspaces)


def cached_input(cache, record):
    path = cache / record["file"]
    require(path.parent == cache and path.stat().st_size <= 16 * 1024 * 1024,
            "Invalid viewer evidence path or size")
    data = path.read_bytes()
    require(digest(data) == record["sha256"], f"Unexpected upstream evidence bytes: {path.name}")
    return data


def scalar_attestation(cache, viewer):
    statement = json.loads(cached_input(cache, viewer["release_attestation"]))
    slsa = [row for row in statement["attestations"] if row["predicateType"] == "https://slsa.dev/provenance/v1"]
    require(len(slsa) == 1, "Expected a unique Scalar SLSA release statement")
    body = json.loads(base64.b64decode(slsa[0]["bundle"]["dsseEnvelope"]["payload"], validate=True))
    identity = f"pkg:npm/%40scalar/api-reference@{viewer['archive']['version']}"
    expected_sri = viewer["archive"]["integrity"]
    require(expected_sri.startswith("sha512-"), "Unsupported Scalar archive digest")
    expected = base64.b64decode(expected_sri.removeprefix("sha512-"), validate=True).hex()
    require(body["subject"] == [{"name": identity, "digest": {"sha512": expected}}] and
            body["predicateType"] == "https://slsa.dev/provenance/v1",
            "Scalar release statement identifies another archive")
    deps = body["predicate"]["buildDefinition"]["resolvedDependencies"]
    require(deps == [{
        "uri": "git+https://github.com/scalar/scalar@refs/heads/main",
        "digest": {"gitCommit": viewer["source_commit"]},
    }], "Scalar release statement points to another workspace")


def viewer_notice(root, cache, proof):
    """Replay exact viewer membership and attribution from frozen upstream evidence."""
    viewers = proof["viewers"]
    sections = {}
    registry_members = set()
    for name, row in viewers.items():
        archive = row["archive"]
        released = npm_members(cache, archive, {row["script"], row["modules"]} | row["original_credits"].keys())
        script = released[row["script"]]
        # The proof names the original v81 source path.
        shipped = root / V81_COMPAT / row["source"]
        require(shipped.read_bytes() == script and digest(script) == row["script_sha256"],
                f"Embedded {name} differs from the verified release")
        modules = released[row["modules"]]
        require(digest(modules) == row["modules_sha256"], f"Different {name} module evidence")
        for member, notice in row["original_credits"].items():
            upstream = released[member]
            require(digest(upstream) == notice["sha256"], f"Different {name} raw attribution bytes")
            public = (root / "web/public/credits" / notice["installed_file"]).read_bytes()
            comparable = notice_whitespace(upstream) if notice.get("normalize") else upstream
            require(comparable == public, f"Existing {name} attribution differs from the official release")
        if name == "redoc":
            metadata = json.loads(cached_input(cache, row["registry_metadata"]))
            require((metadata["name"], metadata["version"], metadata["dist"]["integrity"], metadata["gitHead"]) ==
                    (archive["package"], archive["version"], archive["integrity"], row["source_commit"]),
                    "ReDoc registry metadata identifies another archive or source revision")
            cached_input(cache, row["release_workflow"])
            lock = json.loads(cached_input(cache, row["lock"]))
            require(lock["version"] == archive["version"], "ReDoc lock targets another release")
            count, locked, sources = redoc_sources(modules, lock)
            instances = {}
            for instance, (package, version, integrity, resolved) in sorted(locked.items()):
                key = f"{package}@{version}"
                if integrity is not None:
                    release = proof["packages"][key]
                    require(release["url"] == resolved, f"ReDoc archive URL differs for {key}")
                    if integrity != release["integrity"]:
                        tar = cache / f"{package.replace('/', '--')}-{version}.tgz"
                        legacy = "sha1-" + base64.b64encode(hashlib.sha1(tar.read_bytes()).digest()).decode()
                        require(integrity == legacy, f"ReDoc lock integrity differs for {key}")
                    registry_members.add(key)
                else:
                    fork = row["git_dependencies"][key]
                    commit = fork["commit"]
                    require(resolved.endswith(f"#{commit}") and re.fullmatch(r"[a-f0-9]{40}", commit) is not None,
                            f"Git dependency differs for {key}")
                    require(sources[instance] == {fork["member"]: cached_input(cache, fork["source"])},
                            f"Mapped Git dependency differs for {key}")
                    manifest = json.loads(cached_input(cache, fork["manifest"]))
                    require((manifest["name"], manifest["version"], manifest["license"]) ==
                            (package, version, fork["license"]), f"Git package identity differs for {key}")
                    readme = cached_input(cache, fork["readme"])
                    license_lines = fork["attribution"].encode()
                    require(readme.count(license_lines) == 1, f"Git package attribution differs for {key}")
                    sections[f"{name}: {key} [README license section, commit {commit}]"] = license_lines
                    key = f"{key}#{commit}"
                instances[instance] = key
            require(instances == row["instances"], "ReDoc package instances differ")
        else:
            scalar_attestation(cache, row)
            cached_input(cache, row["build_config"])
            count, versions, workspaces = scalar_sources(modules, row["reported_asset_size"])
            require(versions == row["registry_packages"] and workspaces == sorted(row["workspaces"]),
                    "Scalar module membership differs")
            registry_members.update(versions)
            scalar_license = cached_input(cache, row["workspace_license"])
            require(scalar_license == (root / "web/public/credits/scalar-LICENSE.txt").read_bytes(),
                    "Scalar workspace and existing attribution differ")
            for directory, workspace in row["workspaces"].items():
                manifest = json.loads(cached_input(cache, workspace["manifest"]))
                require((manifest["name"], manifest["version"], manifest["license"]) ==
                        (workspace["package"], workspace["version"], workspace["license"]) and
                        workspace["license"] == "MIT", f"Scalar workspace identity differs for {directory}")
        require(count == row["module_count"], f"{name} module count changed")
    require(registry_members == set(proof["packages"]), "Viewer npm evidence membership differs")
    for identity, release in proof["packages"].items():
        require(identity == f"{release['package']}@{release['version']}", "Unexpected viewer package identity")
        attribution = release.get("partial_attribution")
        requested = set(release["texts"])
        if attribution:
            requested.add(attribution["file"])
        files = npm_members(cache, release, requested)
        require(json.loads(files["package.json"]).get("license") == release["license"],
                f"Published license declaration differs for {identity}")
        for path, checksum in release["texts"].items():
            content = files[path]
            require(digest(content) == checksum and b"\0" not in content,
                    f"Different attribution file for {identity}/{path}")
            sections[f"{identity} [{path}]"] = content
        license_from_text = release.get("license_from_text")
        if license_from_text:
            member = license_from_text["member"]
            require(release["license"] is None and member in release["texts"] and
                    license_from_text["name"] == "MIT" and
                    files[member].splitlines()[0] == b"The MIT License (MIT)",
                    f"Unexpected license heading for {identity}")
        if attribution:
            body = attribution["text"].encode()
            require(files[attribution["file"]].count(body) == 1, f"Source attribution differs for {identity}")
            sections[f"{identity} [{attribution['file']} license section]"] = body
        supplement = release.get("upstream_notice")
        if supplement:
            metadata = json.loads(cached_input(cache, supplement["metadata"]))
            repository = metadata["repository"]["url"].split("#", 1)[0].removeprefix("git+").removesuffix(".git")
            require((metadata["name"], metadata["version"], metadata["dist"]["integrity"]) ==
                    (release["package"], release["version"], release["integrity"]) and
                    re.fullmatch(r"https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", repository) is not None,
                    f"Supplemental notice repository differs for {identity}")
            commit = metadata.get("gitHead")
            if commit is None:
                tag = json.loads(cached_input(cache, supplement["release_tag"]))
                tag_object = tag["object"]
                require(tag["ref"] == f"refs/tags/v{release['version']}" and tag_object["type"] == "commit",
                        f"Unexpected supplemental release tag for {identity}")
                commit = tag_object["sha"]
                manifest = json.loads(cached_input(cache, supplement["source_manifest"]))
                require((manifest["name"], manifest["version"], manifest["license"]) ==
                        (release["package"], release["version"], release["license"]),
                        f"Supplemental tagged package differs for {identity}")
            prefix = repository.replace("https://github.com/", "https://raw.githubusercontent.com/") + f"/{commit}/"
            notice = supplement["notice"]
            require(re.fullmatch(r"[a-f0-9]{40}", commit) is not None and notice["url"].startswith(prefix),
                    f"Supplemental notice does not come from the release commit for {identity}")
            cached = cached_input(cache, notice)
            require(b"\0" not in cached, f"Invalid supplemental attribution for {identity}")
            sections[f"{identity} [{notice['url']}]"] = cached
    return notice_file(
        "Attributions from the verified ReDoc and Scalar API viewer releases\n"
        "Section hashes match the original upstream bytes. This display copy normalizes line endings "
        "and removes trailing ASCII whitespace.",
        sections, normalize=True,
    )


def verify_viewers(root, cache):
    proof = viewer_proof(root / VIEWER_PROVENANCE)
    notice = viewer_notice(root, cache, proof)
    require(digest(notice) == proof["notice_sha256"] and
            notice == (root / "web/public/credits" / VIEWER_NOTICE).read_bytes(),
            "Frozen API viewer notice differs from upstream evidence")
    return {
        "redoc_instances": len(proof["viewers"]["redoc"]["instances"]),
        "scalar_npm_releases": len(proof["viewers"]["scalar"]["registry_packages"]),
        "scalar_workspaces": len(proof["viewers"]["scalar"]["workspaces"]),
        "unique_npm_releases": len(proof["packages"]),
        "npm_releases_missing_distinct_texts": sorted(
            name for name, data in proof["packages"].items() if not (data["texts"] or data.get("upstream_notice"))),
        "notice_bytes": len(notice),
    }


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
    parser.add_argument("--viewers", action="store_true", help="Verify embedded ReDoc and Scalar instead of PDF and emoji")
    args = parser.parse_args()
    check = verify_viewers if args.viewers else verify
    print(json.dumps(check(args.source.resolve(), args.cache.resolve()), sort_keys=True))


if __name__ == "__main__":
    main()
