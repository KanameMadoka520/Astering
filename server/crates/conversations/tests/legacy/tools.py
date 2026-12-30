"""Generate and cross-check a local tool ledger. No login or app startup."""
from pathlib import Path
import csv
import json
import re
import sys

dst = Path(__file__).with_name("tools.csv")
repo = dst.resolve().parents[5]
sys.path.insert(0, str(repo / "tools/rewrite"))
from legacy_source import paths, read_text

source = "pkg/modules/tcyai"
host = repo / "server/crates/app/src/assistant"
agent = repo / "server/crates/agent-runtime/src"
catalog = {}
rows = {}
for path in sorted(map(Path, paths(source))):
    if path.parent.as_posix() != source or path.suffix != ".go" or path.name.endswith("_test.go"):
        continue
    for hit in re.finditer(r'(?:tool|add)\("(\w+)"', read_text(path.as_posix())):
        key = hit.group(1)
        if key in catalog:
            raise ValueError(f"duplicate declaration {key}")
        catalog[key] = path.name
if len(sys.argv) > 1:
    actual = [row['function']['name'] for row in json.loads(Path(sys.argv[1]).read_text())]
    assert len(set(actual)) == len(actual)
    assert set(actual) == set(catalog) - {"invoke_tool"}, set(catalog).symmetric_difference(actual)
if dst.exists():
    with dst.open() as f:
        rows.update((row["tool"], row) for row in csv.DictReader(f))

# Keep the replay evidence linked to the exact zero-based scenario numbers.
cases = {}
for index, action in enumerate(json.loads(dst.with_name("tool-cases.json").read_text())):
    name = action["tool"]
    if name not in catalog:
        raise ValueError(f"unknown replay action {name}")
    cases.setdefault(name, []).append(f"{index:03d}")

fields = ["tool", "legacy", "rust", "stage", "evidence", "pending"]
declarations = set(re.findall(r'entry\(\s*"(\w+)"', (host / "catalog.rs").read_text()))
for path in sorted((host / "catalog").glob("*.rs")):
    declared = set(re.findall(r'entry\(\s*"(\w+)"', path.read_text()))
    assert not declared.intersection(declarations), path
    declarations.update(declared)
assert declarations <= catalog.keys(), declarations - catalog.keys()
runtime = {
    "ask_user": "engine/conversation",
    "find_tools": "engine/discovery",
    "invoke_tool": "engine/discovery",
    "list_chat_attachments": "engine/conversation",
    "read_tool_result": "engine/conversation",
    "view_attachment": "engine/conversation",
    "delegate_tasks": "engine/delegate",
    "web_search": "engine/search",
    "find_mcp_tools": "engine/external",
    "call_mcp_tool": "engine/external",
}

runtime_steps = {}
for key, name, _, _ in json.loads(dst.with_name("agent-cases.json").read_text()):
    runtime_steps.setdefault(name, []).append(key)
if runtime_steps.keys() != runtime.keys():
    raise ValueError("runtime-only tools and agent witness differ")

with dst.open("w", newline="") as f:
    writer = csv.DictWriter(f, fieldnames=fields, lineterminator="\n")
    writer.writeheader()
    for name in sorted(catalog):
        rust = stage = evidence = ""
        if name in runtime:
            path = agent / (runtime[name]+".rs")
            assert path.exists()
            rust = str(path.relative_to(repo))
            stage = "已接线"
        if name in declarations:
            rust = str((host / "catalog.rs").relative_to(repo))
            stage = "已声明"
        item = rows.get(name, {})
        evidence = item.get("evidence", "").split(" / v81_tool_journey [", 1)[0]
        if name in runtime_steps:
            evidence = evidence.split(" / v81_agent [", 1)[0]
            evidence += f" / v81_agent [{','.join(runtime_steps[name])}]"
        if name in cases:
            evidence += f" / v81_tool_journey [{','.join(cases[name])}]"
        writer.writerow(dict(
            tool=name, legacy=catalog[name], rust=item.get("rust") or rust,
            stage=item.get("stage") if item.get("stage") and item["stage"] != "待实现" else (stage or "待实现"),
            evidence=evidence, pending=item.get("pending", "完整兼容验收")))
print(f"{len(catalog)-1} tools + invoke_tool | {len(runtime)} runtime entries, {len(declarations)} app declarations")
