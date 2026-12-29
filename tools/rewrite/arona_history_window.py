"""Verify the Arona reader against a disposable store and a frozen local build."""

import argparse
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from browser_loopback import browser_test
from conversation_scale import digest, turn
from entry_contract import call, signup
from preview import preview_root
from private_fixture import private_peer
from private_models import BASE, DOMAIN
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, verify_lab
from storage_conversations import Corpus, chat
from traffic_http import candidate


def fill(files, owner, *, transcript_lazy=False):
    corpus = Corpus(files, owner)
    instant = datetime(2026, 12, 27, tzinfo=timezone.utc)
    for index, count in ((1, 1000), (2, 1000), (3, 3), (4, 0), (5, 200), (6, 200), (7, 199)):
        stamp = instant - timedelta(days=index)
        turns = [turn(index, history, stamp + timedelta(seconds=2 * history))
                 for history in range(1, count + 1)]
        if index == 5:
            turns[-1]["status"] = "failed"
        if index == 6:
            for step in turns:
                step["prompt"] = "window compact checkpoint"
                step["result"] = {"reply": "synthetic history remains available"}
            if transcript_lazy:
                turns[149]["result"]["actions"] = [dict(
                    round=1, tool="local_fixture_read", arguments="{}",
                    result="Synthetic unavailable reference", success=False,
                )]
        data = {
            "id": chat(index), "title": f"Atlas {index}", "created": stamp.isoformat(),
            "updated": stamp.isoformat(), "turns": turns,
            "contexts": [[{"role": "user", "content": "window-private-context-do-not-project"}]] * count,
        }
        if index == 1:
            data["read_through_reply_id"] = ""
        nonce = os.urandom(12)
        plain = json.dumps(data, ensure_ascii=False).encode()
        corpus.path(index).write_bytes(nonce + corpus.storage.encrypt(
            nonce, plain, f"conversation:{owner}:{chat(index)}".encode(),
        ))


def main(args):
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    binary = candidate_binary()
    assert re.fullmatch(r"(?:gate|opt)[0-9]+", binary.parent.name)
    assert binary.resolve(strict=True) == binary and os.access(binary, os.X_OK)
    assert re.fullmatch(r"arona-history-window-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
    if args.reader_regression:
        if args.engine != "webkit" or args.mode != "window" or args.width not in (320, 1440) or args.transcript_lazy_regression:
            raise ValueError("--reader-regression requires WebKit window mode at width 320 or 1440")
    elif args.width not in (390, 1366):
        raise ValueError("history-window coverage requires width 390 or 1366")
    script = "tests/arona-reader-wpe.mjs" if args.reader_regression else "tests/arona-history-window.mjs"
    needs_model = args.mode == "window" and not args.reader_regression
    web = preview_root(args.bundle)
    assert (lab / f"{args.bundle}-bundle.exit").read_text().strip() == "0"
    env = browser_env(lab, args.engine)
    if args.transcript_lazy_regression:
        if args.mode != "window":
            raise ValueError("--transcript-lazy-regression requires --mode window")
        env["ARONA_TRANSCRIPT_LAZY_REGRESSION"] = "1"
    runtime = {}
    if args.webkit_runtime:
        assert args.engine == "webkit", "--webkit-runtime requires --engine webkit"
        wpe = Path(args.webkit_runtime).resolve(strict=True)
        executable = wpe / "bin/MiniBrowser"
        libraries = [wpe / "lib", wpe / "sys/lib"]
        assert executable.is_file() and os.access(executable, os.X_OK)
        assert all(path.is_dir() for path in [*libraries, wpe / "share"])
        library_paths = [str(path) for path in libraries]
        if env.get("LD_LIBRARY_PATH"):
            library_paths.append(env["LD_LIBRARY_PATH"])
        env.update(
            BROWSER_PATH=str(executable),
            LD_LIBRARY_PATH=":".join(library_paths),
            WEBKIT_EXEC_PATH=str(wpe / "bin"),
            WEBKIT_INJECTED_BUNDLE_PATH=str(wpe / "lib"),
            WEBKIT_INSPECTOR_RESOURCES_PATH=str(wpe / "share"),
            WEBKIT_FORCE_COMPLEX_TEXT="1",
        )
        runtime = {"webkit_executable_sha256": digest(executable)}
    evidence = lab / args.evidence
    evidence.mkdir()
    (evidence / "build.json").write_text(json.dumps({
        "profile": binary.parent.name, "binary_sha256": digest(binary), "bundle": web.name,
        "manifest_sha256": digest(web / ".vite/manifest.json"),
        "width": args.width, "mode": args.mode, "engine": args.engine,
        "transcript_lazy_regression": args.transcript_lazy_regression,
        "reader_regression": args.reader_regression,
        "runner_sha256": digest(Path(__file__)),
        "browser_sha256": digest(ROOT / "web" / script),
        **runtime,
    }, indent=2) + "\n")
    settings = dict(
        WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", WEBHOOKS_ENABLED="false",
        MAILER_ENABLED="false", JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0", JOBS_MAIL="0",
        JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0", JOBS_BARK="0",
    )
    env.update(ARONA_HISTORY_WIDTH=str(args.width), ARONA_HISTORY_MODE=args.mode)
    with TemporaryDirectory(prefix="a3-arona-window-") as work, database("c") as db:
        root = Path(work)
        files = root / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        users = [dict(signup(), language="en") for _ in range(2)]
        with candidate(db, files, **settings, **same_origin()) as origin:
            for user in users:
                user["uid"] = call(origin + "/api", "/register", 201, data=user)["id"]
        fill(files, users[0]["uid"], transcript_lazy=args.transcript_lazy_regression)
        with ExitStack() as peers:
            if needs_model:
                model = "arona-window-lab"
                token = secrets.token_hex(32)
                providers = Path(__file__).with_name("providers")
                program = (providers / "arona_history_peer.py").read_text()
                common = (providers / "arona_peer.py").read_bytes()
                host, events, control = peers.enter_context(private_peer(
                    root, DOMAIN, program, {"token": token.encode(), "common": common},
                ))
                env["ARONA_HISTORY_CONTROL"] = str(control)
                settings["MODEL_PRIVATE_UPSTREAMS"] = json.dumps([dict(
                    user_id=users[0]["uid"], connection_id=model, protocol="openai-chat",
                    base_url=BASE, address=host, ca_pem=(root / "ca.crt").read_text(),
                )])
            with candidate(db, files, **settings, **same_origin()) as origin:
                if needs_model:
                    credentials = {field: users[0][field] for field in ("username", "password")}
                    owner = call(origin + "/api", "/login", data=credentials)["token"]
                    call(origin + "/api", "/ai/settings", token=owner, data=dict(
                        assistant=model,
                        connections=[dict(
                            id=model, name="Isolated history model", model="arona-lab", kind="chat",
                            protocol="openai-chat", base_url=BASE, api_key=token,
                            context_window=256000, auto_compact_tokens=180000,
                        )],
                    ))
                payload = json.dumps(dict(base=origin, users=users, evidence=str(evidence),
                                          engine=args.engine, width=args.width, mode=args.mode))
                if args.transcript_lazy_regression or args.reader_regression:
                    status = browser_test(origin, script, cwd=ROOT / "web", env=env,
                                          isolated=True, timeout=75 if args.reader_regression else 160, payload=payload)
                else:
                    status = subprocess.run(
                        ["node", script], cwd=ROOT / "web", env=env,
                        input=payload, text=True, timeout=160,
                    ).returncode
                if needs_model:
                    checkpoints = events()
                    (evidence / "peer.json").write_text(json.dumps({
                        "ready": checkpoints.count("ready"),
                        "summary_held": checkpoints.count("summary held"),
                        "actual_new_reply": checkpoints.count("ordinary reply"),
                    }) + "\n")
                    if not status:
                        assert checkpoints == ["ready", "ordinary reply", "summary held"]
    (evidence / "checks.exit").write_text(f"{status}\n")
    if status:
        raise subprocess.CalledProcessError(status, ["node", script])
    print("PASS", args.mode, args.engine, args.width, evidence)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", required=True)
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--mode", choices=("window", "legacy", "rolled-back", "rolled-back-after-open"), default="window")
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--webkit-runtime", type=Path, help="Local Playwright minibrowser-wpe directory")
    parser.add_argument("--width", type=int, choices=(320, 390, 1366, 1440), default=390)
    parser.add_argument("--transcript-lazy-regression", action="store_true",
                        help="Delay a lazy transcript module until the user picks a saved receipt")
    parser.add_argument("--reader-regression", action="store_true",
                        help="Check WPE native scrolling and transcript restoration without a model peer")
    main(parser.parse_args())
