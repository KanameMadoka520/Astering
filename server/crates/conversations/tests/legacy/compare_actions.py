"""Cross-check selector coverage and inspect projected top-level key differences.

Both suites assert the same business outcomes in-process. This script checks
that each test ran, including expected refusals. It does not equate transport
objects with projected agent responses and never prints any record values.
"""
import argparse
import collections
import json
from pathlib import Path
import re


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def cases(text):
    rows = {}
    pattern = r"case (\d+) (\w+) (keys|denied)=([a-zA-Z0-9_$,]*)$"
    for index, tool, kind, value in re.findall(pattern, text, re.MULTILINE):
        i = int(index)
        require(i not in rows, f"Duplicate output at step {i}")
        rows[i] = tool, kind, set(value.split(","))
    return rows


def compare(go, rust, fields):
    rules = json.loads(Path(__file__).with_name("tool-cases.json").read_text())
    matrix = {i: step["tool"] for i, step in enumerate(rules)}
    denied = {i for i, step in enumerate(rules) if step.get("deny")}
    expect = [(i, f) for i, f in matrix.items()]
    actual = [(int(n), f) for n, f in re.findall(
        r"--- PASS: TestA3ArchivedToolActions/(\d+)_(\w+) ", go)]
    require(actual == expect, "The .81 archive reported different tests or outcomes.")
    require(f"v81 actions {len(matrix)}, tools {len(set(matrix.values()))}," in go,
            "The .81 runner did not report complete coverage.")
    require("test result: ok." in rust and "domain::legacy::v81_tool_journey" in rust
            and "test result: FAILED" not in rust, "Missing successful Rust test.")
    old, new = cases(go), cases(rust)
    require(set(old) == set(matrix) - denied, "Unexpected .81 receipts.")
    require(set(new) == set(matrix), "Incomplete Rust output.")
    delta = collections.defaultdict(lambda: [set(), set()])
    for n, tool in matrix.items():
        name, result, keys = new[n]
        require(name == tool, f"Unexpected Rust tool at step {n}")
        if n in denied:
            require(result == "denied", f"Missing Rust refusal at step {n}")
            continue
        legacy, kind, prior = old[n]
        require(legacy == tool and kind == result == "keys", f"Different outcomes at step {n}")
        if fields and keys != prior:
            delta[tool][0].update(prior - keys)
            delta[tool][1].update(keys - prior)
    for tool, (removed, added) in sorted(delta.items()):
        print(tool, "only-.81", ",".join(sorted(removed)), "only-Rust", ",".join(sorted(added)))
    print(f"{len(matrix)} steps, {len(set(matrix.values()))} tools, {len(denied)} expected refusals")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--fields", action="store_true", help="Inspect response keys only")
    args = parser.parse_args()
    compare(args.archive.read_text(), args.candidate.read_text(), args.fields)
