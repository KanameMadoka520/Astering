"""Generate a strictly allow-listed public response from the pinned Go model.

No dependency on Go sources or an SDK is required to build the Rust service.
The output covers the public structs only. Keep the tests below them.
Regeneration is a review operation, never part of a production build.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

BASE = "e85623b711d479b37246e5506ee29a90e5fa9dee"
SOURCE = "pkg/modules/tcyai"
NAMES = """
Conversation ChatAttachment ConversationStorage CompactProgress ChatTurn Compaction
Usage ModelStep SteeringInstruction RunResult ToolCall SubagentTask ContextStatus
AutoCompaction AssistantOptions Operation RunBudget Action FunctionCall ToolModules
MCPPreparedOperation WebSearchResult WebSource
""".split()
SCALARS = {
    "string": "String", "bool": "bool", "time.Time": "String", "int": "i64", "int64": "i64",
}
OPTIONAL_SLICES = {("WebSearchResult", "sources"), ("ModelStep", "loaded_tools")}


def git(*args):
    return subprocess.check_output(["git", *args], text=True)


def structs():
    paths = git("ls-tree", "--full-tree", "-r", "--name-only", BASE, "--", f":(top){SOURCE}").splitlines()
    source = "\n".join(
        git("show", f"{BASE}:{path}") for path in paths
        if path.endswith(".go") and not path.endswith("_test.go")
    )
    return dict(re.findall(r"type\s+(\w+)\s+struct\s*\{(.*?)\n\}", source, re.S))


def generate(go, schemas):
    yield """// Generated from v2.7.1-aster.81 by tests/legacy/project.py.
// Only public types. Private states, contexts and opaque native blobs must not enter this graph.
use super::null_vec;
use serde::{Deserialize, Serialize};"""
    for name in NAMES:
        extra = "Clone, " if name == "ChatAttachment" else ""
        yield f"\n#[derive({extra}Default, Deserialize, Serialize)]\n#[serde(default)]"
        yield f"pub(crate) struct {name} {{"
        if name == "RunResult":
            yield '    #[cfg(feature = "http")]'
            yield '    #[serde(skip_serializing_if = "Option::is_none")]'
            yield '    pub subagent_access: Option<astering_agent_runtime::ChildAccess>,'
            yield '    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]'
            yield '    pub subagent_servers: std::collections::BTreeMap<String, String>,'
        exported = set()
        for line in go[name].splitlines():
            field = re.search(r'^\s*\w+\s+([\w.\[\]*]+)\s+`json:"([^"]+)', line)
            if not field or field[2] == "-":
                continue
            kind, tag = field.groups()
            key = tag.split(",")[0]
            exported.add(key)
            base = kind.lstrip("[]*")
            assert base in SCALARS or base in NAMES, (key, kind)
            rust = SCALARS.get(base, base)
            if kind.startswith("[]"):
                rust = f"Vec<{rust}>"
                if (name, key) in OPTIONAL_SLICES:
                    rust = f"Option<{rust}>"
                else:
                    yield '    #[serde(deserialize_with = "null_vec")]'
            elif kind.startswith("*"):
                rust = f"Option<{rust}>"
            if ",omitempty" in tag and rust != "ToolModules":
                predicate = {
                    "bool": "std::ops::Not::not", "String": "String::is_empty", "i64": "super::zero",
                    "Vec": "Vec::is_empty", "Option": "Option::is_none",
                }[rust.split("<")[0]]
                yield f'    #[serde(skip_serializing_if = "{predicate}")]'
            if key == "type":
                key = "r#type"
            yield f"    pub {key}: {rust},"
            # Explicit, backwards-compatible additions to the old wire types.
            if (name, key) == ("ChatTurn", "retryable"):
                yield '    #[serde(skip_deserializing, skip_serializing_if = "String::is_empty")]'
                yield '    pub resume_policy: String,'
                yield '    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]'
                yield '    pub execution_id: Option<crate::Uuid>,'
            if (name, key) == ("Usage", "cached"):
                yield '    #[serde(skip_serializing_if = "Option::is_none")]'
                yield '    pub cache_created: Option<i64>,'
        yield "}"
        assert exported == set(schemas[name]["properties"]) - {"$schema"}, name


if __name__ == "__main__":
    schema = json.loads(Path(sys.argv[1]).read_text())["components"]["schemas"]
    print("\n".join(generate(structs(), schema)))
