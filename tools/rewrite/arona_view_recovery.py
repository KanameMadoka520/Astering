"""Exercise the built AI entry against a temporary Rust instance and database."""

from hashlib import sha256
from html.parser import HTMLParser
import json
import os
from pathlib import Path
from shutil import copytree
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from restore import ROOT, candidate_binary, database, verify_lab
from traffic_http import candidate


class ViewRegistry(HTMLParser):
    def __init__(self):
        super().__init__()
        self.content = []

    def handle_starttag(self, tag, attrs):
        fields = dict(attrs)
        if tag == "meta" and fields.get("name") == "astering:views":
            self.content.append(fields.get("content") or "")


def entry_dependency(entries, entry):
    # Test the original receipt fault when that artifact exists. The newer
    # shell includes the receipt parser, so the lazy conversation API gives
    # the same test a real public dependency without moving the injection.
    pending = list(entry["imports"])
    seen = set()
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        pending.extend(entries[key].get("imports", ()))
    receipts = [key for key in seen if Path(entries[key]["file"]).name.startswith("receipts-")]
    if receipts:
        dependency, = receipts
    else:
        dependency, = [key for key in entry["imports"]
                       if Path(entries[key]["file"]).name.startswith("api-")]
    return dependency


def main():
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    engine = os.environ.get("ENGINE", "chromium")
    assert web != lab and web.is_relative_to(lab)
    assert not any(path.is_symlink() for path in web.rglob("*"))
    manifest = (web / ".vite/manifest.json").read_bytes()
    entries = json.loads(manifest)
    entry = entries["src/conversations/Conversations.svelte"]
    dependency = entry_dependency(entries, entry)
    assets = dict(entry=entry["file"], dependency=entries[dependency]["file"], css=entry["css"][0],
                  settings=entries["src/conversations/Settings.svelte"]["file"])
    for path in assets.values():
        assert path.startswith("assets/") and (web / path).is_file()
    html = (web / "index.html").read_bytes()
    print("Rust", candidate_binary().parent.name, "web", web.name, sha256(manifest).hexdigest(),
          "HTML", sha256(html).hexdigest(), flush=True)
    if os.environ.get("ARONA_VIEW_EXPECT") == "recover":
        registry = ViewRegistry()
        registry.feed(html.decode())
        assert len(registry.content) == 1, "expected one astering:views registry"
        pairs = registry.content[0].split()
        for key, path in (("Conversations", assets["entry"]), ("Settings", assets["settings"])):
            prefix = f"conversations/{key}="
            assert [pair for pair in pairs if pair.startswith(prefix)] == [
                prefix + Path(path).name
            ], f"build registry must map {prefix[:-1]} to its exact manifest file"
    wanted = os.environ.get("ARONA_VIEW_CASE", "all")
    regular = ("reset", "temporary", "css", "dependency", "offline", "forbidden", "unauthorized", "session", "offline-link")
    groups = {"safety": ("csp", "redirect", "html-probe", "private-probe", "public-probe"),
              "manual-safety": ("manual-html-probe", "manual-private-probe"),
              "worker": ("worker-entry", "worker-dependency"),
              "connected": ("reset", "temporary", "css", "dependency", "forbidden", "unauthorized", "session"),
              "manual": ("draft", "offline", "offline-link")}
    assert wanted in ("all", "missing", "draft", *regular, *groups, *(case for group in groups.values() for case in group))
    settings = dict(SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false", WEBHOOKS_ENABLED="false")
    with TemporaryDirectory(prefix="arona-view-", dir=lab) as temp, database("a") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        user = dict(signup(), language="en")
        env = browser_env(lab, engine)
        backend = dict(settings, WEB_ROOT=str(web))

        def verify(base, cases):
            config = dict(base=base, cases=cases, user=user, engine=engine, assets=assets,
                          expected=os.environ.get("ARONA_VIEW_EXPECT", "baseline"),
                          online_hint=engine == "webkit" and os.environ.get("ARONA_VIEW_WEBKIT_ONLINE") == "1",
                          scripts=sorted({row["file"] for row in entries.values() if row["file"].endswith(".js")}))
            return browser_test(base, "tests/arona-view-recovery.mjs", cwd=ROOT / "web", env=env,
                                isolated=True, payload=json.dumps(config), timeout=160)

        status = 0
        with candidate(db, files, **backend) as base:
            call(base + "/api", "/register", 201, data=user)
            if wanted != "missing":
                status |= verify(base, regular if wanted == "all" else groups.get(wanted, (wanted,)))
        if wanted in ("all", "connected", "missing"):
            # Keep the older HTML and its registry, with only the older entry
            # removed (including encoded variants). The Rust server emits 404.
            incomplete = work / "old-page"
            copytree(web, incomplete, copy_function=os.link)
            for suffix in ("", ".br", ".gz"):
                (incomplete / (assets["entry"] + suffix)).unlink(missing_ok=True)
            with candidate(db, files, **dict(settings, WEB_ROOT=str(incomplete))) as base:
                status |= verify(base, ("missing",))
        return status


if __name__ == "__main__":
    raise SystemExit(main())
