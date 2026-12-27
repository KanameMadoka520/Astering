"""Offline ATLAS mobile comparison. Emit numbers only, never raw tracing records."""

import json
import math
import re
import sys
from pathlib import Path
from statistics import median

from response import identity, p95, validate
from touch_report import pair_chart, safe_asset


def read(root, name, revision):
    stem = f'{name}{revision}'
    if safe_asset(root, stem + '.exit').read_text().strip() != '0':
        raise ValueError(f'Unsuccessful trial: {stem}')
    path = safe_asset(root, stem + '.log')
    if name in ('frameA', 'frameB'):
        trial = json.loads(path.read_text())
        if trial['gpuMode'] != 'software':
            raise ValueError('Software rendering expected')
    else:
        trial, = validate(path)
        # Require traces with the same gesture count and network controls.
        slow = name in ('slowA', 'workerA')
        expected = (390, 4, True, slow, 2, name == 'slowA', 0, 0, 0) if slow else (390, 4, True, slow, 20, False, 6, 21, 6)
        if identity(trial)[1:] != expected:
            raise ValueError(f'Wrong profile: {stem}')
    if trial['width'] != 390 or trial['rate'] != 4:
        raise ValueError('Inconsistent device settings')
    return trial


def graph(label, values, goal=0, suffix='ms'):
    data = list(values)
    if len(data) != 2 or not all(type(v) in (float, int) for v in data):
        raise ValueError('Expected paired numeric values')
    return pair_chart(label, data, goal=goal, suffix=suffix)


def samples(pair, action, field, mode='all'):
    for series in pair:
        points = [[event[field] for event in trial[action]] for trial in series]
        if mode == 'first':
            yield [x[0] for x in points]
        else:
            offset = int(mode == 'repeat')
            yield [sample for block in points for sample in block[offset:]]


def panel(pair, action, field, name, summary, mode='all', goal=0):
    values = list(samples(pair, action, field, mode))
    count = len(values[0])
    charts = graph('中位数', map(median, values))
    if count >= 20:
        charts += graph('P95', map(p95, values), goal)
    elif mode == 'first':
        for i in range(count):
            charts += graph(f'第 {i+1} 次', (v[i] for v in values))
    return f'<section><h3>{name}</h3><p>每版 {count} 次。{summary}</p>{charts}</section>'


def comparison(title, code, name, note, charts):
    return (f'<h2 id="{name}"><b>{code}</b>{title}</h2><p>{note}</p>'
            f'<div class="comparison">{charts}</div>')


def report(root, revisions):
    cases = [[read(root, name, revision) for name in ('cycleA', 'cycleB', 'frameA', 'frameB', 'slowA', 'workerA')]
             for revision in revisions]
    versions = {row['version'] for case in cases for row in case}
    if len(versions) != 1 or not re.fullmatch(r'\d+(?:\.\d+){3}', version := versions.pop()):
        raise ValueError('Inconsistent browser versions')
    pair = [case[:2] for case in cases]
    frames = [[run['frames'] for run in case[2:4]] for case in cases]
    slow = [case[4] for case in cases]
    worker = [case[5] for case in cases]
    # Keep one shared visual system with the full touch and zoom study.
    head = Path(__file__).with_name('touch_report.html').read_text().split('<body>')[0]
    head = re.sub(r'<title>.*?</title>', '<title>Astering · 手机上打开一万张卡片的看板</title>', head)
    cards = ''
    for action, field, title, metric in [('open', 'text', '标题呈现 · P95', p95),
                                         ('stations', 'settled', '栏目就位 · 中位', median)]:
        before, after = map(metric, samples(pair, action, field))
        cards += f'<div><span>{title}</span><strong>{after:.1f} <small>ms</small></strong>调整前 {before:.1f} ms</div>'
    head = head.replace('</style>', """
.lead{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem;margin-block:1rem}
.lead div{padding:clamp(.65rem,2vw,1.3rem);color:var(--muted);background:#fff;font-size:.81rem;border:1px solid var(--line);border-left:3px solid var(--ink)}
.lead span{font-weight:bold;color:var(--ink)}
.lead strong{display:block;color:var(--green);font:700 clamp(1.48rem,5vw,2.4rem)/1.45 ui-monospace,monospace}
.lead small{font-size:.62em}.lead,.id{font-variant-numeric:tabular-nums}h1{text-wrap:balance}
</style>""")
    doc = [head, f"""<body><header id="top">
<div class="id">ASTERING / 03　·　ATLAS</div>
<h1>轻点之后，等多久？</h1>
<p>30 个栏目 · 一万张合成任务<br>390 × 844 手机模拟 · CPU 降速 4 倍</p>
<div class="lead">{cards}</div>
<nav aria-label="对照内容"><a href="#open">任务详情</a><a href="#stations">栏目</a><a href="#page">翻页与返回</a><a href="#slow">弱网</a><a href="#trace">逐帧跟踪</a></nav>
<p><b>A</b> 是调整前的构建。<b>B</b> 减少屏幕外的卡片，点选栏目直接就位，保留手指横划。读取详情后才允许编辑。</p>
<p>横条越短表示耗时越少或传输量越小。每一对横条共用一把尺。P95 取数据从小到大排序后覆盖 95% 样本的读数。红线是点击反馈 P95 的 100 毫秒目标。</p>
</header><main>"""]
    doc.append(comparison('打开任务', '01', 'open',
                          '按 A、B、B、A 顺序各开新浏览器。看见第一张卡片 360 毫秒后才点开。每次打开都核对任务编号、标题和操作按钮。以下时间从受信任的指针松开事件算起。',
                          panel(pair, 'open', 'text', '首次看见标题', '浏览器的文字呈现时间。', 'first') +
                          panel(pair, 'open', 'full', '首次出现正文与讨论区', '内容区域已挂载，不包含全部图片和评论下载。', 'first') +
                          panel(pair, 'open', 'text', '再次打开时的标题', '每轮剔除首次，其余全部计入。', 'repeat', 100) +
                          panel(pair, 'open', 'full', '再次打开时的正文与讨论区', '与标题读数的采样方式不同。', 'repeat') +
                          panel(pair, 'open', 'text', '全部标题', '保留首次与慢样本。', goal=100) +
                          panel(pair, 'open', 'primary', '标题和主操作', '出现对应控件后的下一帧回调。', goal=100)))
    doc.append(comparison('点选栏目', '02', 'stations',
                          '在前三列间循环。栏目高亮与卡片真正停在手指下，是两件不同的事。后者额外要求连续两帧位置稳定，且卡片中心可以点击。后续另测了编号按下反馈。它在手指抬起前出现，未计入下方从松开算起的时延。',
                          panel(pair, 'stations', 'active', '栏目高亮', '首次检测到选中样式。', goal=100) +
                          panel(pair, 'stations', 'settled', '目标已就位', '已对齐并可点击。')))
    doc.append(comparison('翻页与返回', '03', 'page',
                          '第一张卡片中连续前进六次，再原路返回。第一次用定位任务按钮回到看板，其他轮次用关闭按钮。另行核对关闭后焦点所在卡片的中心能接收触摸。',
                          panel(pair, 'next', 'text', '下一项', '打开此前未查看的任务。') +
                          panel(pair, 'previous', 'text', '上一项', '重看已打开的任务。') +
                          panel(pair, 'close', 'full', '返回看板', '关闭弹层之后的帧回调。')))
    network = graph('首次出现卡片', (r['load'] for r in slow)) + graph(
        '刷新后出现卡片', (r['warm']['ms'] for r in slow))
    transfer = graph('首次加载 JavaScript', (r['initial']['js'] / 1024 for r in slow), suffix='KiB') + graph(
        '后续 JavaScript', (r['fields']['js'] / 1024 for r in slow), suffix='KiB')
    browser_cache = graph('首次出现卡片', (r['load'] for r in worker)) + graph(
        '刷新后出现卡片', (r['warm']['ms'] for r in worker))
    first_read = graph('允许 Service Worker', (r['open'][0]['full'] for r in worker)) + graph(
        '关闭 Service Worker', (r['open'][0]['full'] for r in slow))
    doc.append(comparison('弱网单次观测', '04', 'slow',
                          '双向限速 768 Kbit/s，延迟 180 毫秒。每版分别允许和关闭 Service Worker，观察首张卡片及首次详情。只在关闭组比较传输量。每组一次冷启动和一次刷新，无法据此推断长期速度。',
                          f'<section><h3>允许 Service Worker</h3>{browser_cache}</section>'
                          f'<section><h3>关闭 Service Worker</h3>{network}</section>'
                          f'<section><h3>首次出现正文与讨论区</h3>{first_read}</section>'
                          f'<section><h3>压缩传输量</h3>{transfer}</section>'))
    charts = ''
    for key, title in [('open', '打开详情'), ('station', '栏目选中'), ('close', '关闭详情')]:
        times = []
        for runs in frames:
            groups = [[e['time'] for e in run['steps'] if e['kind'] == key] for run in runs]
            if not all(len(group) == 24 and all(math.isfinite(x) and x >= 0 for x in group) for group in groups):
                raise ValueError('Missing trace step')
            times.append(groups[0] + groups[1])
        charts += (f'<section><h3>{title}</h3>' + graph('中位数', map(median, times)) +
                   graph('P95', map(p95, times)) + '</section>')
    charts += '<section><h3>跟踪结束时的中位数</h3>' + graph(
        '文档树中的卡片', (median(f['counts']['card'] for f in runs) for runs in frames), suffix='张') + graph(
        '页面元素', (median(f['counts']['dom'] for f in runs) for runs in frames), suffix='个') + '</section>'
    doc.append(comparison('逐帧跟踪', '05', 'trace',
                          '另行使用脚本点击并记录浏览器主线程。软件图形渲染，按 A、B、B、A 运行，每版 48 次，交替切换栏目、打开和关闭任务。打开计至弹窗导航出现后的下一帧。B 有一轮与同机单测部分重叠。此组数据与触屏测试分开。', charts))
    doc.append(f"""<p>同机 Chromium {version}，隔离服务按页返回卡片。部署环境、真实手机、网络抖动、系统负载和录屏都可能影响结果。两组集成构建也包含同期其他模块的修改。</p>
</main><footer><span class="id">ASTERING　/　INTERACTION STUDY</span> <a href="#top">回到顶部</a></footer></body></html>""")
    return '\n'.join(doc)


if __name__ == '__main__':
    _, source, before, after, output = sys.argv
    Path(output).write_text(report(Path(source).resolve(strict=True), (int(before), int(after))))
