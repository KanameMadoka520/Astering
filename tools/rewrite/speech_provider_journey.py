"""Exercise speech provider settings on a disposable Rust browser fixture."""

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
    parser.add_argument("width", type=int, choices=(320, 390, 1366, 1440))
    parser.add_argument("language", choices=("zh-CN", "en"))
    parser.add_argument("--legacy", action="store_true", help="compare the .81 Chinese provider controls")
    parser.add_argument("--openai", action="store_true", help="verify the two 24 kHz presets and their options")
    args = parser.parse_args()
    if args.legacy and args.language != "zh-CN":
        parser.error("The legacy comparison uses the original Chinese assertions")
    if args.legacy and args.openai:
        parser.error("The .81 runner compares Alibaba region controls")
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert args.web.resolve(strict=True).is_relative_to(lab) and args.out.resolve().is_relative_to(lab)
    assert (args.web / ".vite/manifest.json").is_file() and not any(p.is_symlink() for p in args.web.rglob("*"))
    args.out.mkdir(exist_ok=False)
    with app_copy("legacy" if args.legacy else "candidate", args.web) as (base, _):
        script = "speech-provider-legacy" if args.legacy else (
            "speech-provider-openai" if args.openai else "speech-provider-journey"
        )
        subprocess.run(
            ["node", f"tests/{script}.mjs"],
            cwd=ROOT / "web",
            env=browser_env(lab, args.engine),
            input=json.dumps(dict(base=base, output=str(args.out), engine=args.engine, width=args.width,
                                  language=args.language, password=os.environ["LAB_LOGIN"])),
            text=True,
            timeout=85,
            check=True,
        )


if __name__ == "__main__":
    main()
