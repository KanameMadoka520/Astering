"""Exercise the .81 Arona controls on an independent copy of the synthetic database."""

from contextlib import contextmanager, ExitStack
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
from tempfile import TemporaryDirectory

from browser_apps import app_copy
from browser_env import browser_env
from entry_contract import call
from notebook_parity import BASE, DOMAIN, legacy_with_model
from private_fixture import private_peer
from restore import ROOT, database, dump, lab as lab_config, out, restore, verify_lab
from traffic_http import sql


def assert_private_containers(*roots):
    network = lab_config["NETWORK"]
    endpoints = json.loads(out("docker", "network", "inspect", "-f", "{{json .Containers}}", network))
    assert out("docker", "network", "inspect", "-f", "{{.Internal}} {{.EnableIPv6}}", network) == "true false"
    expected = {str(path) for path in roots}
    for container in endpoints:
        def inspect(template):
            return out("docker", "inspect", "-f", template, container)

        mounts = json.loads(inspect("{{json .Mounts}}"))
        paths = {mount["Source"] for mount in mounts} & expected
        if not paths:
            continue
        assert set(json.loads(inspect("{{json .NetworkSettings.Networks}}"))) == {network}
        assert not json.loads(inspect("{{json .HostConfig.PortBindings}}"))
        assert inspect("{{.HostConfig.PublishAllPorts}}") == "false"
        routes = Path("/proc", str(int(inspect("{{.State.Pid}}"))), "net")
        ipv4 = [row.split() for row in (routes / "route").read_text().splitlines()[1:]]
        assert not any(row[1] == "00000000" for row in ipv4)
        ipv6 = [row.split() for row in (routes / "ipv6_route").read_text().splitlines()]
        assert not any(row[1] == "00" and int(row[8], 16) & 1 for row in ipv6)
        expected.difference_update(paths)
    assert not expected


@contextmanager
def legacy_model(suite):
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        seed = root / "seed"
        restore(db, seed, dump("reference", seed))
        seed.unlink()
        files = root / "files"
        files.mkdir()
        program = (Path(__file__).with_name("providers") / "arona_peer.py").read_text()
        key = secrets.token_hex(32)
        documents = {"token": key.encode(), "domain": DOMAIN.encode()}
        if suite in ("chat-navigation", "visible-timeline"):
            documents["common"] = program.encode()
            program = Path(__file__).with_name(f"arona_{suite.replace('-', '_')}_peer.py").read_text()
            if suite == "visible-timeline":
                from arona_live import CHECKPOINTS

                replies = CHECKPOINTS[suite][1:]
            else:
                replies = ["returned the link to the second conversation", "returned the link to the first conversation"]
        else:
            replies = ["original model stream held for steering"] * 2
        with private_peer(root, DOMAIN, program, documents) as (host, events, mode):
            assert_private_containers(root / "peer")
            with legacy_with_model(db, root, files, host) as origin:
                assert_private_containers(root / "peer", files)
                print("PASS temporary legacy and model containers use only the internal network with no host ports or default routes", flush=True)
                if suite == "unread":
                    mode.write_text("hold-steer")
                yield origin, db, mode, key
                assert events() == ["ready", *replies]
                assert_private_containers(root / "peer", files)


def main(evidence_name, suite="controls"):
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert evidence_name.startswith("arona-legacy-") and Path(evidence_name).name == evidence_name
    assert suite in ("controls", "dock", "pending-draft", "compass-edit", "unread", "site-menu", "chat-navigation",
                     "visible-timeline", "speech-diagnostic")
    evidence = lab / evidence_name
    evidence.mkdir()
    engine = "chromium"
    with ExitStack() as stack:
        env = browser_env(lab, engine)
        use_model = suite in ("unread", "chat-navigation", "visible-timeline")
        if use_model:
            base, db, mode, key = stack.enter_context(legacy_model(suite))
            env["ARONA_PRIVATE_MODE"] = str(mode)
        else:
            base, db = stack.enter_context(app_copy("legacy", None))
        names = ("reader", "mapper") if suite in ("unread", "visible-timeline", "speech-diagnostic") else ("reader",)
        users = [
            {"username": name, "password": os.environ["LAB_LOGIN"],
             "uid": int(sql(db, "SELECT id FROM users WHERE username='" + name + "'"))}
            for name in names
        ]
        if suite == "speech-diagnostic":
            sql(db, "UPDATE users SET language='zh-CN' WHERE username='reader'")
        if use_model:
            sql(db, "UPDATE users SET language='en' WHERE username='reader'")
            token = call(base + "/api", "/login", data={k: users[0][k] for k in ("username", "password")})["token"]
            connection = dict(id="arona-fixture", name="Isolated model", model="arona-lab", kind="chat",
                              protocol="openai-chat", base_url=BASE, api_key=key, input_types=["text"],
                              disable_auto_compact=True)
            call(base + "/api", "/ai/settings", token=token,
                 data=dict(connections=[connection], assistant=connection["id"]))
        script = f"arona-legacy-{suite}"
        if suite == "visible-timeline":
            script = "arona-live-visible-timeline"
            env["ARONA_LEGACY_TIMELINE"] = "1"
        subprocess.run(
            ["node", f"tests/{script}.mjs"], cwd=ROOT / "web",
            input=json.dumps(dict(base=base, users=users, evidence=str(evidence), engine=engine)),
            env=env, text=True, timeout=100, check=True,
        )


if __name__ == "__main__":
    main(*sys.argv[1:])
