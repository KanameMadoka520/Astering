"""Record and verify the project restore operation on the synthetic history lab."""

import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import signal

from account_flow import terminate
from history_journey import run
from preview import preview_root
from restore import candidate_binary, verify_lab


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("evidence")
    parser.add_argument("--width", type=int, action="append", choices=(320, 390, 1366))
    parser.add_argument(
        "--smoke", action="store_true", help="run assertions without recording or timed holds"
    )
    parser.add_argument(
        "--localized-names",
        action="store_true",
        help="require Chinese generated snapshot names in the web UI and stable API names",
    )
    args = parser.parse_args()
    widths = args.width or [1366, 390, 320]
    if len(widths) != len(set(widths)):
        parser.error("each width may be supplied once")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    verify_lab()
    available = next(
        int(line.split()[1])
        for line in Path("/proc/meminfo").read_text().splitlines()
        if line.startswith("MemAvailable:")
    )
    assert available >= 5 * 1024 * 1024, "Recording requires at least 5 GiB available memory"
    lab_dir = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert re.fullmatch(r"history-video-[a-zA-Z0-9-]+", args.evidence)
    binary = candidate_binary().resolve(strict=True)
    assert binary.parent.name.startswith("opt"), "The video must use an optimized frozen candidate"
    manifest = preview_root(args.bundle) / ".vite/manifest.json"
    evidence = lab_dir / args.evidence
    evidence.mkdir()
    artifacts = {"profile": binary.parent.name, "web": args.bundle, "available_mib_at_start": available // 1024}
    for key, path in (("backend_sha256", binary), ("manifest_sha256", manifest)):
        with path.open("rb") as source:
            artifacts[key] = file_digest(source, "sha256").hexdigest()
    (evidence / "artifacts.json").write_text(json.dumps(artifacts, indent=2) + "\n")
    (evidence / "recording.json").write_text(json.dumps({
        "widths": widths,
        "record": not args.smoke,
        "localizedNames": args.localized_names,
    }, indent=2) + "\n")
    status = 1
    try:
        args.engine = "chromium"
        args.suite = "versions-video"
        status = run("candidate", args, evidence)
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
