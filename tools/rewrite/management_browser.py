"""Operate native Astering modules in two separate browsers on a temporary loopback site."""

import json
import os
from pathlib import Path
import socket
from uuid import uuid4
import subprocess as sp
from tempfile import TemporaryDirectory

from archive_http import cli
from entry_contract import call, signup
from management_contract import login
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate, sql


def exercise(db, work, folder, web, engine, out):
    seed, files = work / "dump", work / "files"
    files.mkdir()
    restore(db, seed, dump("reference", seed))
    seed.unlink()
    cli(db, files, "migrate", "up")
    owners, teams, receivers = [], {}, {}
    with candidate(
        db, files, SERVICE_ENABLEREGISTRATION="true", RATELIMIT_NOAUTHLIMIT="90"
    ) as host:
        base = host + "/api"
        helper = dict(signup(), username="observatory", email="observer@example.test")
        maintenance = call(base, "/register", 201, data=helper)["id"]
        for lang, name in (("zh-CN", "northstar"), ("en", "stellar")):
            user = dict(signup(), language=lang, username=name, email=name + "@example.test")
            call(base, "/register", 201, data=user)
            owner = login(base, user)
            owner("/teams", 201, data={"name": "Polaris studio"})
            owners.append(user)
        for width in (1366, 390, 320):
            person = dict(signup(), username=f"harbor{width}", email=f"harbor{width}@example.test")
            target = dict(signup(), username=f"coast{width}", email=f"coast{width}@example.test")
            call(base, "/register", 201, data=person)
            call(base, "/register", 201, data=target)
            owner = login(base, person)
            key = f"Field {width}"
            pair = dict(
                named=person["username"],
                recipient=target["username"],
                key=key,
                a=key + " Alpha",
                z=key + " Zulu",
                changed=uuid4().hex,
            )
            pair["owned"] = owner("/projects", 201, data={"title": pair["a"]})["id"]
            pair["moved"] = owner("/projects", 201, data={"title": pair["z"]})["id"]
            teams[width] = pair
            receivers[width] = target
    for user in owners:
        cli(db, files, "user", "set-admin", user["username"], "--admin")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        listen = "127.0.0.1:" + str(sock.getsockname()[1])
    safe = (
        "PATH",
        "HOME",
        "LANG",
        "PLAYWRIGHT_BROWSERS_PATH",
        "LD_LIBRARY_PATH",
        "XDG_DATA_DIRS",
        "XDG_RUNTIME_DIR",
        "GIO_EXTRA_MODULES",
        "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS",
        "LIBGL_DRIVERS_PATH",
        "LIBGL_ALWAYS_SOFTWARE",
        "EGL_PLATFORM",
        "GIO_USE_PROXY_RESOLVER",
        "GSETTINGS_BACKEND",
    )
    env = {k: os.environ[k] for k in safe if k in os.environ}
    if engine == "webkit" and (folder / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(folder / "wk-browser")
    with candidate(
        db,
        files,
        WEB_ROOT=str(web),
        SERVICE_INTERFACE=listen,
        SERVICE_PUBLICURL="http://" + listen + "/",
        SUPERADMIN_IDS=str(maintenance),
        RATELIMIT_NOAUTHLIMIT="90",
    ) as home:
        data = {"home": home, "owners": owners, "pairs": teams, "engine": engine, "out": str(out)}
        source = (ROOT / "tools/rewrite/admin-ux/native.mjs").read_text()
        process = sp.run(
            ["node", "--input-type=module", "-e", source],
            input=json.dumps(data),
            text=True,
            env=env,
            cwd=ROOT / "web",
            timeout=300,
        )
        if process.returncode:
            raise SystemExit("Site browser assertions failed")
    with candidate(db, files) as host:
        for width, pair in teams.items():
            previous = login(
                host + "/api", {"username": pair["named"], "password": pair["changed"]}
            )
            current = login(host + "/api", receivers[width])
            moved, retained = (f"/projects/{pair[k]}" for k in ("moved", "owned"))
            assert current(moved)["title"] == pair["z"] and previous(retained)["title"] == pair["a"]
            assert previous.request(moved, None).status_code in (403, 404)
            assert current.request(retained, None).status_code in (403, 404)
            previous("/admin/overview", 404)
            current("/admin/overview", 404)
    print(
        "PASS independent logins, exact project handover and retained project across service restart"
    )
    assert sql(db, "SELECT count(*) FROM user_invite_links") == "0"
    assert (
        sql(
            db,
            "SELECT count(*) FROM team_members m JOIN teams t ON t.id=m.team_id "
            "WHERE t.name='Polaris studio' AND NOT m.admin",
        )
        == "3"
    )


def main():
    os.umask(0o077)
    verify_lab()
    folder = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    engine = os.environ.get("ENGINE", "chromium")
    assert engine in ("chromium", "webkit", "firefox")
    assert web.is_relative_to(folder) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    out = Path(os.environ["ADMIN_EVIDENCE"]).resolve() / engine
    assert out.is_relative_to(folder)
    out.mkdir(mode=0o700, parents=True, exist_ok=True)
    with TemporaryDirectory() as work, database("c") as db:
        exercise(db, Path(work), folder, web, engine, out)
    print(
        "PASS site invitations across independent sessions, role and membership readback, revocation",
        engine,
    )


if __name__ == "__main__":
    main()
