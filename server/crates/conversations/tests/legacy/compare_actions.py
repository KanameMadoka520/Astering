"""Cross-check selector coverage and inspect projected top-level key differences.

Both suites assert the same business outcomes in-process. This script checks
that each test ran, including expected refusals. It does not equate transport
objects with projected agent responses and never prints any record values.
"""
import argparse
import collections
import csv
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


def check_projections(delta, matrix):
    """Review drift in both directions, including new data sent to the model.

    Each policy row records the union of keys differing at any successful step
    for its tool. An omitted or changed row must be reviewed again. Fully
    reconciled tools keep their review row even when both sets are empty.
    """
    with Path(__file__).with_name("projections.csv").open(newline="", encoding="utf-8") as file:
        rows = list(csv.DictReader(file))
    checked = set()
    for row in rows:
        tool = row["tool"]
        require(tool in matrix.values() and tool not in checked, f"Unexpected review row {tool}")
        checked.add(tool)
        missing, extra = delta.get(tool, (set(), set()))
        require(row["only_v81"] == " ".join(sorted(missing)) and
                row["only_rust"] == " ".join(sorted(extra)), f"Review projection of {tool}")
        require(row["reason"].strip() and row["evidence"].strip(), f"Missing rationale for {tool}")
    require(set(delta) <= checked, "A new receipt difference requires review.")
    print(f"{len(rows)} reviewed tools, {len(delta)} with key differences")


def compare(go, rust, fields, check=False):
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
        if keys != prior:
            delta[tool][0].update(prior - keys)
            delta[tool][1].update(keys - prior)
    if check:
        check_projections(delta, matrix)
    if fields:
        for tool, (removed, added) in sorted(delta.items()):
            print(tool, "only-.81", ",".join(sorted(removed)), "only-Rust", ",".join(sorted(added)))
    print(f"{len(matrix)} steps, {len(set(matrix.values()))} tools, {len(denied)} expected refusals")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--fields", action="store_true", help="Inspect response keys only")
    parser.add_argument("--check-projections", action="store_true", help="Require reviewed output differences")
    args = parser.parse_args()
    compare(args.archive.read_text(), args.candidate.read_text(), args.fields, args.check_projections)
