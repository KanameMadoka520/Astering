"""Verify same-page connection drafts without contacting a model provider."""

import argparse
import json
import os
from pathlib import Path
import subprocess

from browser_apps import app_copy
from browser_env import browser_env
from restore import ROOT, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("engine", choices=("chromium", "webkit", "firefox"))
    parser.add_argument("width", type=int, choices=(320, 390))
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert args.web.resolve(strict=True).is_relative_to(lab) and args.out.resolve().is_relative_to(lab)
    assert (args.web / ".vite/manifest.json").is_file() and not any(p.is_symlink() for p in args.web.rglob("*"))
    args.out.mkdir(exist_ok=False)
    with app_copy("candidate", args.web) as (base, _):
        subprocess.run(
            ["node", "tests/model-drafts-ui.mjs"],
            cwd=ROOT / "web",
            env=browser_env(lab, args.engine),
            input=json.dumps(dict(base=base, output=str(args.out), engine=args.engine, width=args.width,
                                  password=os.environ["LAB_LOGIN"])),
            text=True,
            timeout=120,
            check=True,
        )


if __name__ == "__main__":
    main()
