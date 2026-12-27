"""Compare redacted runtime-only checkpoints, independent of call order."""
from argparse import ArgumentParser
import json
from pathlib import Path
import re

TOOLS = set("""
ask_user find_tools invoke_tool list_chat_attachments view_attachment
read_tool_result find_mcp_tools call_mcp_tool delegate_tasks web_search
""".split())
HERE = Path(__file__).resolve().parent
MARKER = re.compile(r"\bA3AGENT (v81|rust) ([a-z-]+) (\d+)$")


def check(log, engine, expected):
    found = {}
    witness = "v81 agent protocol executed" if engine == "v81" else "test result: ok."
    if witness not in log or "FAILED" in log or "--- FAIL:" in log or "--- SKIP:" in log:
        raise ValueError(f"{engine} missing successful enclosing test result")
    for line in log.splitlines():
        if "A3AGENT " not in line:
            continue
        row = MARKER.search(line)
        if not row or row[1] != engine:
            raise ValueError(f"{engine} malformed or mixed witness")
        if row[2] in found:
            raise ValueError(f"{engine} repeated {row[2]}")
        found[row[2]] = int(row[3])
    if expected.keys() != found.keys():
        raise ValueError(f"{engine} missing {sorted(expected.keys() - found.keys())}, "
                         f"extra {sorted(found.keys() - expected.keys())}")
    errors = [step for step, value in found.items() if expected[step] != value]
    if errors:
        raise ValueError(f"{engine} changed behavior in {errors}")
    return found


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("v81", type=Path)
    parser.add_argument("rust", type=Path)
    args = parser.parse_args()
    cases = json.loads((HERE / "agent-cases.json").read_text())
    expected = {key: value for key, tool, value, label in cases}
    if len(cases) != len(expected) or {row[1] for row in cases} != TOOLS:
        raise ValueError("Check scenario keys and the tool inventory")
    old = check(args.v81.read_text(), "v81", expected)
    new = check(args.rust.read_text(), "rust", expected)
    for key, tool, _, label in cases:
        print(f"{tool}\t{key}\t{old[key]}\t{new[key]}\t{label}")
    print(f"v81/rust matched {len(expected)} runtime checkpoints across {len(TOOLS)} tools including invoke_tool")


if __name__ == "__main__":
    main()
