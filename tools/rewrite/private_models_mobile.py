"""Exercise mobile model selection through the real application and an isolated TLS catalog."""

import argparse
import json
import os
import secrets
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN, MOCK
from private_models_ui import same_origin
from restore import ROOT, database, verify_lab
from traffic_http import candidate


def catalog_peer():
    program, main, startup = MOCK.read_text().partition('if __name__ == "__main__":')
    assert main and startup.count(", Peer)") == 1
    catalog = '''
from urllib.parse import parse_qs, urlsplit


class CatalogPeer(Peer):
    def do_GET(self):
        source = urlsplit(self.path)
        assert source.path == "/v1/models"
        query = parse_qs(source.query)
        if query:
            assert self.headers["Host"] == "models.example.invalid:8443"
            assert self.headers["X-Api-Key"] == TOKEN
            assert self.headers["Anthropic-Version"] == "2023-06-01"
            assert self.connection.approved
            assert query in ({"limit": ["100"]}, {"limit": ["100"], "after_id": ["catalog-035"]})
        else:
            self.check()
        mode = Path("mode").read_text()
        if mode in ("reject", "throttle"):
            print(mode)
            self.send_error(401 if mode == "reject" else 429)
            return
        assert mode == "normal"
        rows = [dict(id=f"catalog-{n:03}", name=f"Series {n:03}") for n in range(1, 66)]
        rows[-1]["name"] = "Extended " + "directory item " * 11
        if not query:
            print("speech catalog")
            self.respond({"data": rows + [rows[0]]})
            return
        if "after_id" in query:
            print("language next page")
            self.respond({"data": rows[35:] + [rows[0]]})
        else:
            print("language first page")
            self.respond({"data": rows[:35], "has_more": True, "last_id": rows[34]["id"]})


'''
    return program + catalog + main + startup.replace(", Peer)", ", CatalogPeer)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("width", type=int, choices=(320, 360, 390))
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    evidence = args.evidence.resolve()
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab)
    evidence.mkdir()
    with TemporaryDirectory(prefix="a3-models-mobile-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        child = dict(signup(), language="en")
        common = dict(
            WEB_ROOT=str(web),
            SERVICE_ENABLEREGISTRATION="true",
            MAILER_ENABLED="false",
            WEBHOOKS_ENABLED="false",
        )
        with candidate(db, files, **common) as base:
            child["uid"] = call(base + "/api", "/register", 201, data=child)["id"]
        key = secrets.token_hex(32)
        connections = [
            dict(id="catalog-text", name="Workshop language", kind="chat", protocol="anthropic", model="given-text"),
            dict(
                id="catalog-speech", name="Workshop speech", kind="transcription",
                protocol="openai-transcription", model="given-speech", speech={"language": "en"},
            ),
            dict(id="catalog-gemini", name="Workshop Gemini", kind="chat", protocol="gemini", model="given-gemini"),
        ]
        with private_peer(work, DOMAIN, catalog_peer(), {"token": key.encode()}) as (addr, events, mode):
            ca = (work / "ca.crt").read_text()
            rules = [
                dict(user_id=child["uid"], connection_id=c["id"], protocol=c["protocol"],
                     base_url=BASE, address=addr, ca_pem=ca)
                for c in connections if c["protocol"] != "gemini"
            ]
            with candidate(db, files, **common, **same_origin(), MODEL_PRIVATE_UPSTREAMS=json.dumps(rules)) as base:
                api = base + "/api"
                identity = {field: child[field] for field in ("username", "password")}
                token = call(api, "/login", data=identity)["token"]
                settings = {"connections": [dict(c, base_url=BASE, api_key=key) for c in connections]}
                call(api, "/ai/settings", token=token, data=settings)
                env = browser_env(lab, args.engine)
                env.update(MODEL_MOBILE_MODE=str(mode), MODEL_MOBILE_WIDTH=str(args.width))
                config = dict(base=base, users=[child], evidence=str(evidence), engine=args.engine)
                try:
                    subprocess.run(
                        ["node", "tests/private-models-mobile.mjs"],
                        cwd=ROOT / "web", env=env, input=json.dumps(config), text=True, check=True, timeout=110,
                    )
                except subprocess.CalledProcessError:
                    print("Isolated catalog checkpoints:", ", ".join(events()), flush=True)
                    raise
                assert events() == [
                    "ready", "reject", "language first page", "language next page", "throttle",
                    "speech catalog", "speech catalog", "speech catalog",
                ]
                saved = call(api, "/ai/settings", token=token)
                assert saved["assistant"] == "catalog-gemini" and saved["transcription"] == "catalog-speech"
                assert {c["id"]: c["model"] for c in saved["connections"]} == {
                    "catalog-text": "manual-text", "catalog-speech": "manual-speech", "catalog-gemini": "manual-gemini",
                }
                assert all(c["has_key"] for c in saved["connections"]) and key not in str(saved)
                assert next(c for c in saved["connections"] if c["id"] == "catalog-speech")["speech"]["language"] == "en"
                print("PASS real separate defaults, two refusal codes, language cursor and speech catalog", flush=True)


if __name__ == "__main__":
    main()
