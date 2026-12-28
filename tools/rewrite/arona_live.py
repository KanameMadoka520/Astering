"""Exercise the normal Arona web and Rust applications using a pinned local TLS peer."""

from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from archive_http import cli
from entry_contract import call, signup
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from private_models_ui import same_origin
from restore import ROOT, database, verify_lab
from traffic_http import candidate

PEER = Path(__file__).with_name("providers") / "arona_peer.py"
CONNECTION = "arona-fixture"
CHECKPOINTS = {
    "tools": ["ready", "note discovery", "proposal", "verified note receipt"],
    "branch": [
        "ready", "first checkpoint", "second checkpoint reused the first turn",
        "summary produced from stored turns", "compacted checkpoint reused",
        "recoverable model interruption", "branch streamed after retry",
    ],
    "steer": [
        "ready", "original model stream held for steering",
        "ordered instructions each reached the model once",
    ],
    "steer-recover": [
        "ready", "original model stream held for steering", "stopping the turn closed the TLS model stream",
    ],
    "dock": ["ready", "dock long stream started", "dock streamed all public paragraphs"],
    "aloud": ["ready", "open reply running", "open reply completed", "hidden reply running", "hidden reply completed"],
    "shared-chat": ["ready", "initial shared reply", "revoked stream running", "newly granted reply"],
    "background": [
        "ready", "read sent background image", "proposed the actual image source", "verified project background",
        "read sent background image", "proposed the actual image source", "background approval declined",
    ],
    "tasks": [
        "ready", "reviewed fixture card creation", "verified fixture card creation",
        "reviewed fixture card completion", "verified fixture card completion",
        "reviewed fixture card completion", "verified fixture card completion",
        "reviewed fixture card deletion", "verified fixture card deletion",
    ],
    "board": [
        "ready", "read live board order", "proposed reorder with live scope version", "verified board order receipt",
    ],
    "compass": [
        "ready", "compass discovery", "compass proposal", "verified compass receipt",
        "compass discovery", "compass proposal", "verified compass receipt",
    ],
    "compass-edit": [
        "ready", "read tool discovered", "read original revision", "private entry denied",
        "write tool hidden", "read profile denied update", "write tool discovered",
        "private update denied", "verified revision",
    ],
    "automation": [
        "ready", "automation discovered task creation", "automation invoked task creation",
        "automation received stored task receipt", "automation discovered task creation",
        "automation invoked task creation", "automation scope denied the write",
    ],
    "automation-clock": [
        "ready", "due agent requested task discovery", "due agent refused the removed project",
        "due agent verified the permitted write",
    ],
    "sources": ["ready", "first protocol citation reply", "second protocol citation reply", "chat received both verified search receipts"],
    "history": ["ready", "first checkpoint", "original model stream held for steering"],
    "unread": ["ready", "original model stream held for steering"],
    "note-delete": [
        "ready", "off delete tool hidden", "off direct deletion denied",
        "clean delete tool visible", "clean verified deletion",
        "neighbor delete tool visible", "neighbor verified deletion",
        "draft delete tool visible", "draft outside note denied", "draft verified deletion",
    ],
    "note-create": [
        "ready", "disabled notes absent from discovery", "disabled direct listing refused", "disabled direct creation refused",
        "declined library discovered", "declined library empty", "declined creation discovered", "declined review refused",
        "accepted library discovered", "accepted library empty", "accepted creation discovered", "accepted creation verified",
    ],
    "parallel": [
        "ready", "waiting to write in the first conversation", "independent conversation streaming",
        "separate project write refused", "only the first project received a verified task write",
    ],
    "board-background": [
        "ready", "full-page run waits for the board to open", "background project task change verified",
    ],
    "parallel-compact": [
        "ready", "first checkpoint", "second checkpoint reused the first turn",
        "source conversation summary started", "separate conversation still able to generate",
        "summary produced from stored turns", "compacted checkpoint reused",
    ],
    "runtime-timeline": [
        "ready", "recorded prior timeline turn", "parent context reached its configured threshold",
        "automatic checkpoint verified the prior turn", "parent delegated after applying the checkpoint",
        "both child model requests overlapped", "child direct write was refused", "child received the real scoped task",
        "the second child model call failed independently", "parent reused completed and failed child receipts",
    ],
    "web-background": [
        "ready", "loopback image omitted from safe source list", "unlisted source rejected before a project or Drive write",
    ],
    "delivery": ["ready", "original model stream held for steering"],
    "pending-draft": ["ready", "original model stream held for steering"],
    "landscape": ["ready", "finished profile", "finished drive", "finished rename", "finished export", "finished image"],
    "files": ["ready", "three original images and text attachment reached the model"],
    "scope": [
        "ready", "mixed note read discovered", "mixed note read checked", "mixed note write hidden",
        "mixed note write refused", "mixed project write hidden", "mixed project write refused",
        "mixed compass write discovered", "mixed compass receipt verified",
        "reviewed task write discovered", "reviewed task rejected", "unattended task write discovered",
        "unattended task receipt verified", "blocked task write discovered",
        "unattended out-of-scope project refused", "read task query discovered",
        "read task write hidden", "read task write refused",
        "reload project tool hidden", "reload Compass tool hidden", "reload journal tool hidden",
        "retained project tool hidden", "retained Compass tool hidden", "retained journal tool hidden",
        "drift project tool hidden", "drift Compass tool hidden", "drift journal tool hidden",
        "read task query discovered", "read task write hidden", "read task write refused",
    ],
}


def verify_package(evidence):
    expected = json.loads((evidence / "package-signatures.json").read_text())
    with ZipFile(evidence / "package.zip") as archive:
        record = json.loads(archive.read("conversation.json"))
        turn, = record["turns"]
        assert turn["status"] == "completed" and not record.get("draft_attachments")
        markdown = archive.read("conversation.md").decode()
        binaries = [name for name in archive.namelist() if name.startswith("attachments/")]
        assert len(binaries) == len(expected) == len(turn["attachments"]) == 4
        for name in binaries:
            assert name in markdown
            assert sha256(archive.read(name)).hexdigest() == expected[Path(name).name]
    print("PASS ZIP JSON, Markdown links and original bytes match the single sent package", flush=True)


def main(suite):
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    evidence = Path(os.environ["ARONA_EVIDENCE"]).resolve()
    engine = os.environ.get("ENGINE", "chromium")
    assert suite in CHECKPOINTS
    assert engine in ("chromium", "firefox", "webkit")
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab)
    evidence.mkdir(parents=True, mode=0o700, exist_ok=True)
    allowed = (
        "PATH", "HOME", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
        "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH", "EGL_PLATFORM",
        "GIO_USE_PROXY_RESOLVER", "GSETTINGS_BACKEND",
    )
    env = {name: os.environ[name] for name in allowed if name in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    with TemporaryDirectory(prefix="a3-arona-live-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        users = [dict(signup(), language="en") for _ in range(2)]
        with candidate(db, files, **settings) as base:
            for user in users:
                user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
        secret = secrets.token_hex(32)
        documents = {"token": secret.encode()}
        program = PEER.read_text()
        if suite in (
            "files", "landscape", "scope", "sources", "dock", "aloud", "shared-chat",
            "compass-edit", "note-create", "note-delete", "parallel", "web-background",
            "parallel-compact", "board-background", "automation-clock", "steer-recover", "runtime-timeline",
        ):
            documents["common"] = program.encode()
            program = Path(__file__).with_name(f"arona_{suite.replace('-', '_')}_peer.py").read_text()
        with private_peer(work, DOMAIN, program, documents) as (
            host, events, mode,
        ):
            connection = dict(
                id=CONNECTION, name="Isolated model", model="arona-lab", kind="chat",
                protocol="openai-chat", base_url=BASE, api_key=secret,
            )
            if suite in ("background", "files", "landscape"):
                connection["input_types"] = ["text", "image"]
            if suite in ("sources", "web-background"):
                connection["web_search_protocol"] = "openai-chat"
            if suite == "runtime-timeline":
                connection["auto_compact_tokens"] = 4100
            permitted = dict(
                user_id=users[0]["uid"], connection_id=CONNECTION,
                protocol=connection["protocol"], base_url=BASE, address=host,
                ca_pem=(work / "ca.crt").read_text(),
            )
            runtime = {}
            if suite == "shared-chat":
                runtime.update(same_origin(), SUPERADMIN_IDS=str(users[0]["uid"]))
                permitted["allow_shared"] = True
            runtime["MODEL_PRIVATE_UPSTREAMS"] = json.dumps([permitted])
            if suite in ("automation", "automation-clock"):
                runtime["JOBS_AUTOMATIONS"] = "1"
            with candidate(db, files, **settings, **runtime) as base:
                credentials = {field: users[0][field] for field in ("username", "password")}
                token = call(base + "/api", "/login", data=credentials)["token"]
                call(base + "/api", "/ai/settings", token=token,
                     data=dict(connections=[connection], assistant=CONNECTION))
                env["ARONA_PRIVATE_MODE"] = str(mode)
                try:
                    subprocess.run(
                        ["node", f"tests/arona-live-{suite}.mjs"], cwd=ROOT / "web",
                        input=json.dumps(dict(base=base, users=users, evidence=str(evidence),
                                              engine=engine)),
                        env=env, text=True, timeout=160, check=True,
                    )
                except subprocess.CalledProcessError:
                    print("Isolated provider checkpoints:", ", ".join(events()), flush=True)
                    raise
                trace = events()
                assert trace == CHECKPOINTS[suite], trace
                print("PASS private TLS provider checkpoints:", ", ".join(trace[1:]), flush=True)
                if suite == "files":
                    verify_package(evidence)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "tools")
