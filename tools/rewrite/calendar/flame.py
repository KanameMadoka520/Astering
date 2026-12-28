"""Render the sanitized calendar CPU sample as an offline, script-free flame graph."""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from appearance.performance import flame


def frame_key(frame):
    name = frame["functionName"]
    if name in ("(root)", "(idle)"):
        return None
    if name == "(garbage collector)":
        return "GC"
    script = re.fullmatch(r"/assets/([A-Za-z]{1,12})-[\w-]+\.js", frame["url"])
    if script:
        line, column = frame["lineNumber"] + 1, frame["columnNumber"] + 1
        return f"{script[1]}@{line}:{column}"
    if name in ("(browser)", "(program)"):
        return "native"
    return "runtime"


def summarize(profile):
    nodes = {node["id"]: node for node in profile["nodes"]}
    parents = {child: node["id"] for node in nodes.values() for child in node.get("children", [])}
    keys = {i: frame_key(node["callFrame"]) for i, node in nodes.items()}
    stacks = Counter()
    idle = 0
    for leaf, count in Counter(profile["samples"]).items():
        if nodes[leaf]["callFrame"]["functionName"] == "(idle)":
            idle += count
            continue
        path, seen = [], set()
        current = leaf
        while current is not None:
            if current in seen:
                raise ValueError("Invalid call tree")
            seen.add(current)
            if keys[current]:
                path.append(keys[current])
            current = parents.get(current)
        stacks[" ".join(reversed(path)) or "runtime"] += count
    assert sum(stacks.values()) + idle == len(profile["samples"])
    return {"idle": idle, "stacks": list(stacks.items())}


def top_scripts(cpu):
    counts = Counter()
    for path, number in cpu["stacks"]:
        leaf = path.split()[-1]
        if re.fullmatch(r"[a-zA-Z]{1,12}@\d+:\d+", leaf):
            counts[leaf] += number
    entries = "".join(f"<li><code>{key}</code> · {n:,} 次</li>" for key, n in counts.most_common(4))
    return f"<section><b>脚本栈顶采样</b><ul>{entries}</ul></section>" if entries else ""


def render(bundle):
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", bundle):
        raise SystemExit("Expected a synthetic calendar bundle name")
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    folder = lab / bundle / "calendar" / "chromium"
    source = folder / "calendar.cpuprofile"
    if source.resolve(strict=True) != source or not source.is_file():
        raise SystemExit("Expected a local calendar CPU sample")
    cpu = summarize(json.loads(source.read_text(encoding="utf-8")))
    page = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>日历 · 主线程采样</title>
<style>
body{max-width:1640px;margin:2rem auto;padding:0 3vw;background:#f6f7f8;color:#182129;font:1rem/1.6 system-ui}
main{background:white;border-top:4px solid #182129;padding:1rem 2rem}h1{font-size:1.55rem}
.chart{display:flex;flex-direction:column-reverse;max-height:62vh;overflow:auto;border-bottom:1px solid #182129}
svg{display:block;flex:none;width:100%;min-width:1100px}text{pointer-events:none}
section,ul{display:flex;align-items:center;gap:.45rem;flex-wrap:wrap}ul{padding:0;margin:0;list-style:none}
li{background:#e8f4fa;padding:.28rem .52rem}code{color:#075b96}h4{margin:.75rem 0}
@media(max-width:600px){main{padding:1rem}body{margin:.7rem auto}h1{font-size:1.2rem}}
@media print{.chart{max-height:none;overflow:visible}svg{min-width:0}}
rect:hover{stroke:#172932;stroke-width:1.5px}
</style><main><h1>日历主线程 · 选日、连续缩放与时段拉选</h1>
<p>从栈底向上滚动，宽度表示非空闲采样占比。横轴按栈分组，低于图宽千分之一的栈保留其占位。
悬停查看模块名、构建后的行列和样本数。浏览器内部调用归入 native，GC 表示垃圾回收。</p>
""" + top_scripts(cpu) + flame(cpu) + "</main></html>"
    with (folder / "flame.html").open("x", encoding="utf-8") as file:
        file.write(page)
    print("active", sum(n for _, n in cpu["stacks"]), "idle", cpu["idle"])


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    render(parser.parse_args().bundle)
