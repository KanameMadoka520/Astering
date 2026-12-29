"""Exercise the shared-copy confirmation on disposable .81 and candidate services."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import re
import signal

from browser_apps import app_copy, terminate
from browser_env import browser_env
from browser_loopback import browser_test
from restore import ROOT, verify_lab


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("web", type=Path)
    options.add_argument("evidence")
    options.add_argument("--version", choices=("both", "legacy", "candidate"), default="both")
    options.add_argument("--observe", action="store_true", help="Expect the original candidate warning without counts")
    args = options.parse_args()
    verify_lab()
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    if not web.is_relative_to(lab) or not re.fullmatch(r"copy-audience-[a-z0-9-]+", args.evidence):
        options.error("use an isolated bundle and a unique copy-audience evidence name")
    output = lab / args.evidence
    output.mkdir()
    print("Web manifest", sha256((web / ".vite/manifest.json").read_bytes()).hexdigest(), flush=True)
    versions = ("legacy", "candidate") if args.version == "both" else (args.version,)
    results = []
    for version in versions:
        folder = output / version
        folder.mkdir()
        with app_copy(version, web) as (origin, _):
            env = browser_env(lab, "chromium")
            env.update(LAB_ORIGIN=origin, APP_VERSION=version, APP_EVIDENCE=str(folder),
                       COPY_AUDIENCE_OBSERVE=str(int(args.observe)), SYNTHETIC_LAB_LOGIN=os.environ["LAB_LOGIN"])
            result = browser_test(origin, "tests/copy-audience-flow.mjs", cwd=ROOT / "web",
                                  env=env, isolated=True, timeout=100)
            results.append(result)
            print("Result", version, result, flush=True)
    return int(any(results))


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
