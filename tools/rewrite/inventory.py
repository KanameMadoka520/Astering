"""Reproduce the *baseline*, never infer parity from a route name or a status code."""
import argparse
import collections
import csv
import json
from pathlib import Path
import re
import subprocess

BASE = "e85623b711d479b37246e5506ee29a90e5fa9dee"
ROOT = Path(__file__).resolve().parents[2]
DOC = ROOT / "docs/rewrite"
PATHS = subprocess.check_output(["git", "ls-tree", "-r", "--name-only", BASE], cwd=ROOT, text=True).splitlines()
rows = []


def read(name):
    return subprocess.check_output(["git", "show", f"{BASE}:{name}"], cwd=ROOT, text=True)


def record(area, entry, source, line):
    rows.append((area, entry, f"{source}:{line}"))


def scan(source, area, pattern):
    for line, text in enumerate(read(source).splitlines(), 1):
        for match in re.finditer(pattern, text):
            record(area, " ".join(match.groups()), source, line)


def static_inventory():
    source = "pkg/routes/routes.go"
    groups = {"a": "", "u": "/user", "n": "", "tr": "", "ur": "", "m": "/migration", "admin": "/admin"}
    for i, line in enumerate(read(source).splitlines(), 1):
        match = re.match(r'^\s*(\w+)\.(GET|POST|DELETE|PUT|PATCH|HEAD|OPTIONS|Any)\("([^"]*)"', line)
        if not match:
            continue
        group, method, path = match.groups()
        if i >= 522 and group in groups:
            name = groups[group] + path
            record("v1", method + " /api/v1" + name, source, i)
        else:
            record("raw", method + " " + {"e": "", "a": "/api/v2", "f": "/feeds", "wkg": "/.well-known", "c": "/dav"}[group] + path, source, i)
    scan("frontend/src/router/index.ts", "web", r"""^\s*(?:\{)?path:\s*['"]([^'"]+)['"]""")
    scan("pkg/modules/mcp/exposure.go", "MCP", r'^\s*"([^"]+)":\s*(catalogTool|typedTool)')
    scan("pkg/config/config.go", "config", r'Key\s*=\s*`([^`]+)`')
    for file in PATHS:
        if file.endswith("_test.go"):
            continue
        if re.fullmatch(r'pkg/migration/\d+\.go', file):
            record("migration", Path(file).stem, file, 1)
        if file.startswith("pkg/cmd/") and file.endswith(".go"):
            scan(file, "CLI", r'^\s*Use:\s*"([^"]+)"')
        if file.startswith("pkg/modules/tcyai/") and file.endswith(".go"):
            scan(file, "Arona", r'\btool\("([a-z0-9_]+)"')
        if file.endswith("/MainActivity.java"):
            scan(file, "Android", r'\bcase "([^"]+)":')
        if file.startswith("docs/releases/") or file == "docs/product-reference.md":
            scan(file, "journey", r'^## (.+)$')
        if file.startswith("frontend/tests/e2e/") and file.endswith(".spec.ts"):
            record("E2E", Path(file).stem, file, 1)
    return rows


def write_csv(path, header, data):
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sdk", type=Path, help="Original exported SDK CSV. Only used when creating the matrix.")
    parser.add_argument("--observed", type=Path, help="Optional isolated server /api/v2/openapi.json.")
    args = parser.parse_args()
    sdk_file = "frontend/src/client/generated/sdk.gen.ts"
    matrix = DOC / "PARITY.csv"
    sdk = read(sdk_file).splitlines()
    with (matrix if matrix.exists() else args.sdk).open(encoding="utf-8-sig") as src:
        head, *calls = list(csv.reader(src))
    assert len(set((x[2], x[3]) for x in calls)) == len(calls) == 369
    for i, row in enumerate(calls, 1):
        loc = row[4].split("#L")
        assert loc[0].endswith(f"/{BASE}/{sdk_file}") and row[0] == f"SDK-{i:03}"
        n = int(loc[1]) - 1
        assert "export const " + row[1] + " " in sdk[n]
        op = "\n".join(sdk[n:]).split("export const ", 2)[1]
        assert "." + row[2].lower() + "<" in op and "url: '" + row[3] + "'" in op, row[1]
        if row[5] == "未验证" and not matrix.exists():
            row[5] = "未开始"
        assert row[5] in ("未开始", "实现中", "待验证", "已验证", "受阻")
        if row[5] == "已验证":
            assert all(row[6:11]), f"Missing evidence for {row[1]}"
    if not matrix.exists():
        write_csv(matrix, head, calls)
    if args.observed:
        spec = json.loads(args.observed.read_text())["paths"]
        known = {(r[2], r[3]) for r in calls}
        live = {(method.upper(), path) for path, obj in spec.items() for method in obj}
        print("Observed", len(live), "missing", sorted(known - live), "extra", sorted(live - known))
    data = static_inventory()
    write_csv(DOC / "BASELINE.csv", ("类别", "旧版入口或检查线索", "基线源码定位"), data)
    print("SDK", len(calls), collections.Counter(x[0] for x in data))


if __name__ == "__main__":
    main()
