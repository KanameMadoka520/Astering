"""Static .81 audit-name parity only. No writer, user or license required."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]


def main():
    listeners = (ROOT / "pkg/models/listeners.go").read_text()
    constants = dict(re.findall(r'\b(Action\w+)\s*=\s*"([^"]+)"',
                                (ROOT / "pkg/audit/entry.go").read_text()))
    required = {constants[key] for key in re.findall(r'\baudit\.(Action\w+)', listeners)}
    assert required == set(constants.values()) and len(required) == 42
    root = ROOT / "server/crates/identity/src/licensing"
    files = [root / "audit.rs", *sorted((root / "audit").rglob("*.rs"))]
    observed = {}
    for path in files:
        # Keep test cases and example comments out of the comparison.
        source = path.read_text().split("#[cfg(test)]", 1)[0]
        for line in source.splitlines():
            if line.lstrip().startswith("//"):
                continue
            for name in re.findall(r'"([a-z_]+(?:\.[a-z_]+)+)"', line):
                if name in required:
                    observed[name] = path.relative_to(root)
    assert required == observed.keys(), sorted(required - observed.keys())
    print(f"PASS {len(required)} .81 action names in Rust projections. No delivery tested.")


if __name__ == "__main__":
    main()
