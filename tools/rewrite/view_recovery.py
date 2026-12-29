"""Launch a fresh built frontend and database for transient resource recovery."""

from hashlib import sha256
import json
import os
import re
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

from browser_env import browser_env
from restore import ROOT, candidate_binary, database, dump, new, restore, verify_lab


def check_entries(web: Path):
    # A successful navigation never reads the registry. Check every lazy
    # entry independently so that a renamed file cannot break only on retry.
    doc = (web / "index.html").read_text()
    m = re.findall(r'<meta name="astering:views" content="([^"]+)"', doc)
    assert len(m) == 1
    entries = dict(part.split("=", 1) for part in m[0].split())
    assert len(entries) == len(m[0].split())
    manifest = json.loads((web / ".vite/manifest.json").read_text())
    built = {
        key[4:-7]: row["file"].removeprefix("assets/")
        for key, row in manifest.items()
        if row.get("isDynamicEntry") and key.startswith("src/") and key.endswith(".svelte")
    }
    assert built == entries and all((web / "assets" / f).is_file() for f in entries.values())
    src = ROOT / "web" / "src"
    seen = 0
    for page in (*src.rglob("*.svelte"), *src.rglob("*.ts")):
        if page.name.endswith((".test.ts", ".d.ts")):
            continue
        source = page.read_text()
        # All route imports share one memoizing function. Verify its exact
        # forwarding call and each pair of literals passed in by the registry.
        call = "openView"
        if page == src / "shell" / "pages.ts":
            assert source.count("openView(") == source.count("openView(id, load, manual)") == 1
            call = "page"
        matches = re.findall(rf"\b{call}\(\s*'([^']+)',\s*\(\) => import\('([^']+)'\)", source)
        assert len(matches) == len(re.findall(rf"\b{call}\(", source)), page.name
        if call == "page":
            assert matches, "missing lazy page registry"
        for key, file in matches:
            assert key in entries and (page.parent / file).resolve() == src / (key + ".svelte"), (page.name, key)
            seen += 1
    assert seen
    print("Page entries", seen, "built components", len(entries))


def main():
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    assert web.is_relative_to(lab) and web.is_dir()
    assert not any(file.is_symlink() for file in web.rglob("*"))
    check_entries(web)
    engine = os.environ.get("ENGINE", "chromium")
    assert engine in ("chromium", "firefox", "webkit")
    print("Rust", candidate_binary().parent.name)
    print("Web", sha256((web / ".vite/manifest.json").read_bytes()).hexdigest())
    scripts = {
        "routes": "view-recovery.mjs",
        "dialogs": "subview-recovery.mjs",
    }
    suite = os.environ.get("A3_RECOVERY_CASE", "all")
    if suite != "all" and suite not in scripts:
        raise SystemExit("Unknown resource recovery suite")
    for name, script in scripts.items():
        if suite not in ("all", name):
            continue
        # Every browser context signs in with its own single-use session.
        # Keep each suite below the normal 10 sign-ins/minute per source.
        with TemporaryDirectory() as work, database("a") as db:
            root = Path(work)
            pg = root / "dump"
            restore(db, pg, dump("reference", pg))
            files = root / "files"
            files.mkdir()
            with new(db, files, web_root=web) as api:
                origin = api.removesuffix("/api")
                assert origin.startswith("http://127.0.0.1:")
                env = browser_env(lab, engine)
                env.update(
                    LAB_ORIGIN=origin,
                    LAB_DATABASE=db,
                    VIEW_TEST_ORIGIN=origin,
                    SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"],
                )
                result = sp.run(["node", "tests/" + script], env=env, cwd=ROOT / "web", timeout=175)
                if result.returncode:
                    raise SystemExit("Resource recovery test failed: " + name)


if __name__ == "__main__":
    main()
