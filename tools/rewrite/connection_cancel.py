"""Reproduce a dropped BEGIN and check same-session reuse in a fresh private DB."""

import os
from pathlib import Path
import subprocess
import sys

from restore import database, verify_lab

if __name__ == "__main__":
    if not __debug__ or len(sys.argv) != 2:
        raise SystemExit("Pass the local astering lib test executable")
    verify_lab()
    test = Path(sys.argv[1]).resolve(strict=True)
    if not test.is_file() or not os.access(test, os.X_OK):
        raise SystemExit("Expected a test binary")
    with database("b") as db:
        url = f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}"
        result = subprocess.run(
            [
                test, "--ignored", "--exact",
                "config::database::cancellation::cancelled_begin_releases_the_transaction_before_reuse",
            ],
            env={"ASTERING_CANCEL_TEST_DATABASE": url},
            text=True,
            capture_output=True,
            timeout=30,
        )
        print(result.stdout)
        if result.returncode or "1 passed;" not in result.stdout:
            raise SystemExit("Cancelled transaction check failed or did not run")
