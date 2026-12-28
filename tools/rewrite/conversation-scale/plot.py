"""Render two local Chromium timing samples as one offline SVG on stdout."""
import json
import math
import os
from pathlib import Path
import re
import sys


def read(name):
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    if not re.fullmatch("conversation-load-chromium-[a-z0-9_]+", name):
        raise ValueError("Expected a conversation-load run directory name")
    path = lab / name / "metrics.json"
    if path.resolve(strict=True) != path:
        raise ValueError("Expected local metrics")
    data = json.loads(path.read_text())
    assert len(data["transitions"]) == 100
    assert [len(row) for row in data["motion"]] == [239] * 3
    return data


def label(x, y, value, size=14):
    print(f'<text x="{x}" y="{y}" font-size="{size}">{value}</text>')


def rect(x, y, w, h, color):
    print(f'<rect x="{x:.2f}" y="{y:.2f}" width="{w:.2f}" height="{h:.2f}" fill="{color}"/>')


def plot(before, after):
    traces = [read(before), read(after)]
    colors = ["#5d6772", "#2d66ac", "#c87003", "#008471"]
    parts = ["事件到请求", "请求到首字节", "响应传输", "响应完成到可见"]
    ceiling = math.ceil(max(max(d["opened"]) for d in traces) / 100) * 100
    frame_max = math.ceil(max(max(max(m) for m in d["motion"]) for d in traces) / 10) * 10
    print('<svg xmlns="http://www.w3.org/2000/svg" width="1160" height="800" '
          'font-family="sans-serif" fill="#192635" role="img">')
    print('<title>千轮会话浏览器实测。100 次切换用时和三段滚动帧间隔。</title>')
    rect(0, 0, 1160, 800, "#f7f9fa")
    label(45, 50, "千轮会话  /  100 次切换与三段连续滚动", 24)
    for i, text in enumerate(parts):
        rect(45 + i * 200, 74, 13, 13, colors[i])
        label(65 + i * 200, 86, text)
    for d, x, name in zip(traces, [60, 630], ["改动前", "改动后"]):
        label(x, 135, name, 20)
        p50, p95 = (float(sorted(d["opened"])[k]) for k in (49, 94))
        label(x + 115, 135, f"切换 P50   {p50:.1f} ms     P95   {p95:.1f} ms")
        for i in [0, .5, 1]:
            y = 410 - 220 * i
            rect(x, y, 465, 1, "#bbc8d6")
            label(x - 40, y + 4, int(i * ceiling))
        for i, segments in enumerate(d["transitions"]):
            y = 410
            for value, color in zip(segments, colors, strict=True):
                h = 220 * float(value) / ceiling
                y -= h
                rect(x + 4.65 * i, y, 3.8, h, color)
        for i in [1, 25, 50, 75, 100]:
            label(x + 4.65 * (i - 1) - 6, 432, i)
        label(x, 478, "帧间隔  /  3 × 239 个样本，单位 ms", 16)
        for i in [0, .5, 1]:
            y = 639 - 126 * i
            rect(x, y, 465, 1, "#bbc8d6")
            label(x - 40, y + 4, int(i * frame_max))
        for i, row in enumerate(d["motion"]):
            path = " ".join(f"{x+i*156+j*.64:.2f},{639-126*float(s)/frame_max:.2f}"
                            for j, s in enumerate(row))
            print(f'<polyline points="{path}" fill="none" stroke="#2d66ac" stroke-width="1.5"/>')
        counts = d["inserted"]
        label(x, 684, f'挂载轮次合计  {int(counts["all"])}      其中前五轮  {int(counts["first"])}')
        heaps = [f'{float(s["heap"]):.1f}' for s in d["snapshots"][-5:]]
        label(x, 712, "回收后 JS 堆 MiB    " + "   /   ".join(heaps))
    label(45, 766, "每 20 次切换回收两次。横轴按采样先后排列。Chromium 1440 × 890，前端生产构建，本机 Rust dev。")
    print("</svg>")


if __name__ == "__main__":
    plot(*sys.argv[1:])
