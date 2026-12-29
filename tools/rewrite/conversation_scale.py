"""Exercise a large conversation directory in the isolated, disposable lab."""
import argparse
from datetime import datetime, timedelta, timezone
from hashlib import file_digest
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
from time import perf_counter
import json
import os
import re
import subprocess

from archive_http import cli
from preview import preview_root
from private_models_ui import same_origin
from restore import ROOT, candidate_binary, database, dump, restore, verify_lab
from storage_conversations import Corpus, chat
from traffic_http import candidate, sql


def digest(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def main(args):
    os.umask(0o077)
    verify_lab()
    engine, suite = args.engine, args.suite
    assert suite not in ("load", "weak", "first-read") or engine == "chromium"  # CDP
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    if suite == "first-read":
        binary = candidate_binary().resolve(strict=True)
        assert binary == candidate_binary() and re.fullmatch(r"opt[0-9]+", binary.parent.name)
        web = preview_root(args.bundle)
        assert (lab / f"{args.bundle}-bundle.exit").read_text().strip() == "0"
        assert digest(binary) == args.app_sha256
        assert digest(web / ".vite/manifest.json") == args.manifest_sha256
        assert re.fullmatch(r"conversation-first-read-[a-z0-9][a-z0-9-]{0,40}", args.evidence)
        out = str(lab / args.evidence)
        Path(out).mkdir()
        Path(out, "build.json").write_text(json.dumps({
            "profile": binary.parent.name, "bundle": web.name,
            "backend_sha256": args.app_sha256, "manifest_sha256": args.manifest_sha256,
            "pairs": args.pairs, "device_profile": args.device_profile, "scripts": {
                name: digest(ROOT / "tools/rewrite" / name) for name in (
                    "conversation_scale.py", "conversation-scale/checks.mjs",
                    "conversation-scale/first-read.mjs",
                )
            }
        }, indent=2) + "\n")
    else:
        web = Path(os.environ["A3_WEB"]).resolve(strict=True)
        assert web == lab / "conversation-scale-web"
        assert (web / "index.html").is_file() and (web / ".vite/manifest.json").is_file()
        assert all(not p.is_symlink() and (p.is_file() or p.is_dir()) for p in web.rglob("*"))
        out = mkdtemp(dir=lab, prefix=f"conversation-{suite}-{engine}-")
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
               "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
               "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
               "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM", "LAB_LOGIN", "GIO_USE_PROXY_RESOLVER",
               "GSETTINGS_BACKEND")
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    print("Conversation evidence", out)
    scope = Path(out, ".active")
    with database("b") as db, TemporaryDirectory(prefix="a3-conversation-scale-") as work:
        # If the outer runner is killed, these identify its disposable resources.
        scope.write_text(json.dumps({"database": db, "work": work}))
        root = Path(work)
        archive = root / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        files = root / "files"
        files.mkdir()
        owner = sql(db, "SELECT id FROM users WHERE username='mapper'")
        assert owner.isdigit() and int(owner) > 0
        fixture = seed(files, int(owner), include_empty=suite == "journey")
        flags = {}
        if suite == "first-read":
            cli(db, files, "migrate", "up")
            Path(out, "fixture.json").write_text(json.dumps(fixture, indent=2) + "\n")
            flags = dict(same_origin(), JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0",
                         JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0", JOBS_REMINDERS="0",
                         JOBS_BARK="0")
            env["CHAT_PAIRS"] = str(args.pairs)
            env["CHAT_DEVICE_PROFILE"] = args.device_profile
        with candidate(db, files, WEB_ROOT=str(web), WEBHOOKS_ENABLED="false",
                       MAILER_ENABLED="false", **flags) as origin:
            env.update(ENGINE=engine, SUITE=suite, CHAT_EVIDENCE=out, LAB_ORIGIN=origin,
                       LAB_DATABASE=db, CHAT_OWNER=owner)
            script = ROOT / "tools/rewrite/conversation-scale/checks.mjs"
            with script.open("rb") as src:
                status = subprocess.run(["node", "--input-type=module"], stdin=src, env=env,
                                        cwd=ROOT / "web", timeout=540).returncode
    scope.unlink()
    Path(out, "checks.exit").write_text(f"{status}\n")
    if status:
        raise SystemExit(status)
    print("PASS", engine, suite)


def turn(thread, index, instant):
    prompt = f"站点 {thread:05d} · 第 {index} 次近岸观测"
    if thread == 1 and index == 501:
        prompt += " 北岸沉降证据"
    text = f"## 高程复核 {thread:05d} · {index}\n\n"
    text += "同一零点的**记录**已复核，等待下一次交叉确认。" * (1 + index % 4)
    if index % 3 == 0:
        text += "\n\n- 东侧断面\n- 海堤坡面\n- 拍摄现场照片"
    if index % 5 == 0:
        text += "\n\n| 断面 | 高程 | 状态 |\n| --- | ---: | --- |\n"
        text += "".join(f"| D-{row} | {index / 100:.2f} | 待确认 |\n" for row in range(index % 7 + 2))
    if index % 7 == 0:
        text += "\n\n```text\n" + "WATER LINE 018" * 9 + "\n```"
    if index % 11 == 0:
        text += "\n\n" + "检测过程中保留温度、风向及测点标记。\n\n" * 8
    return {"id": f"058cf7ac-cee6-798d-9888-{thread*10000+index:012d}",
            "request_id": f"leg-{thread}-{index}", "status": "completed", "prompt": prompt,
            "started": instant.isoformat(), "finished": (instant + timedelta(seconds=1)).isoformat(),
            "result": {"reply": text, "system_prompt": "fixture-preview-prompts",
                       "model": "fixture", "duration_ms": 1000,
                       "steps": [{"round": 1, "model": "fixture", "text": text,
                                  "duration_ms": 1000, "started": instant.isoformat()}]}}


def seed(files, owner, *, include_empty):
    # Same private storage writer and AAD as the storage migration fixture.
    records = Corpus(files, owner)
    start = perf_counter()
    total = 0
    long_records = []
    for i in range(1, 10001):
        count = 1000 if i <= 4 else 1
        if include_empty and i == 6:
            count = 0
        stamp = datetime(2026, 12, 27, tzinfo=timezone.utc) - timedelta(minutes=i)
        item = {"id": chat(i), "created": stamp.isoformat(), "updated": stamp.isoformat(),
                "pinned": i <= 4, "archived": i % 10 == 0, "title": f"Atlas 断面 {i:05d}",
                "turns": [turn(i, k, stamp + timedelta(seconds=2*k)) for k in range(1, count+1)],
                "contexts": [[{"role": "user", "content": "fixture-private-context"*32}]]*count}
        plain = json.dumps(item, ensure_ascii=False).encode()
        nonce = os.urandom(12)
        sealed = nonce + records.storage.encrypt(nonce, plain, f"conversation:{owner}:{chat(i)}".encode())
        records.path(i).write_bytes(sealed)
        total += len(sealed)
        if count == 1000:
            long_records.append({"target": i, "record_bytes": len(sealed)})
    print("fixture 10000 records, 4x1000 turns, 1000 archived, bytes", total,
          "seed ms", round((perf_counter()-start)*1000))
    return {"conversations": 10000, "archived": 1000, "rounds": 1000,
            "total_record_bytes": total, "long_records": long_records}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("suite", choices=("probe", "journey", "load", "weak", "first-read"))
    parser.add_argument("--bundle")
    parser.add_argument("--app-sha256")
    parser.add_argument("--manifest-sha256")
    parser.add_argument("--evidence")
    parser.add_argument("--pairs", type=int, default=12, choices=range(10, 25), metavar="10..24")
    parser.add_argument("--device-profile", default="all",
                        choices=("all", "mobile-network", "mobile-cpu", "desktop"))
    args = parser.parse_args()
    if args.suite == "first-read" and not all((args.bundle, args.app_sha256,
                                                args.manifest_sha256, args.evidence)):
        parser.error("first-read requires --bundle, --app-sha256, --manifest-sha256 and --evidence")
    main(args)
