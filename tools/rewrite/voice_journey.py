"""Exercise the installed app with synthetic audio and its isolated site recognizer."""

import argparse
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess as sp
import tempfile
import wave

from browser_env import browser_env
from restore import ROOT, database, dump, new, restore, verify_lab
from voice_bilingual import generate
from voice_corpus import corpus, worker


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument(
        "cases", nargs="+",
        choices=("recovery", "aliases", "sentences", "device", "deviceTouch", "routing", "account",
                 "quiet", "dock", "keyboard", "passage", "decline", "hold"),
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
        with worker(root / "run") as socket, new(
            db, files, web_root=args.web, navigation_socket=socket
        ) as base:
            config = dict(
                base=base.removesuffix("/api"),
                password=os.environ["LAB_LOGIN"],
                evidence=str(evidence),
                cases=args.cases,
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
