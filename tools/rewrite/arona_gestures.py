"""Run the E016 comparison against the disposable .81 browser application."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess

from browser_apps import app_copy
from browser_env import browser_env
from restore import ROOT, verify_lab


def main(args):
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert re.fullmatch(r"arona-gesture-[a-z0-9-]+", args.evidence)
    evidence = lab / args.evidence
    evidence.mkdir(mode=0o700)
    env = browser_env(lab, args.engine)
    env["ARONA_LEGACY_GESTURES"] = "1"
    if args.engine == "webkit" and "ASTERING_LAB_SOUND_DIR" in os.environ:
        sound = Path(os.environ["ASTERING_LAB_SOUND_DIR"]).resolve(strict=True)
        assert sound.parent == lab and sound.name.startswith("ps-") and (sound / "only").is_socket()
        env.update(PULSE_SERVER=f"unix:{sound}/only", PULSE_COOKIE=str(sound / "cookie"))
    users = [dict(username=name, password=os.environ["LAB_LOGIN"]) for name in ("reader", "mapper")]
    with app_copy("legacy", ROOT / "web") as (base, _):
        subprocess.run(
            ["node", "tests/arona-live-dictation-gestures.mjs"], cwd=ROOT / "web",
            input=json.dumps(dict(base=base, users=users, evidence=str(evidence), engine=args.engine)),
            env=env, text=True, timeout=160, check=True,
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence")
    parser.add_argument("engine", choices=("chromium", "webkit"))
    main(parser.parse_args())
