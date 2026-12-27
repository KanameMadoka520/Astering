"""Measure team and account access only in a local, disposable lab."""
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
import os
import subprocess
import sys

from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate, sql, login, request


def main(engine):
    os.umask(0o077)
    verify_lab()
    assert engine in ("chromium", "firefox", "webkit")
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    assert web == lab / "admin-ux-web"
    assert (web / "index.html").is_file() and (web / ".vite/manifest.json").is_file()
    assert all(not p.is_symlink() and (p.is_file() or p.is_dir()) for p in web.rglob("*"))
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
               "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
               "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
               "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM", "LAB_LOGIN", "GIO_USE_PROXY_RESOLVER",
               "GSETTINGS_BACKEND")
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    out = mkdtemp(dir=lab, prefix=f"admin-{engine}-")
    print("Admin evidence", out)
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        def uid(username):
            value = sql(db, f"SELECT id FROM users WHERE username='{username}'")
            assert value.isdigit() and int(value) > 0
            return value

        owner, reviewer, member = uid("mapper"), uid("reader"), uid("visitor")
        settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEPUBLICTEAMS="true",
                        WEBHOOKS_ENABLED="false", MAILER_ENABLED="false")
        # A second instance on the disposable database lets a real authenticated
        # request lose its deployment grant, without fabricating a response.
        with candidate(db, files, **settings, SUPERADMIN_IDS=owner,
                       USAGE_ADMIN_IDS=owner + "," + reviewer) as origin, \
                candidate(db, files, **settings) as limited:
            token = login(origin)
            for i in range(22):
                request(origin, f"/api/v2/system/accounts/{member}/revoke-access", token=token,
                        data={"confirm_username": "visitor", "reason": f"Archive #{i:02}"})
            request(limited, "/api/v2/system/accounts", 403, token=token)
            env.update(ENGINE=engine, ADMIN_EVIDENCE=out, LAB_ORIGIN=origin, LAB_LIMITED=limited,
                       LAB_DATABASE=db, ADMIN_UID=owner, MEMBER_UID=member, REVIEWER_UID=reviewer)
            script = ROOT / "tools/rewrite/admin-ux/checks.mjs"
            with script.open("rb") as src:
                subprocess.run(["node", "--input-type=module"], stdin=src, env=env,
                               cwd=ROOT / "web", timeout=480, check=True)
        assert sql(db, f"SELECT status FROM users WHERE id={member}") == "0"
    print("PASS", engine)


if __name__ == "__main__":
    main(*sys.argv[1:])
