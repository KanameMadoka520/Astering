"""Generate the private-data-free board loading comparison from complete pairs."""
import math
import re
import sys
from pathlib import Path
from statistics import median

from response import board_timing, identity, validate
from touch_report import pair_chart, safe_asset


def number(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError('Invalid duration')
    return value


def check_phases(trial):
    for phase in ('cold', 'warm', 'firstDetail', 'nextDetail'):
        entry = trial['phases'][phase]
        records = entry['rows']
        for row in records:
            if len(row) != 5 or not number(row[1]) <= number(row[2]) <= number(row[3]):
                raise ValueError('Malformed resource timing')
            number(row[4])
        kinds = [row[0] for row in records]
        if phase in ('cold', 'warm'):
            if (kinds.count('projects') != 4 or 'task' in kinds or
                    any(kinds.count(k) != 1 for k in ('index-js', 'user-token-refresh', 'user', 'board'))):
                raise ValueError('Incomplete startup or premature task read')
            account = next(row for row in records if row[0] == 'user')
            first = min((row for row in records if row[0] == 'projects'), key=lambda r: r[1])
            board = next(row for row in records if row[0] == 'board')
            if first[1] < account[3] or board[1] < first[3]:
                raise ValueError('Unconfirmed startup read')
        else:
            start, end = number(entry['up']), number(entry['full'])
            task, = [row for row in records if row[0] == 'task']
            sample = trial['open'][0] if phase == 'firstDetail' else trial['warm']['open']
            if (not start <= task[1] <= task[3] <= end or abs(end - start - sample['full']) > 1.1):
                raise ValueError('Task timing outside gesture')
    for visit in ('initial', 'fields'):
        for kind in ('js', 'css', 'images', 'fonts', 'api'):
            number(trial[visit][kind])


def read(root, name, revision):
    stem = f'{name}{revision}'
    if safe_asset(root, stem + '.exit').read_text().strip() != '0':
        raise ValueError(f'Unsuccessful trial: {stem}')
    trials = validate(safe_asset(root, stem + '.log'))
    if len(trials) != 2:
        raise ValueError('Both widths required')
    for trial, width in zip(trials, [390, 1366]):
        mobile = width == 390
        expected = (width, 4 if mobile else 1, mobile, True, 2, name.startswith('wire'), 0, 0, 0)
        if identity(trial)[1:] != expected or 'open' not in trial['warm']:
            raise ValueError(f'Unexpected network control: {stem}')
        check_phases(trial)
    return trials


def path_row(label, intervals, total, key):
    if not intervals or not total:
        raise ValueError('Missing phase')
    bars = ''
    for start, end in intervals:
        if not 0 <= number(start) <= number(end) <= total:
            raise ValueError('Invalid resource timings')
        bars += f'<span class="{key}" style="left:{start/total*100:.2f}%;width:{(end-start)/total*100:.2f}%"></span>'
    begin = min(a for a, _ in intervals)
    end = max(b for _, b in intervals)
    return (f'<div class="strip"><span>{label}</span><div class="track" aria-hidden="true">{bars}</div>'
            f'<output>{begin:.0f}–{end:.0f}</output></div>')


def waterfall(trial, visit, key, index):
    total = number(trial['load'] if visit == 'cold' else trial['warm']['ms'])
    rows = trial['phases'][visit]['rows']

    def samples(kind):
        return [(record[1], record[3]) for record in rows if record[0] == kind]

    pages = samples('projects')
    board = samples('board')
    latest = max(t[1] for t in pages + board)
    title = f'{key} · 第 {index} 轮'
    doc = [f'<div class="line"><h4>{title}</h4>']
    for label, marks in [
        ('入口脚本', samples('index-js')),
        ('登录续期', samples('user-token-refresh')),
        ('核对账户', samples('user')),
        ('项目首页', pages[:1]),
        ('后续分页', pages[1:]),
        ('栏目数据', board),
        ('数据齐备至首卡', [(latest, total)]),
    ]:
        doc.append(path_row(label, marks, total, key))
    doc.append('</div>')
    return ''.join(doc)


def compare(pair, title, metric):
    series = [[number(metric(r)) for r in results] for results in pair]
    chart = pair_chart(title, [median(line) for line in series])
    chart += '<div class="samples">'
    for name, line in zip('AB', series):
        values = ' / '.join(f'{v:,.1f}' for v in line)
        chart += f'<div>{name}　{values} ms</div>'
    return chart + '</div>'


def comparison(pair, visit):
    cold = visit == 'cold'
    queue = 'firstDetail' if cold else 'nextDetail'

    def first(trial):
        return trial['open'][0] if cold else trial['warm']['open']

    def card(trial):
        return trial['load'] if cold else trial['warm']['ms']

    def request(trial):
        phase = trial['phases'][queue]
        row, = [r for r in phase['rows'] if r[0] == 'task']
        return row[1] - phase['up']

    title = '首次进入' if cold else '重新进入'
    doc = [f'<section><h3>{title}</h3>',
           compare(pair, '出现第一张任务卡片', card),
           compare(pair, '首次点开至标题显示', lambda t: first(t)['text']),
           compare(pair, '首次点开至正文和讨论区挂载', lambda t: first(t)['full']),
           compare(pair, '松开手指或鼠标至发出任务请求', request),
           compare(pair, '目录与栏目请求重叠时长', lambda t: board_timing(t, visit)[1]),
           compare(pair, '请求详情脚本前的等待', lambda t: next(
               row[1] for row in t['phases'][queue]['rows'] if row[0] == 'DetailFields-js'
           ) - t['phases'][queue]['up']),
           '<details><summary>展开四次首卡加载过程</summary>',
           '<p>从导航开始计时，右侧是起止毫秒数。每组刻度到该次首卡显示为止，'
           '最后一行也可能包含脚本加载或等待浏览器绘制。</p>']
    for index in (0, 1):
        for key, trials in zip('AB', pair):
            doc.append(waterfall(trials[index], visit, key, index+1))
    doc.append('</details></section>')
    return ''.join(doc)


def more(pair, transferred):
    lines = ['<div class="comparison"><section><h3>同页第二次点开</h3>',
             '<p>关闭第一张卡片再点另一张可见卡片，未重载页面。</p>',
             compare(pair, '标题显示', lambda t: t['open'][1]['text']),
             compare(pair, '正文和讨论区挂载', lambda t: t['open'][1]['full']),
             '</section><section><h3>首次进入的网络传输</h3>']
    if transferred:
        lines.append('<p>按请求开始时刻分组。表内为两轮编码正文的中位数，单位为字节。</p>'
                     '<table><thead><tr><th>资源</th><th>A</th><th>B</th></tr></thead><tbody>')
        for visit, key, title in [('initial', 'js', '首卡前 JS'), ('initial', 'css', 'CSS'),
                                  ('initial', 'images', '图片'), ('initial', 'fonts', '字体'),
                                  ('initial', 'api', '接口'), ('fields', 'js', '首卡后 JS'),
                                  ('fields', 'css', '后续 CSS'), ('fields', 'api', '后续接口')]:
            values = [median(number(t[visit][key]) for t in group) for group in pair]
            lines.append(f'<tr><th>{title}</th><td>{values[0]:,}</td><td>{values[1]:,}</td></tr>')
        lines.append('</tbody></table>')
    else:
        lines.append('<p>Service Worker 返回资源时，浏览器可能把传输量记为零。'
                     '此处不估计传输量，请查看阻止 Service Worker 的对照组。</p>')
    return ''.join(lines) + '</section></div>'


def report(root, revisions):
    if len(revisions) != 2 or revisions[0] == revisions[1] or not all(type(v) is int and v > 0 for v in revisions):
        raise ValueError('Two distinct builds required')
    cases = {kind: [[read(root, kind + batch, version) for batch in 'AB']
                    for version in revisions] for kind in ('cache', 'wire')}
    pressure = []
    for kind in cases:
        for batch in 'AB':
            for revision in revisions:
                sample = safe_asset(root, f'{kind}{batch}{revision}.pressure').read_text()
                values = re.findall(r'^some avg10=(\d+\.\d+)', sample, re.MULTILINE)
                if not values:
                    raise ValueError('Missing CPU pressure')
                pressure.extend(number(float(v)) for v in values)
    versions = {r['version'] for values in cases.values() for series in values for both in series for r in both}
    if len(versions) != 1 or not re.fullmatch(r'\d+(?:\.\d+){3}', version := versions.pop()):
        raise ValueError('Inconsistent browser versions')
    template = Path(__file__).with_name('touch_report.html').read_text().split('<body>')[0]
    template = re.sub(r'<title>.*?</title>', '<title>Astering · 弱网下的一万张卡片</title>', template)
    template = template.replace('</style>', """
h1{text-wrap:balance}
.strip{display:grid;grid-template-columns:6.5rem minmax(0,1fr) 5rem;gap:.45rem;align-items:center;font-size:.81rem}
.strip output{text-align:right;font-size:.76rem}
.strip .track{height:.68rem}
.strip .track span{position:absolute;height:100%;top:0;min-width:1px;opacity:.72}
.line{border-top:1px solid var(--line);margin-top:.7rem;padding-block:.5rem}
.line h4{margin-bottom:.4rem}
.samples{margin-top:.35rem;color:var(--muted)}
table{border-collapse:collapse;width:100%;font-size:.875rem;margin-top:.7rem;font-variant-numeric:tabular-nums}
td,th{padding:.2rem;border-bottom:1px solid var(--line);text-align:right}th:first-child{text-align:left}
@media(max-width:375px){.strip{grid-template-columns:5.7rem minmax(0,1fr) 4.7rem;font-size:.77rem;gap:4px}}
</style>""")
    hero = ''
    mobile = [[run[0] for run in series] for series in cases['cache']]
    for key, title in [('cold', '首次进入'), ('warm', '重新进入')]:
        before, after = [median(number(t['load'] if key == 'cold' else t['warm']['ms']) for t in group)
                         for group in mobile]
        delta = abs(before - after)
        change = '缩短' if after < before else '增加'
        hero += (f'<article><b>{title}</b><strong>{after / 1000:.2f} 秒</strong>'
                 f'<p>此前 {before / 1000:.2f} 秒，{change} {delta:.1f} 毫秒</p></article>')
    builds = [f'<b>{key} · account{revision}</b>' for key, revision in zip('AB', revisions)]
    if revisions == [130, 133]:
        introduction = f"""{builds[0]} 在项目目录全部返回后加载看板。{builds[1]} 提前发起已认证的目录读取。
首批项目确认所属看板后，浏览器同时请求栏目及其余目录。目录全部返回才显示卡片。
点选任务也会更早请求详情组件。"""
    elif revisions == [133, 135]:
        introduction = f"""{builds[0]} 和 {builds[1]} 均在目录首页确认目标看板后并行读取栏目。
B 将详情对话框的布局移到当前更新结束时，给任务请求留出提前发出的机会。
B 中还有同期开发的收藏夹改动。页面首卡和任务标题、正文分别计时。"""
    else:
        introduction = f"对照构建为 {builds[0]} 和 {builds[1]}。结果反映这两个完整版本的表现。"
    doc = [template, f"""<body><header id="top">
<div class="id">ASTERING / 03　·　ATLAS</div>
<h1>弱网下，第一张卡片要等多久？</h1>
<p>30 个栏目 · 一万张合成任务<br>上下行 768 kbit/s · 网络延迟 180 毫秒</p>
<p>手机模拟，允许 Service Worker。两轮首卡显示时间的中位数如下。</p>
<div class="stats">{hero}</div>
<nav aria-label="实验组"><a href="#cache0">手机</a><a href="#cache1">桌面</a>
<a href="#wire0">手机对照</a><a href="#wire1">桌面对照</a><a href="#method">读图说明</a></nav>
<p>{introduction}</p>
<p>图中显示两次测量的中位数，条形图下方列出两次原值。前四项用时越短越好。
第五项显示两类请求实际重叠的时长。第六项是松开到请求详情脚本的用时，越短越好。</p>
</header><main>"""]
    for k, (kind, settings) in enumerate(cases.items()):
        for i, size in enumerate(['手机模拟 · 390 × 844 · CPU 降速 4 倍', '桌面 · 1366 × 720']):
            pair = [[rounds[i] for rounds in series] for series in settings]
            note = ('允许 Service Worker 缓存哈希静态文件。业务数据每次进入都重新读取。' if kind == 'cache' else
                    '阻止 Service Worker，保留普通浏览器缓存。这组反映弱网对静态模块传输的影响。')
            doc.append(f'<section id="{kind}{i}"><h2><b>0{k*2+i+1}</b>{size}</h2><p>{note}</p>'
                       f'<div class="comparison">{comparison(pair, "cold")}{comparison(pair, "warm")}</div>'
                       f'{more(pair, kind == "wire")}</section>')
    doc.append(f"""</main><footer id="method"><h2>读图说明</h2>
<p>Chromium {version} · 本机隔离 Rust 服务和合成账户。各组按 A、B、B、A 顺序测试。
测试期间主机 CPU 等待压力的 10 秒均值在 {min(pressure):.2f}% 到 {max(pressure):.2f}% 之间。
每个构建在每种条件下只有两个样本，不能据此推算长期分位数或真机速度。</p>
<p>首次进入从新浏览器环境发起带有效登录凭据的页面导航。首卡时间取首个卡片按钮挂载后的一次帧回调与紧接其后的计时器。核对 30 个栏目后等待 360 毫秒，
再检查按钮中心能命中并用浏览器受信任的触摸或鼠标事件打开任务。重新进入指在同一浏览器内关闭详情并重新加载页面，
继续使用浏览器缓存和相同账户，再次打开首张卡片。</p>
<p>标题以浏览器报告的文字呈现时间为准。正文和讨论区用时记录容器挂载后的一次帧回调，
评论、图片及关联数据可能还在传输。在记录的首卡阶段只读取一次看板，首开阶段只读取一次任务详情。</p>
<p>网络限速由浏览器 DevTools 协议模拟。Service Worker 内部请求可能不会受到相同的限速，
因此保留阻止该机制的独立对照，避免把静态资源的加速效果算到服务器上。</p>
<a href="#top">回到顶部 ↑</a></footer></body></html>""")
    return ''.join(doc)


if __name__ == '__main__':
    source, before, after, out = sys.argv[1:]
    html = report(Path(source).resolve(strict=True), [int(before), int(after)])
    with Path(out).open('x', encoding='utf-8') as destination:
        destination.write(html)
