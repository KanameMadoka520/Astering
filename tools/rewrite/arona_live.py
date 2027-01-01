"""Exercise the normal Arona web and Rust applications using a pinned local TLS peer."""

from contextlib import ExitStack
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
from arona_live_dictation import (check_continuous_dictation, check_live_dictation, check_overlap,
                                  configure_live_dictation)
from browser_env import browser_env
from browser_loopback import browser_test
from entry_contract import call, signup
from private_fixture import private_peer
from private_mcp import BASE as MCP_BASE
from private_mcp_tls import MOCK as MCP_MOCK
from private_models import BASE, DOMAIN
from private_models_ui import same_origin
from restore import ROOT, database, verify_lab
from traffic_http import candidate

PEER = Path(__file__).with_name("providers") / "arona_peer.py"
CONNECTION = "arona-fixture"
MIXED_MODULES = [
    "mixed note read discovered", "mixed note read checked", "mixed note write hidden",
    "mixed note write refused", "mixed project write hidden", "mixed project write refused",
    "mixed compass write discovered", "mixed compass receipt verified",
]
MODULE_DRIFT = ["drift project tool hidden", "drift Compass tool hidden", "drift journal tool hidden"]
CHECKPOINTS = {
    "tools": ["ready", "note discovery", "proposal", "verified note receipt"],
    "branch": [
        "ready", "first checkpoint", "second checkpoint reused the first turn",
        "summary produced from stored turns", "compacted checkpoint reused",
        "recoverable model interruption", "branch streamed after retry",
    ],
    "branch-diagnostics": [
        "ready", "first checkpoint", "second checkpoint reused the first turn",
        "summary hit the output limit with both counters", "summary hit the output limit with input only",
        "summary hit the output limit without usage", "summary hit the output limit without usage",
        "summary produced from stored turns", "compacted checkpoint reused",
        "recoverable model interruption", "branch streamed after retry",
    ],
    "segment-profile": [
        "ready", "the restored profile enabled delegation", "both segment investigators overlapped",
        "the continued segment reused both findings",
    ],
    "pause-stop": [
        "ready", "review discovery", "review proposal", "budget discovery", "budget read", "explicit new turn",
    ],
    "pause-stop-race-active": ["ready", "review discovery", "review proposal", "new turn awaiting a reply"],
    "pause-stop-race-paused": ["ready", "review discovery", "review proposal", "budget discovery", "budget read"],
    "site-menu": ["ready"],
    "first-visit": ["ready", "first visit chat received its draft"],
    "mobile-composition": ["ready", "alternate model received the complete reader draft"],
    "chat-navigation": [
        "ready", "returned the link to the second conversation", "returned the link to the first conversation",
    ],
    "output-speed": [
        "ready", "the earlier tool round reported its own output",
        "the final streamed reply reported separate visible and reasoning counts",
        "a non-streaming request reported its own elapsed time and output", "the last response reported input only",
    ],
    "usage-scopes": ["ready", *[f"recorded scope request {index}" for index in range(1, 11)]],
    "cache-metrics": [
        "ready", "round one reported 90 cached of 100 input",
        "round two reported 450 cached of 900 input", "round three did not report a cache count",
    ],
    "steer": [
        "ready", "original model stream held for steering",
        "ordered instructions each reached the model once",
    ],
    "steer-retry": [
        "ready", "original model stream held for steering", "ordered instructions each reached the model once",
    ],
    "steer-identity": [
        "ready", "original model stream held for steering", "ordered instructions each reached the model once",
    ],
    "steer-recover": [
        "ready", "original model stream held for steering", "stopping the turn closed the TLS model stream",
    ],
    "dock": ["ready", "dock long stream started", "dock streamed all public paragraphs"],
    "dock-geometry": ["ready", "dock long stream started", "dock streamed all public paragraphs"],
    "dictation-boundaries": ["ready", "dock long stream started", "dock streamed all public paragraphs"],
    "dictation-timeline": ["ready"],
    "dictation-timeline-dash": ["ready"],
    "dictation-overlap": ["ready"],
    "dictation-site-unavailable": ["ready"],
    "speech-diagnostic": ["ready"],
    "profile-model": ["ready"],
    "aloud": ["ready", "open reply running", "open reply completed", "hidden reply running", "hidden reply completed"],
    "shared-chat": ["ready", "initial shared reply", "revoked stream running", "newly granted reply"],
    "background": [
        "ready", "read sent background image", "proposed the actual image source", "verified project background",
        "read sent background image", "proposed the actual image source", "background approval declined",
    ],
    "task-files": [
        "ready", "the text-only model received file metadata without contents",
        "approved task links reused the conversation originals", "assigned the task to its team-only reader",
        "reattaching the same originals reused the task links",
    ],
    "task-images": [
        "ready", *["approved insert returned a verified task attachment", "review declined before removing the image",
                   "approved removal kept the original attachment"] * 2,
    ],
    "tasks": [
        "ready", "reviewed fixture card creation", "verified fixture card creation",
        "reviewed fixture card completion", "verified fixture card completion",
        "reviewed fixture card completion", "verified fixture card completion",
        "reviewed fixture card deletion", "verified fixture card deletion",
    ],
    "task-dialog": [
        "ready", "received the open task id only through scoped page context",
        "verified the approved rename of the open task",
        "verified that the reopened panel sent no stale task id",
    ],
    "file-access": ["ready", "one owner-authorized history image reached the model"],
    "write-retry": [
        "ready", "discovered real task creation", "proposed a reviewable task creation",
        "received a single verified task creation before the failure", "resumed with the same verified task receipt",
    ],
    "write-retry-stop-race": [
        "ready", "discovered real task creation", "proposed a reviewable task creation",
        "received a single verified task creation before the failure", "resumed with the same verified task receipt",
    ],
    "compact-write": [
        "ready", "saved a long prior turn", "proposed the one scoped write",
        "summary input retains the verified status without the write body or reference",
        "resumed context retains the verified reference before 503", "retried with the same verified reference",
        "read the authorized task result without a second write", "second summary omits the re-read receipt payload",
        "second checkpoint retains the authorized reference and original constraints",
    ],
    "board": [
        "ready", "read live board order", "proposed reorder with live scope version", "verified board order receipt",
    ],
    "list-order": [
        "ready", "Preview proposed a real list order", "verified the order proposal was declined",
        "Approve proposed a real list order", "verified the list order receipt",
    ],
    "column-delete": [
        "ready", "Preview discovered the real column removal tool", "verified the owner declined the column removal",
        "Approve discovered the real column removal tool", "verified the refreshed three-task movement receipt",
    ],
    "column-budget": [
        "ready", "Approve discovered the real column removal tool", "verified the refreshed three-task movement receipt",
    ],
    "voice-file": [
        "ready", "first WAV reached the recognizer", "second WAV reached the recognizer",
        "unchanged transcript held by the cleanup peer", "third WAV reached the recognizer",
        "edited transcript held by the cleanup peer", "fourth WAV reached the recognizer",
        "cleanup peer returned a synthetic failure", "edited raw transcript sent explicitly once",
        "fifth WAV reached the recognizer", "first conversation cleanup released after switching",
    ],
    "recorded-dictation": [
        "ready", "recorded PCM reached the recognizer after device recovery",
        "held real cleanup for edited draft", "released real cleanup for edited draft",
        "recorded PCM reached the recognizer before explicit send",
        "held real cleanup before explicit send", "received the explicit original transcript once",
        "released real cleanup after explicit send",
    ],
    "dictation-gestures": ["ready", *["recorded PCM reached the recognizer for the accepted microphone gesture"] * 3],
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
    "unread-race": ["ready", "first main reply", "held second main reply", "held separate conversation reply"],
    "visible-timeline": [
        "ready", "listed the real scoped project", "received two distinct real task results",
        "the other account's task was refused", "finished the fourth public round",
    ],
    "long-unread": ["ready", *[f"saved historic turn {index}" for index in range(1, 13)],
                    "new long reply started", "new long reply reached its conclusion"],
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
    "compact-stop": [
        "ready", "first checkpoint", "second checkpoint reused the first turn",
        "source conversation summary started", "source conversation summary started",
    ],
    "runtime-timeline": [
        "ready", "recorded prior timeline turn", "parent context reached its configured threshold",
        "automatic checkpoint verified the prior turn", "parent delegated after applying the checkpoint",
        "both child model requests overlapped", "child direct write was refused", "child received the real scoped task",
        "the second child model call failed independently", "parent reused completed and failed child receipts",
    ],
    "configuration": [
        "ready", "configured model requested the chosen private ledger",
        "configured model received the genuine private catalogue",
    ],
    "project-grant": [
        "ready", "discovered the genuine project grant tool", "revised project grant declined",
        "discovered the genuine project grant tool", "revised project grant verified",
        "holding a grant before invoking its discovered contract", "grant blocked after project access was revoked",
    ],
    "web-background": [
        "ready", "loopback image omitted from safe source list", "unlisted source rejected before a project or Drive write",
    ],
    "delivery": ["ready", "original model stream held for steering"],
    "pending-draft": ["ready", "original model stream held for steering"],
    "landscape": ["ready", "finished profile", "finished drive", "finished rename", "finished export", "finished image"],
    "unread-overlays": [
        "ready", "finished profile", "finished drive", "finished rename", "finished export", "finished image",
        "finished floating",
    ],
    "files": ["ready", "three original images and text attachment reached the model"],
    "pdf": ["ready", "PDF fixture turn received two original private images"],
    "module-revision": ["ready", *MIXED_MODULES],
    "module-drift": ["ready", *MODULE_DRIFT],
    "scope": [
        "ready", *MIXED_MODULES,
        "reviewed task write discovered", "reviewed task rejected", "unattended task write discovered",
        "unattended task receipt verified", "blocked task write discovered",
        "unattended out-of-scope project refused", "read task query discovered",
        "read task write hidden", "read task write refused",
        "reload project tool hidden", "reload Compass tool hidden", "reload journal tool hidden",
        "retained project tool hidden", "retained Compass tool hidden", "retained journal tool hidden",
        *MODULE_DRIFT,
        "read task query discovered", "read task write hidden", "read task write refused",
    ],
}


def verify_package(evidence, direct_pdf):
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
    if direct_pdf:
        source = str(evidence / "package-direct.pdf")
        text = subprocess.check_output(["pdftotext", "-layout", source, "-"], text=True)
        start = text.index("Review the attached fixture package.")
        end = text.index("The fixture package reached the model intact.")
        assert all(start < text.index(name) < end for name in expected), "Attachment names are out of order"
        assert text.index("附件已核对。") > end, "The Chinese reply is out of order"
        figures = subprocess.check_output(["pdfimages", "-list", source], text=True).splitlines()[2:]
        pictures = [row.split()[3:5] for row in figures if row.split()[2] == "image"]
        assert sorted(pictures) == [["32", "32"], ["64", "64"], ["64", "64"]], pictures
        print("PASS direct PDF has searchable Chinese, ordered attachment names and three embedded images", flush=True)


def verify_pdf(evidence):
    source = evidence / "conversation.pdf"
    text = subprocess.check_output(["pdftotext", "-layout", str(source), "-"], text=True)
    expected = [
        "星图观测报告", "请保留可检索的中文", "观测图.png", "Unavailable attachment", "缺失图.png",
        "中文检索记录", "可选文字保留", "图文", "已核对", "Unsent attachments",
    ]
    positions = [text.find(marker) for marker in expected]
    assert -1 not in positions and positions == sorted(positions), "PDF text order or encoding is invalid"
    assert text.count("观测图.png") == 2 and text.rfind("观测图.png") > positions[-1]
    assert "blocked.png" not in text and "Synthetic font outage" not in text
    lines = subprocess.check_output(["pdfimages", "-list", str(source)], text=True).splitlines()
    figures = [line.split() for line in lines[2:]]
    assert len(figures) == 2 and all(row[2:5] == ["image", "32", "32"] for row in figures)
    assert figures[0][10:12] == figures[1][10:12], "The same image was embedded twice"
    assert all(row[12:14] == ["96", "96"] for row in figures), "A small image was enlarged"
    print("PASS searchable Chinese, ordered captions, one embedded image displayed twice and a missing-file label", flush=True)


def main(suite):
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    evidence = Path(os.environ["ARONA_EVIDENCE"]).resolve()
    engine = os.environ.get("ENGINE", "chromium")
    assert suite in CHECKPOINTS
    site_unavailable = suite == "dictation-site-unavailable"
    overlap = suite == "dictation-overlap"
    speech_diagnostic = suite == "speech-diagnostic"
    speech_baseline = speech_diagnostic and os.environ.get("ARONA_SPEECH_DIAGNOSTIC_BASELINE") == "1"
    speech_provider = {"dictation-boundaries": "qwen", "dictation-timeline": "openai",
                       "dictation-overlap": "openai", "dictation-timeline-dash": "dash",
                       "dictation-site-unavailable": "openai", "speech-diagnostic": "openai"}.get(suite)
    assert engine in ("chromium", "firefox", "webkit")
    assert web != lab and web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert not any(path.is_symlink() for path in web.rglob("*"))
    assert evidence != lab and evidence.is_relative_to(lab)
    evidence.mkdir(parents=True, mode=0o700, exist_ok=True)
    env = browser_env(lab, engine)
    transcript_lazy = suite == "first-visit" and os.environ.get("ARONA_TRANSCRIPT_LAZY_REGRESSION") == "1"
    if transcript_lazy:
        env["ARONA_TRANSCRIPT_LAZY_REGRESSION"] = "1"
    if suite == "aloud" and os.environ.get("ARONA_REOPEN_STREAM") == "1":
        env["ARONA_REOPEN_STREAM"] = "1"
    revoked_checkpoint = suite == "compact-write" and os.environ.get("ARONA_COMPACT_WRITE_REVOKE") == "1"
    if revoked_checkpoint:
        env["ARONA_COMPACT_WRITE_REVOKE"] = "1"
    repeated_checkpoint = suite == "compact-write" and os.environ.get("ARONA_COMPACT_WRITE_REPEAT") == "1"
    changed_checkpoint = suite == "compact-write" and os.environ.get("ARONA_COMPACT_WRITE_CHANGED") == "1"
    assert sum((revoked_checkpoint, repeated_checkpoint, changed_checkpoint)) <= 1
    if repeated_checkpoint:
        env["ARONA_COMPACT_WRITE_REPEAT"] = "1"
    if changed_checkpoint:
        env["ARONA_COMPACT_WRITE_CHANGED"] = "1"
    if suite == "output-speed" and "ARONA_SPEED_WIDTH" in os.environ:
        width = os.environ["ARONA_SPEED_WIDTH"]
        assert width in ("320", "390", "1440")
        env["ARONA_SPEED_WIDTH"] = width
    package_width = os.environ.get("ARONA_PACKAGE_WIDTH") if suite == "files" else None
    if package_width is not None:
        assert package_width in ("320", "390", "1440")
        env["ARONA_PACKAGE_WIDTH"] = package_width
    if suite == "list-order" and os.environ.get("ARONA_LIST_ORDER_SCOPED") == "1":
        env["ARONA_LIST_ORDER_SCOPED"] = "1"
    language = os.environ.get("ARONA_LIST_ORDER_LANGUAGE", "en") if suite == "list-order" else "en"
    if suite.startswith("pause-stop") and engine == "webkit":
        language = "zh-CN"
    if speech_diagnostic:
        language = "zh-CN"
    if speech_baseline:
        env["ARONA_SPEECH_DIAGNOSTIC_BASELINE"] = "1"
    assert language in ("en", "zh-CN")
    if suite == "list-order":
        env["ARONA_LIST_ORDER_LANGUAGE"] = language
    if overlap:
        width = os.environ.get("ARONA_DICTATION_WIDTH", "320")
        assert width in ("320", "1440")
        language = "zh-CN" if width == "320" else "en"
        env["ARONA_DICTATION_WIDTH"] = width
    if suite == "compass-edit" and os.environ.get("ARONA_COMPASS_SCOPED") == "1":
        env["ARONA_COMPASS_SCOPED"] = "1"
    if not site_unavailable and speech_provider in ("openai", "dash") and os.environ.get("ARONA_VOICE_PREVIEW") == "1":
        env["ARONA_VOICE_PREVIEW"] = "1"
    if (suite in ("recorded-dictation", "dictation-gestures") or speech_provider) and "ASTERING_LAB_SOUND_DIR" in os.environ:
        audio_dir = Path(os.environ["ASTERING_LAB_SOUND_DIR"]).resolve(strict=True)
        assert audio_dir.parent == lab and audio_dir.name.startswith("ps-") and (audio_dir / "only").is_socket()
        env.update(PULSE_SERVER=f"unix:{audio_dir}/only", PULSE_COOKIE=str(audio_dir / "cookie"))
    settings = dict(WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION="true", MAILER_ENABLED="false",
                    WEBHOOKS_ENABLED="false", RATELIMIT_NOAUTHLIMIT="90")
    with TemporaryDirectory(prefix="a3-arona-live-") as temp, database("c") as db:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        cli(db, files, "migrate", "init")
        cli(db, files, "migrate", "up")
        account_count = 3 if suite in ("project-grant", "task-files") else 2
        languages = ("en", "zh-CN") if suite == "dictation-gestures" else [language] * account_count
        users = [dict(signup(), language=locale) for locale in languages]
        with candidate(db, files, **settings) as base:
            for user in users:
                user["uid"] = call(base + "/api", "/register", 201, data=user)["id"]
        secret = secrets.token_hex(32)
        documents = {"token": secret.encode()}
        program = PEER.read_text()
        model_suite = {"module-revision": "scope", "module-drift": "scope", "file-access": "files",
                       "first-visit": "chat-navigation", "recorded-dictation": "voice-file",
                       "dictation-gestures": "voice-file",
                       "dictation-boundaries": "dock", "dock-geometry": "dock",
                       "cache-metrics": "output-speed", "usage-scopes": "output-speed", "mobile-composition": "chat-navigation", "column-budget": "column-delete",
                       "pause-stop-race-active": "pause-stop", "pause-stop-race-paused": "pause-stop",
                       "write-retry-stop-race": "write-retry",
                       "compact-stop": "parallel-compact",
                       "unread-overlays": "landscape"}.get(suite, suite)
        if model_suite in (
            "files", "pdf", "landscape", "scope", "sources", "dock", "aloud", "shared-chat",
            "compass-edit", "note-create", "note-delete", "parallel", "web-background",
            "parallel-compact", "board-background", "task-dialog", "automation-clock", "steer-recover", "runtime-timeline", "configuration",
            "project-grant", "segment-profile", "pause-stop", "unread-race", "list-order", "column-delete", "chat-navigation",
            "output-speed", "voice-file", "write-retry", "compact-write", "long-unread", "visible-timeline", "task-images", "task-files",
        ):
            documents["common"] = program.encode()
            program = Path(__file__).with_name(f"arona_{model_suite.replace('-', '_')}_peer.py").read_text()
        with ExitStack() as peers:
            host, events, mode = peers.enter_context(private_peer(work, DOMAIN, program, documents))
            connection = dict(
                id=CONNECTION, name="Isolated model", model="arona-lab", kind="chat",
                protocol="openai-chat", base_url=BASE, api_key=secret,
            )
            if suite in ("background", "files", "file-access", "pdf", "landscape", "unread-overlays", "task-images"):
                connection["input_types"] = ["text", "image"]
            if suite in ("sources", "web-background") or package_width is not None:
                connection["web_search_protocol"] = "openai-chat"
            if suite in ("runtime-timeline", "compact-write"):
                connection["auto_compact_tokens"] = 4100
            if suite == "usage-scopes":
                connection.update(context_window=200000, auto_compact_tokens=180000)
            permitted = dict(
                user_id=users[0]["uid"], connection_id=CONNECTION,
                protocol=connection["protocol"], base_url=BASE, address=host,
                ca_pem=(work / "ca.crt").read_text(),
            )
            runtime = {}
            if suite == "shared-chat":
                runtime.update(same_origin(), SUPERADMIN_IDS=str(users[0]["uid"]))
                permitted["allow_shared"] = True
            model_rules = [permitted]
            connections = [connection]
            if suite == "output-speed":
                model = "arona-non-streaming"
                connections.append(dict(connection, id=model, name="Non-streaming isolated model", non_streaming=True))
                model_rules.append(dict(permitted, connection_id=model))
            if suite == "mobile-composition":
                model = "arona-mobile-alternate"
                connections.append(dict(connection, id=model, name="Mobile alternate model", non_streaming=True))
                model_rules.append(dict(permitted, connection_id=model))
            if model_suite == "voice-file":
                audio = dict(connection, id="arona-file-speech", name="Isolated audio file model",
                             kind="transcription", protocol="openai-transcription", model="arona-audio-lab")
                connections.append(audio)
                model_rules.append(dict(permitted, connection_id=audio["id"], protocol=audio["protocol"]))
                if suite == "dictation-gestures":
                    model_rules.extend(dict(rule, user_id=users[1]["uid"]) for rule in tuple(model_rules))
            if speech_provider:
                speech_owner, speech_guest, speech_events = configure_live_dictation(
                    peers, lab, work, env, users, connections, model_rules, provider=speech_provider,
                    overlap=overlap,
                )
                runtime.update(same_origin())
            if site_unavailable or overlap:
                from voice_corpus import worker

                socket = peers.enter_context(worker(work / "site"))
                env["ARONA_SITE_SOCKET"] = runtime["NAVIGATION_SOCKET"] = str(socket)
            if suite == "configuration":
                remote_id = "arona-layout-remote"
                remote_key = secrets.token_hex(32)
                remote_root = work / "mcp"
                remote_root.mkdir()
                remote_code = MCP_MOCK.replace(
                    '"description":key}', '"description":"Fixture ledger entry","annotations":{"readOnlyHint":True}}',
                )
                remote_host, remote_events, _ = peers.enter_context(private_peer(
                    remote_root, "billing.example.invalid", remote_code, {"token": remote_key.encode()},
                ))
                runtime["MCP_PRIVATE_UPSTREAM"] = json.dumps(dict(
                    user_id=users[0]["uid"], connection_id=remote_id, url=MCP_BASE, address=remote_host,
                    ca_pem=(remote_root / "ca.crt").read_text(),
                ))
                remote = dict(id=remote_id, name="Fixture ledger", enabled=True, url=MCP_BASE,
                              preset="custom", transport="streamable_http", read_tools=["first"], api_key=remote_key)
                connections.append(dict(connection, id="arona-alternate", name="Alternate isolated model"))
                model_rules.append(dict(permitted, connection_id="arona-alternate"))
            if suite == "profile-model":
                alt = work / "saved-model"
                alt.mkdir()
                alt_key = secrets.token_hex(32)
                alt_code = Path(__file__).with_name("arona_profile_model_peer.py").read_text()
                alt_host, alt_events, _ = peers.enter_context(private_peer(
                    alt, DOMAIN, alt_code, dict(token=alt_key.encode(), common=PEER.read_bytes()),
                ))
                alt_id = "arona-saved-review"
                connections.append(dict(connection, id=alt_id, name="Saved review connection", api_key=alt_key))
                model_rules.append(dict(permitted, connection_id=alt_id, address=alt_host,
                                        ca_pem=(alt / "ca.crt").read_text()))
            runtime["MODEL_PRIVATE_UPSTREAMS"] = json.dumps(model_rules)
            if suite in ("automation", "automation-clock"):
                runtime["JOBS_AUTOMATIONS"] = "1"
            with candidate(db, files, **settings, **runtime) as base:
                credentials = {field: users[0][field] for field in ("username", "password")}
                token = call(base + "/api", "/login", data=credentials)["token"]
                options = dict(connections=connections, assistant=CONNECTION)
                if model_suite == "voice-file":
                    options.update(transcription=audio["id"], cleanup=CONNECTION)
                if suite == "dictation-gestures":
                    second = call(base + "/api", "/login", data={k: users[1][k] for k in credentials})["token"]
                    call(base + "/api", "/ai/settings", token=second, data=options)
                if speech_provider and not (site_unavailable or speech_diagnostic):
                    options["transcription"] = speech_owner["id"]
                if suite == "dictation-boundaries" or speech_diagnostic:
                    who = users[1]
                    reader = call(base + "/api", "/login", data={key: who[key] for key in ("username", "password")})
                    guest_options = dict(connections=[speech_guest])
                    if not speech_diagnostic:
                        guest_options["transcription"] = speech_guest["id"]
                    call(base + "/api", "/ai/settings", token=reader["token"], data=guest_options)
                call(base + "/api", "/ai/settings", token=token, data=options)
                if suite == "configuration":
                    call(base + "/api", "/user/settings/tcy-ai/mcp", token=token, method="PUT",
                         data=dict(revision=0, connections=[remote]))
                env["ARONA_PRIVATE_MODE"] = str(mode)
                script = suite
                if suite == "branch-diagnostics":
                    script = "branch"
                    env["ARONA_COMPACT_DIAGNOSTICS"] = "1"
                elif suite == "module-drift":
                    script = "module-revision"
                    env["ARONA_MODULE_DRIFT"] = "1"
                elif suite == "column-budget":
                    script = "column-delete"
                    env["ARONA_COLUMN_BUDGET"] = "1"
                elif suite == "unread-overlays":
                    script = "landscape"
                    env["ARONA_PORTRAIT_OVERLAYS"] = "1"
                elif suite == "dictation-timeline-dash":
                    script = "dictation-timeline"
                elif suite.startswith("pause-stop-race-"):
                    script = "pause-stop"
                    env["ARONA_PAUSE_STOP_RACE_TARGET"] = suite.removeprefix("pause-stop-race-")
                elif suite == "write-retry-stop-race":
                    script = "write-retry"
                    env["ARONA_WRITE_RETRY_STOP_RACE"] = "1"
                elif suite == "compact-stop":
                    script = "parallel-compact"
                    env["ARONA_COMPACT_STOP"] = "1"
                scenario = f"tests/arona-live-{script}.mjs"
                payload = json.dumps(dict(base=base, users=users, evidence=str(evidence), engine=engine))
                try:
                    # A reload or a new chat must not lose asset requests when
                    # another test adds or removes a Docker network interface.
                    if transcript_lazy or suite in {"steer-recover", "mobile-composition"} or (
                        suite == "branch-diagnostics" and engine == "webkit"
                    ):
                        status = browser_test(base, scenario, cwd=ROOT / "web", env=env,
                                              isolated=True, timeout=160, payload=payload)
                        if status:
                            raise subprocess.CalledProcessError(status, ["node", scenario])
                    else:
                        subprocess.run(
                            ["node", scenario], cwd=ROOT / "web",
                            input=payload, env=env, text=True, timeout=160, check=True,
                        )
                except subprocess.CalledProcessError:
                    print("Isolated provider checkpoints:", ", ".join(events()), flush=True)
                    if speech_provider:
                        print("Isolated recognizer checkpoints:", ", ".join(speech_events()), flush=True)
                    raise
                trace = events()
                expected = CHECKPOINTS[suite]
                if revoked_checkpoint:
                    expected = [*expected[:5], "retry withheld the revoked reference", "read of the stale reference was denied"]
                if repeated_checkpoint:
                    expected = [*expected, "proposed the same write using a different argument key order",
                                "same-turn replay made no new write and required no review",
                                "received an explicit new instruction in the original turn",
                                "explicit new instruction created a distinct task without review"]
                if changed_checkpoint:
                    expected = [*expected, "proposed the same write using a different argument key order",
                                "changed original revision permitted a distinct task without review"]
                if package_width == "1440":
                    expected = [
                        expected[0],
                        "verified that the isolated search only received the public query",
                        "verified search receipt returned to the attachment turn",
                        *expected[1:],
                    ]
                elif package_width is not None:
                    expected = [expected[0], "verified web search was absent from the model catalogue", *expected[1:]]
                assert trace == expected, trace
                print("PASS private TLS provider checkpoints:", ", ".join(trace[1:]), flush=True)
                if suite == "dictation-boundaries":
                    check_live_dictation(speech_events)
                if site_unavailable:
                    assert speech_events() == ["ready"], speech_events()
                    print("PASS exposed cloud connection received no authentication, PCM or recognition calls", flush=True)
                elif overlap:
                    check_overlap(speech_events)
                elif speech_diagnostic:
                    expected_speech = ["ready"]
                    if not speech_baseline:
                        expected_speech.extend(["handshake openai", "configured openai", "commit openai 9600",
                                                "caption openai", "closed"] * 2)
                    assert speech_events() == expected_speech, speech_events()
                    print("PASS 16 kHz baseline WAV never reached the provider" if speech_baseline else
                          "PASS each saved connection received exactly one 200 ms OpenAI WAV diagnostic", flush=True)
                elif speech_provider in ("openai", "dash"):
                    check_continuous_dictation(speech_events, speech_provider)
                if suite == "files":
                    verify_package(evidence, direct_pdf=package_width is not None)
                if suite == "pdf":
                    verify_pdf(evidence)
                if suite == "profile-model":
                    assert alt_events() == [
                        "ready", "the saved alternate connection received the one real model request",
                    ], alt_events()
                    print("PASS selected scenario reached its saved isolated model only", flush=True)
                if suite == "configuration":
                    assert remote_events() == [
                        "ready", "initialize", "notifications/initialized", "tools/list", "tools/list", "close",
                    ]
                    print("PASS selected MCP performed one bounded catalogue read in the isolated TLS peer", flush=True)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "tools")
