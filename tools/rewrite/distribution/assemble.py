"""Build a local candidate from one committed source tree, entirely offline.

No tags, release uploads, running instances, credentials, repository build
directories or existing work directories are used or modified.
"""

import argparse
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
import tomllib

import credits
import package
import upstream_credits
from package import WEB_FILES, EXTENSIONS, archive, check, sha, verify_site

REPO = Path(__file__).resolve().parents[3]
# Pin the sources of the running packager too. A release must never silently
# combine a historical application with a newer inventory or archive recipe.
RECIPE = {
    str(path.relative_to(REPO)): sha(path)
    for path in (
        Path(__file__).resolve(),
        Path(credits.__file__).resolve(),
        Path(upstream_credits.__file__).resolve(),
        Path(package.__file__).resolve(),
    )
}
INPUTS = [
    "server",
    "web",
    "frontend/public",
    "frontend/src/client/generated",
    "frontend/src/i18n/lang",
    "frontend/src/i18n/index.ts",
    "frontend/src/assets/arona/README.md",
    "frontend/src/assets/arona/assistant-orbit.svg",
    "docs/rewrite/ARTWORK.md",
    "docs/brand-identity.md",
    "pkg/modules/mcp/filter_syntax.md",
    "pkg/swagger/swagger.json",
    "pkg/routes/api/v1/redoc/redoc.standalone.js",
    "pkg/routes/api/v2/scalar/scalar.standalone.js",
    "tools/rewrite/preview/Dockerfile",
    *RECIPE,
    "LICENSE",
]


def run(root, *argv, capture=False, env=None, **options):
    output = subprocess.run(
        argv,
        cwd=root,
        env=env,
        check=True,
        stdout=subprocess.PIPE if capture else None,
        **options,
    )
    if capture:
        return output.stdout.decode().strip()


def git(*args):
    return run(REPO, "git", *args, capture=True)


def check_recipe(src):
    for name, digest in RECIPE.items():
        path = src / name
        check(
            path.is_file() and sha(path) == digest,
            f"Build recipe differs from selected commit: {name}. Run its matching checkout.",
        )


def freeze(work, revision):
    """Use only the supplied commit, even if an agent saves edits during a build."""
    snapshot = work / "inputs.tar"
    src = work / "source"
    src.mkdir(mode=0o700)
    run(REPO, "git", "archive", "--format=tar", "--output", snapshot, revision, *INPUTS)
    with tarfile.open(snapshot) as tar:
        for record in tar:
            check(record.isfile() or record.isdir(), "Linked or special file in source snapshot")
            tar.extract(record, path=src, filter="data")
    snapshot.unlink()
    check_recipe(src)
    for path in ["server/target", "web/dist", "web/node_modules"]:
        check(not (src / path).exists(), "Prebuilt files in source snapshot")
    return src


def environment(src, epoch, jobs):
    # No production database, model, signing, or GitHub variables reach a builder.
    env = {
        k: os.environ[k]
        for k in ("PATH", "HOME", "RUSTUP_HOME", "CARGO_HOME", "PNPM_HOME")
        if k in os.environ
    }
    cargo = Path(env.get("CARGO_HOME", Path(env["HOME"]) / ".cargo"))
    env.update(
        LANG="C.UTF-8",
        LC_ALL="C.UTF-8",
        TZ="UTC",
        CI="true",
        SOURCE_DATE_EPOCH=str(epoch),
        CARGO_NET_OFFLINE="true",
        CARGO_BUILD_JOBS=str(jobs),
        RAYON_NUM_THREADS=str(jobs),
        CARGO_ENCODED_RUSTFLAGS="\x1f".join(
            [
                f"--remap-path-prefix={src}=/source",
                f"--remap-path-prefix={cargo}=/cargo",
            ]
        ),
        NODE_OPTIONS="--max-old-space-size=3000",
        npm_config_offline="true",
        COREPACK_ENABLE_NETWORK="0",
    )
    return env


def stage(src, directory, version, env):
    rust = src / "server/target/release/astering"
    dist = src / "web/dist"
    directory.mkdir()
    run(src, "strip", "-s", "-o", directory / "astering", rust, env=env)
    check(
        run(directory, "./astering", "version", capture=True, env=env) == "Astering " + version,
        "Backend did not report the expected version",
    )
    worker = verify_site(dist, version)
    check(
        {p.name for p in dist.iterdir()} == set(EXTENSIONS) | WEB_FILES | {".vite"},
        "Unexpected or missing Vite output",
    )
    check(
        all(not p.is_symlink() and (p.is_dir() or p.is_file()) for p in dist.rglob("*")),
        "Links or special files in web output",
    )
    shutil.copytree(dist, directory / "site", ignore=shutil.ignore_patterns(".vite"))
    shutil.copyfile(src / "LICENSE", directory / "LICENSE")
    shutil.copyfile(src / "tools/rewrite/preview/Dockerfile", directory / "Dockerfile")
    return worker


def tools(src, env):
    return {
        name: run(src, name, "--version", capture=True, env=env).splitlines()[0]
        for name in ("cargo", "rustc", "node", "pnpm", "strip")
    }


def build(revision, dest, jobs, *, keep_test_manifest=False):
    target = {"x86_64": "amd64", "aarch64": "arm64"}.get(platform.machine())
    check(platform.system() == "Linux" and target, "Unsupported runtime platform")
    revision = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}")
    check(git("cat-file", "-t", revision) == "commit", "Invalid commit")
    epoch = int(git("show", "-s", "--format=%ct", revision))
    dest = dest.resolve()
    check(not dest.is_relative_to(REPO), "Place artifacts outside the source checkout")
    dest.mkdir(parents=True, mode=0o700, exist_ok=False)
    print("Building commit", revision, flush=True)
    with tempfile.TemporaryDirectory(prefix=".build-", dir=dest) as work:
        src = freeze(Path(work), revision)
        env = environment(src, epoch, jobs)
        web = src / "web"
        server = src / "server"
        version = tomllib.loads((server / "crates/app/Cargo.toml").read_text())["package"][
            "version"
        ]
        check(
            re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?", version),
            "Invalid release version",
        )
        check(
            json.loads((web / "package.json").read_text())["version"] == version,
            "Mismatched package versions",
        )
        metadata = dict(
            revision=revision,
            epoch=epoch,
            version=version,
            platform="linux-" + target,
            tools=tools(src, env),
            inputs={
                **RECIPE,
                "web/pnpm-lock.yaml": sha(web / "pnpm-lock.yaml"),
                "server/Cargo.lock": sha(server / "Cargo.lock"),
                "tools/rewrite/preview/Dockerfile": sha(src / "tools/rewrite/preview/Dockerfile"),
            },
        )
        print("Toolchain", metadata["tools"], flush=True)
        run(web, "pnpm", "install", "--offline", "--frozen-lockfile", "--ignore-scripts", env=env)
        run(web, "node_modules/.bin/tsc", "-p", "worker", env=env)
        run(web, "node_modules/.bin/svelte-check", "--tsconfig", "./tsconfig.json", env=env)
        modules = Path(work) / "web-modules.json"
        run(
            web,
            "node_modules/.bin/vite",
            "build",
            env=env | {"ASTERING_CREDITS_MODULES": str(modules), "VITE_ASTERING_COMPONENTS": "1"},
        )
        run(web, "node", "worker/verify-encodings.mjs", "dist", env=env)
        triple = platform.machine() + "-unknown-linux-gnu"
        cargo = credits.cargo_metadata(server, triple, env=env)
        run(
            server,
            "cargo",
            "build",
            "--offline",
            "--locked",
            "--release",
            "-p",
            "astering",
            env=env,
        )
        runtime = Path(work) / "runtime"
        metadata["worker"] = stage(src, runtime, version, env)
        metadata["inventory"] = credits.generate(src, runtime / "site", modules, cargo)
        print("Component inventory", metadata["inventory"], flush=True)
        filename = f"Astering-v{version}-linux-{target}-{revision[:12]}.tar.gz"
        path = dest / filename
        digest = archive(runtime, Path(work) / filename, metadata)
        if keep_test_manifest:
            # Private browser evidence only. Keep the module graph out of the
            # runtime, its checksums and the HTTP file tree.
            sidecar = dest / "test-vite-manifest.json"
            with sidecar.open("xb") as target_file:
                target_file.write((web / "dist/.vite/manifest.json").read_bytes())
            print("Private test manifest", sha(sidecar), flush=True)
        (Path(work) / filename).rename(path)
        (dest / "SHA256SUMS").write_text(f"{digest}  {filename}\n")
        print("Verified runtime", filename, digest, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision", help="Reviewable local Git commit")
    parser.add_argument("destination", type=Path, help="New private output directory")
    parser.add_argument("--jobs", choices=(1, 2), type=int, default=1)
    parser.add_argument(
        "--keep-test-manifest",
        action="store_true",
        help="Save the private Vite dependency graph next to the archive for browser tests",
    )
    args = parser.parse_args()
    os.umask(0o077)
    build(args.revision, args.destination, args.jobs, keep_test_manifest=args.keep_test_manifest)


if __name__ == "__main__":
    main()
