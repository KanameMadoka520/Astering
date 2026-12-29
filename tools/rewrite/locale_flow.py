"""Exercise account locale and remembered identity against a local release bundle."""

import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_accounts import proxy
from browser_env import browser_env
from entry_contract import call, signup
from restore import ROOT, database, verify_lab
from traffic_http import candidate


# The English display name, project title and link label deliberately collide
# with UI strings. They must be rendered from the API without translation.
PERSONAS = (
    ("fr-FR", "Save", "Alpine station log"),
    ("zh-TW", "Eastern surveyor", "Island station log"),
    ("ar-SA", "Southern surveyor", "Dune station log"),
)


def register(api, language, name, private_title):
    user = dict(signup(), language=language)
    user_id = call(api, "/register", 201, data=user)["id"]
    credentials = {field: user[field] for field in ("username", "password")}
    token = call(api, "/login", data=credentials)["token"]
    status, _ = call(
        api, "/user/settings/general", None, token=token, method="PATCH", data={"name": name}
    )
    assert status in (200, 204, 304), ("fixture display name", status)
    identity = call(api, "/user", token=token)
    assert identity["id"] == user_id and identity["settings"]["language"] == language
    project = call(api, "/projects", 201, token=token, data={"title": "Projects"})["id"]
    call(api, "/projects", 201, token=token, data={"title": private_title})
    call(
        api,
        f"/projects/{project}/shares",
        201,
        token=token,
        data={"name": "Share Links", "permission": 0},
    )
    return dict(
        credentials,
        name=name,
        language=language,
        private_title=private_title,
        uid=user_id,
        project=project,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    bundle = args.bundle.resolve(strict=True)
    evidence = args.evidence.resolve()
    assert (
        bundle != lab and bundle.is_relative_to(lab) and (bundle / ".vite/manifest.json").is_file()
    )
    assert not any(path.is_symlink() for path in bundle.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab)
    evidence.mkdir()
    with database("c") as db, TemporaryDirectory(prefix="a3-locale-") as temporary:
        work = Path(temporary)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        origin = f"https://127.0.0.1:{port}"
        with candidate(
            db,
            files,
            WEB_ROOT=str(bundle),
            SERVICE_PUBLICURL=origin + "/",
            SERVICE_IPEXTRACTIONMETHOD="xff",
            SERVICE_TRUSTEDPROXIES="127.0.0.1/32",
            SERVICE_ENABLEREGISTRATION="true",
            SERVICE_ENABLELINKSHARING="true",
            MAILER_ENABLED="false",
            WEBHOOKS_ENABLED="false",
            RATELIMIT_NOAUTHLIMIT="90",
        ) as base:
            users = [register(base + "/api", *persona) for persona in PERSONAS]
            with proxy(work, port, base):
                inputs = dict(base=origin, evidence=str(evidence), users=users, engine=args.engine)
                result = subprocess.run(
                    ["node", "tests/locale-flow.mjs"],
                    input=json.dumps(inputs),
                    text=True,
                    env=browser_env(lab, args.engine),
                    cwd=ROOT / "web",
                    timeout=210,
                    check=False,
                )
                return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
