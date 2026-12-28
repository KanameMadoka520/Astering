"""Verify draft search settings through the ordinary service and private TLS."""

import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from private_fixture import private_peer
from private_models import BASE, DOMAIN, SETTINGS
from private_models_ui import same_origin
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("engine", choices=("chromium", "webkit", "firefox"))
    parser.add_argument("width", type=int, choices=(320, 390, 1366))
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    language = "zh-CN" if args.width == 320 else "en"
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert args.web.resolve(strict=True).is_relative_to(lab) and args.out.resolve().is_relative_to(lab)
    assert (args.web / ".vite/manifest.json").is_file() and not any(p.is_symlink() for p in args.web.rglob("*"))
    args.out.mkdir(exist_ok=False)
    tools = Path(__file__).parent
    probe = (tools / "arona_sources_peer.py").read_text()
    expected = '("Public route survey reports", "Public route survey follow-up")'
    assert probe.count(expected) == 1
    probe = probe.replace(expected, '("Astering official documentation", "Unused query")')
    marker = "                self.native_search(prompt.endswith(QUERIES[1]))"
    assert probe.count(marker) == 1
    probe = probe.replace(marker, '''                if request["model"] == "fixture-without-citations":
                    self.open_stream()
                    self.delta("Synthetic text without search evidence.")
                    self.end_stream(22)
                    print("unverified protocol reply", flush=True)
                else:
                    self.native_search(prompt.endswith(QUERIES[1]))''')
    common = (tools / "providers" / "arona_peer.py").read_text()
    model_guard = 'request.get("model") != "arona-lab"'
    assert common.count(model_guard) == 1
    common = common.replace(model_guard, 'request.get("model") not in {"arona-lab", "fixture-without-citations"}')
    key = secrets.token_hex(32)
    docs = {"token": key.encode(), "common": common.encode()}
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "seed", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        cli(db, files, "migrate", "up")
        sql(db, f"UPDATE users SET language='{language}' WHERE username='mapper'")
        uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
        with private_peer(root, DOMAIN, probe, docs) as (addr, events, _):
            entry = dict(id="search", name="Field guide", kind="chat", protocol="openai-chat",
                         base_url=BASE, api_key=key, model="arona-lab")
            rule = dict(user_id=uid, connection_id=entry["id"], protocol=entry["protocol"],
                        base_url=BASE, address=addr, ca_pem=(root / "ca.crt").read_text())
            with candidate(db, files, WEB_ROOT=str(args.web), MODEL_PRIVATE_UPSTREAMS=json.dumps([rule]),
                           **same_origin()) as base:
                call, person = clients(base + "/api", ("mapper",))
                try:
                    call(SETTINGS, {"connections": [entry], "assistant": entry["id"]})
                    subprocess.run(
                        ["node", "tests/model-search-ui.mjs"], cwd=ROOT / "web",
                        env=browser_env(lab, args.engine),
                        input=json.dumps(dict(base=base, password=os.environ["LAB_LOGIN"], output=str(args.out),
                                              width=args.width, engine=args.engine, language=language)),
                        text=True, check=True, timeout=100,
                    )
                    state = call(SETTINGS)
                    (connection,) = state["connections"]
                    assert state["assistant"] == "search" and state["persona"] == "none"
                    assert connection["web_search_protocol"] == "openai-chat"
                    assert connection["web_search_base_url"] == BASE
                    assert connection["web_search_model"] == "saved-fixture-model"
                    assert connection["non_streaming"] is True and key not in str(state)
                    assert events() == ["ready", "first protocol citation reply", "unverified protocol reply"]
                finally:
                    person.close()


if __name__ == "__main__":
    main()
