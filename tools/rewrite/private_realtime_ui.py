"""Only used by private_realtime.py with --web and --out for browser assertions."""

import argparse
import json
import os
from pathlib import Path
import select
import subprocess as sp

from browser_env import browser_env
from private_models import SETTINGS, SHARES
from restore import ROOT


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--engine", choices=["chromium", "webkit", "firefox"], default="chromium")
    parser.add_argument("--width", type=int, choices=[320, 390, 1366], default=390)
    parser.add_argument("--zh", action="store_true")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--control", action="store_true")
    group.add_argument("--note-stop", action="store_true")
    args = parser.parse_args()
    args.lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    args.web = args.web.resolve(strict=True)
    args.out = args.out.resolve()
    assert args.web.is_relative_to(args.lab) and args.out.is_relative_to(args.lab)
    assert (args.web / "index.html").is_file()
    assert not any(path.is_symlink() for path in args.web.rglob("*"))
    args.out.mkdir(exist_ok=False)
    return args


def prepare(guest, call, zh):
    call(
        "/user/settings/general",
        dict(language="zh-CN" if zh else "en", frontend_settings=dict(live_notes_auto_append=True)),
        who=guest,
        method="PATCH",
    )
    # A draft needs a chat model. An alternative live ASR default makes
    # accidental microphone rerouting visible. Neither may be called.
    chat = dict(
        id="editor",
        name="Editor",
        kind="chat",
        model="unused",
        protocol="openai-chat",
        base_url="https://unused.example.invalid/v1",
    )
    alt = dict(
        id="personal",
        name="Personal",
        kind="transcription",
        model="gpt-realtime-whisper",
        protocol="openai-realtime",
        base_url="https://unused.example.invalid/v1",
        api_key="test-key",
    )
    call(
        SETTINGS,
        dict(connections=[chat, alt], assistant="editor", transcription="personal"),
        who=guest,
    )


def journey(options, site, note, flow, shared, guest, call):
    params = dict(
        site=site,
        password=os.environ["LAB_LOGIN"],
        output=str(options.out),
        width=options.width,
        zh=options.zh,
        note=note,
        flow=flow,
        shared=shared,
    )
    # The browser only gets the reader fixture. The owner revokes in a
    # separate Python session once the actual partial caption is visible.
    env = browser_env(options.lab, options.engine)
    if "ASTERING_LAB_SOUND_DIR" in os.environ:
        audio = Path(os.environ["ASTERING_LAB_SOUND_DIR"]).resolve(strict=True)
        assert audio.parent == options.lab and audio.name.startswith("ps-")
        assert (audio / "only").is_socket()
        env.update(PULSE_SERVER=f"unix:{audio}/only", PULSE_COOKIE=str(audio / "cookie"))
    with sp.Popen(
        ["node", "tests/private-realtime.mjs"],
        cwd=ROOT / "web",
        env=env,
        stdin=sp.PIPE,
        stdout=sp.PIPE,
        text=True,
    ) as proc:
        try:
            proc.stdin.write(json.dumps(params))
            proc.stdin.close()
            if flow == "note-stop":
                assert proc.wait(timeout=110) == 0
                assert not proc.stdout.read()
                call(SHARES + "/" + shared.removeprefix("shared-"), code=204, method="DELETE")
                return
            request = "revoke\n" if flow == "control" else "partial\n"
            wait = 125 if flow == "control" else 55
            assert select.select([proc.stdout], [], [], wait)[0], "no revoke signal"
            assert proc.stdout.readline() == request, "browser failed before revocation"
            call(SHARES + "/" + shared.removeprefix("shared-"), code=204, method="DELETE")
            assert proc.wait(timeout=45) == 0
            assert not proc.stdout.read()
        finally:
            if proc.poll() is None:
                proc.kill()
