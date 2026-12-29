"""Exercise the installed app with synthetic audio and its isolated site recognizer."""

import argparse
from base64 import b64encode
from contextlib import contextmanager
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import socket
import subprocess as sp
import tempfile
import wave

from browser_accounts import proxy
from browser_env import browser_env
from restore import ROOT, database, dump, new, restore, verify_lab
from voice_bilingual import generate
from voice_corpus import corpus, worker
from traffic_http import candidate


@contextmanager
def site(db, files, web, recognizer, *, android):
    if not android:
        with new(db, files, web_root=web, navigation_socket=recognizer) as base:
            yield base.removesuffix("/api")
        return
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = web.resolve(strict=True)
    assert web.is_relative_to(lab) and (web / ".vite/manifest.json").is_file()
    assert recognizer == files.parent / "run" / "recognize.sock"
    assert recognizer.resolve(strict=True) == recognizer and recognizer.is_socket()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"https://127.0.0.1:{port}"
    with candidate(
        db, files, WEB_ROOT=str(web), NAVIGATION_SOCKET=str(recognizer),
        SERVICE_PUBLICURL=origin + "/", SERVICE_IPEXTRACTIONMETHOD="xff",
        SERVICE_TRUSTEDPROXIES="127.0.0.1/32",
    ) as upstream, proxy(files.parent, port, upstream):
        yield origin


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument(
        "cases", nargs="+",
        choices=("recovery", "aliases", "sentences", "device", "deviceTouch", "routing", "account",
                 "quiet", "dock", "keyboard", "passage", "decline", "hold", "nativeTouch", "answers"),
    )
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    evidence = Path(tempfile.mkdtemp(dir=lab, prefix="voice-journey-"))
    notes, clip = corpus()[0][25]
    samples = [clip]
    if {"sentences", "quiet", "dock", "decline"} & set(args.cases):
        rows = [
            ("correction", "drive", "打开日历，不对，打开网盘。"),
            ("english", "notes", "Please open notes"),
            ("dictation", "", "今天下午整理三份材料，然后记录下一步的计划。"),
        ]
        if {"quiet", "decline"} & set(args.cases):
            rows.append(("voice stop", "", "停止录音。"))
        if "decline" in args.cases:
            rows.extend([
                ("ambiguous note", "", "打开笔记研究计划。"),
                ("decline note", "", "不是这个。"),
                ("resume control", "drive", "打开网盘。"),
            ])
        samples.extend(generate(lab / "asr-eval", rows, repeatable=True))
    answers = {}
    if "answers" in args.cases:
        # The same generated phrases and attenuated/noisy inputs as .81
        # voice-navigation:571,592. Reject substituted or private recordings.
        assets = Path(os.environ["ASTERING_SYNTHETIC_VOICE"]).resolve(strict=True) / "speech"
        for label, digest in {
            "06": "02c97e8c2527056ea6e7fa94e48915718689a5a3bc082d3d6f2e355cd01009e3",
            "06-veryQuiet": "8c677fb3e9ea591deddb19588254e0c821fa457b355e7ed5009fc9136add2912",
            "confirm": "1af36cecd521f60923fcc6a729e559a233ee1d6706c104c904c1c322f44d154b",
            "13-noise10": "6c80537b4c6aac34bcc5f0ca9aa464a81dddbdd652e32c52ec526c621b454028",
        }.items():
            path = assets / (label + ".wav")
            assert path.is_file() and not path.is_symlink() and path.stat().st_size <= 480044
            audio = path.read_bytes()
            if sha256(audio).hexdigest() != digest:
                raise ValueError("Unrecognized synthetic phrase")
            answers[label] = len(samples)
            samples.append(audio)
    print("Source SHA256", *(sha256(s).hexdigest() for s in samples), flush=True)
    print("browser evidence", evidence.name, flush=True)
    with tempfile.TemporaryDirectory() as work, database("a") as db:
        root = Path(work)
        files = root / "files"
        files.mkdir()
        archive = root / "dump"
        restore(db, archive, dump("reference", archive))
        microphone = root / "voice.wav"
        with wave.open(BytesIO(clip), "rb") as source, wave.open(str(microphone), "wb") as target:
            assert source.getnchannels() == 1 and source.getsampwidth() == 2
            target.setparams(source.getparams())
            silence = bytes(source.getframerate() * 2)
            target.writeframes(silence[:len(silence) // 2] + source.readframes(source.getnframes()) + silence * 2)
        with worker(root / "run") as recognizer, site(
            db, files, args.web, recognizer, android="nativeTouch" in args.cases
        ) as base:
            config = dict(
                base=base,
                password=os.environ["LAB_LOGIN"],
                evidence=str(evidence),
                cases=args.cases,
                answers=answers,
                notes=notes,
                clips=[b64encode(sample).decode("ascii") for sample in samples],
                microphone=str(microphone),
            )
            sp.run(
                ["node", "tests/voice-journey.mjs"],
                input=json.dumps(config),
                text=True,
                cwd=ROOT / "web",
                env=browser_env(lab, "chromium"),
                check=True,
                timeout=150,
            )


if __name__ == "__main__":
    main()
