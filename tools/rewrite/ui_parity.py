"""Validate the hand-reviewed UI inventory. Never infer a pass from files or routes."""
from collections import Counter
import csv
from pathlib import Path
import subprocess as sp

ROOT = Path(__file__).resolve().parents[2]
DOC = ROOT / "docs/rewrite"
BASE = "e85623b711d479b37246e5506ee29a90e5fa9dee"
HEAD = ["编号", "旧版入口或套件", "基线定位", "旧版实现", "关联用例或入口", "新入口",
        "新版实现", "验证脚本", "证据索引", "核对状态", "已核对范围与尚存差异"]
STATES = {"解析", "流程", "局部", "差异", "缺口", "依赖"}


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def read(name):
    with (DOC / name).open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.reader(stream, strict=True))


def main():
    old = set(sp.check_output(["git", "ls-tree", "-r", "--name-only", BASE, "frontend/src",
                              "frontend/tests/e2e"], text=True, cwd=ROOT).splitlines())
    baseline = read("BASELINE.csv")[1:]
    expected = {}
    for kind, prefix in [("web", "W"), ("E2E", "E")]:
        entries = [r for r in baseline if r[0] == kind]
        for index, (_, name, location) in enumerate(entries, 1):
            expected[f"{prefix}{index:03d}"] = (name, location)
    legacy_tests = {p for p in old if p.startswith("frontend/tests/e2e/") and p.endswith(".spec.ts")}
    require({v[1].split(":")[0] for k, v in expected.items() if k.startswith("E")} == legacy_tests,
            "The .81 e2e file set differs from BASELINE.csv")
    literals = read("ROUTES.csv")[1:]
    routes = {int(line): (path, sample + " → " + dest) for line, path, sample, dest in literals}
    require(len(routes) == len(literals), "Duplicate router source line")
    # The scanner includes non-empty path expressions. ROUTES.csv also tracks
    # the empty child of /admin, represented in W081 alongside its parent.
    empty = [int(line) for line, path, sample, _ in literals if not path and sample == "/admin"]
    require(len(empty) == 1, "Review /admin default child")
    data = read("UI-PARITY.csv")
    require(data[0] == HEAD, "Unexpected columns")
    matrix = {}
    used = set()
    for row in data[1:]:
        require(len(row) == len(HEAD) and all(f and f.strip() == f for f in row), row[:2])
        key, name, location, original, links, entry, product, checks, evidence, status, scope = row
        require(key not in matrix and expected.get(key) == (name, location), f"Baseline mismatch {key}")
        require(status in STATES, f"Review status {key}")
        require(location.split(":")[0] in old, f"Source {location} not in .81")
        if key.startswith("W"):
            line = int(location.split(":")[1])
            require(routes.get(line) == (name.replace(chr(92) * 2, chr(92)), entry), f"Route changed {key}")
            used.add(line)
        for group, prefixes in [(original, ("frontend/src/",)), (product, ("web/src/", "web/worker/")),
                                (checks, ("web/src/", "web/tests/", "tools/rewrite/")),
                                (evidence, ("docs/rewrite/",))]:
            parts = group.split("|")
            require(len(set(parts)) == len(parts), f"Duplicate reference in {key}")
            for path in parts:
                require(path.startswith(prefixes) and ".." not in Path(path).parts, (key, path))
                present = path in old if path.startswith("frontend/") else (ROOT / path).is_file()
                require(present, f"{key} missing {path}")
        matrix[key] = row
    require(set(matrix) == set(expected), sorted(set(expected) - set(matrix)))
    require(used == set(routes) - set(empty), "Unmapped routes")
    for key, row in matrix.items():
        links = [] if row[4] == "—" else row[4].split("|")
        require(len(links) == len(set(links)), f"Repeated association {key}")
        for other in links:
            require(other in matrix and key[0] != other[0] and key in matrix[other][4].split("|"),
                    f"Asymmetric association {key} {other}")
        if key.startswith("E"):
            entries = "|".join(dict.fromkeys(matrix[other][5] for other in links))
            require(links and row[5] == entries, f"Review entry points {key}")
    for prefix in ("W", "E"):
        counts = Counter(row[9] for key, row in matrix.items() if key.startswith(prefix))
        print(prefix, sum(counts.values()), dict(sorted(counts.items())))
    print("Validated inventory references only. No UI acceptance status was assigned.")


if __name__ == "__main__":
    main()
