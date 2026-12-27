"""Generate the signed-off visual review from approved synthetic PNGs and paired timings.

No scripts, links to external resources, path interpolation or raw browser logs are
included. To reuse after another run, review the new synthetic images separately
and supply their verified digests in IMAGES before generating the public output.
"""
import base64
import hashlib
import math
import re
import sys
from pathlib import Path
from statistics import median

from response import p95, validate

IMAGES = {
    ('pilotc81', 'board'): '1df9afc8f20c6a3cf19bf506d1f6214ebe9e753f658151062c95d62cd0ba03c8',
    ('pilotc81', 'task'): '4c9b22c7c9e071b2a0524cda0615e00146b5fb04ec568393242016ed9b917ce9',
    ('pilotc81', 'workspace'): '2219fcc882acacbeebae000f1e109034d2b457ce27cdc55d75c042987b889f5b',
    ('pilot83', 'board'): '596462f21922172ed186ac3bfc968f7fe767f2608ceb874a2d2cbfcfe0eca571',
    ('pilot83', 'task'): 'f826ce7d0b665299ce963e5b153694ffff03ad0dd0adbfce22a5071b1e113d91',
    ('pilot83', 'workspace'): 'c8dbc4763314902cc3dbc3d27ce7d641ab0ae1d8060f815c119b3dcd73e35c93',
    ('pilot83', 'offline'): '0bc4f29e92494060ebfa3c96d970aca7e54b23f2d02990f070dfac75e212d521',
}


def safe_asset(root, name):
    file = (root / name).resolve(strict=True)
    if not file.is_relative_to(root) or not file.is_file():
        raise ValueError('Unexpected evidence path')
    return file


def image(root, stage, scene, alt):
    size = '390-100' if scene == 'offline' else '320-150'
    raw = safe_asset(root, f'inspect-{stage}/chromium-{size}-{scene}.png').read_bytes()
    if hashlib.sha256(raw).hexdigest() != IMAGES[stage, scene]:
        raise ValueError('Screenshot requires a new manual review')
    data = base64.b64encode(raw).decode('ascii')
    return f'<img alt="{alt}" loading="lazy" src="data:image/png;base64,{data}">'


def pair_chart(label, values, goal=0, suffix='ms'):
    # Proportional bars share a scale only within a pair. Always print the raw
    # numbers and the units. Keep the labels outside the fill for contrast.
    if not all(math.isfinite(v) and v >= 0 for v in values):
        raise ValueError('Invalid sample')
    scale = max(*values, goal, 1)
    limit = f'<i style="left:{goal / scale * 100:.3f}%"></i>' if goal else ''
    result = f'<div class="chart"><h4>{label}</h4>'
    for index, value in enumerate(values):
        key = ['A', 'B'][index]
        result += f'<div class="row"><b>{key}</b><div class="track">{limit}'
        result += f'<div class="{key}" style="width:{value / scale * 100:.3f}%"></div></div>'
        result += f'<output>{value:,.1f} {suffix}</output></div>'
    return result + '</div>'


def before_after(root, stage, version, slow):
    name = f'perf25{stage}_{version}'
    if safe_asset(root, name + '.exit').read_text().strip() != '0':
        raise ValueError('Do not silently remove failed runs')
    records = validate(safe_asset(root, name + '.log'))
    if len(records) != 2 or [r['width'] for r in records] != [1366, 390]:
        raise ValueError('Missing expected viewport')
    for record in records:
        if record['slow'] != slow or record['rate'] != (4 if record['width'] == 390 else 1):
            raise ValueError('Mismatched hardware or network profile')
        if len(record['open']) != (2 if slow else 20):
            raise ValueError('Incomplete series')
    return records


def render(root, cold_rounds):
    pages, pressure = [], []
    versions = set()
    for rounds in ['ac', cold_rounds]:
        slow = rounds == cold_rounds
        series = [
            [before_after(root, r, v, slow) for r in rounds]
            for v in ['79', '83']
        ]
        for r in rounds:
            for v in ['79', '83']:
                log = safe_asset(root, f'perf25{r}_{v}.pressure').read_text()
                pressure.extend(float(n) for n in re.findall(r'avg10=(\d+\.\d+)', log))
        for index, viewport in enumerate(['桌面鼠标', '手机触摸模拟']):
            ab = [[measure[index] for measure in by_build] for by_build in series]
            versions.update(m['version'] for by_build in ab for m in by_build)
            area = '1366 × 720 · 1× CPU' if not index else '390 × 844 · 4× CPU 降速'
            chapter = ('net' if slow else 'input') + str(index)
            pages.append(f'<section id="{chapter}"><p class="id">{area}</p><h3>{viewport}</h3>')
            if slow:
                pages.append('<p>768 Kbit/s，180 ms 延迟。取成对测试中位数。</p>')
                metrics = [
                    ('首次出现任务卡片', lambda r: r['load']),
                    ('同一看板重载', lambda r: r['warm']['ms']),
                    ('首次打开，标题绘制', lambda r: r['open'][0]['text']),
                    ('首次打开，正文和讨论区挂载后', lambda r: r['open'][0]['full']),
                ]
            else:
                pages.append('<p>两批各 20 次连续打开，包含两次冷启动。红线为标题绘制 100 ms 的目标。</p>')
                metrics = [('标题绘制中位数', ('open', 'text', median)),
                           ('标题绘制 P95', ('open', 'text', p95)),
                           ('正文和讨论区挂载后 P95', ('open', 'full', p95)),
                           ('关闭并回到看板 P95', ('close', 'full', p95))]
            for label, fn in metrics:
                if slow:
                    data = [median(fn(r) for r in group) for group in ab]
                else:
                    action, name, func = fn
                    data = [func([sample[name] for r in group for sample in r[action]]) for group in ab]
                pages.append(pair_chart(label, data, 100 if label == '标题绘制 P95' else 0))
            pages.append('<details><summary>分批读数</summary>')
            for letter, group in zip(['A', 'B'], ab):
                for i, record in enumerate(group):
                    if slow:
                        pages.append(f'<p>{letter}{i+1}　首张卡片 {record["load"]:.0f} ms，'
                                     f'重载 {record["warm"]["ms"]:.0f} ms。'
                                     f'首次打开后等待正文 {record["open"][0]["full"]:.1f} ms。</p>')
                    else:
                        samples = [v['text'] for v in record['open']]
                        scores = ' · '.join(f'{v:.1f}' for v in samples)
                        pages.append(f'<p>{letter}{i + 1}　标题绘制 P95 为 {p95(samples):.1f} ms。</p>'
                                     f'<p class="samples">{scores}</p>')
            pages.append('</details></section>')
    if len(versions) != 1 or not re.fullmatch(r'\d+(?:\.\d+){3}', next(iter(versions))):
        raise ValueError('Browser versions differ')
    images = []
    for key, title, caption in [
        ('workspace', '工作台', '把日期放在独立的一行，月份数字保持完整。'),
        ('board', '看板栏目', '收紧编号和数量旁的空白，保留新增与更多操作的触摸范围。'),
        ('task', '任务抬头', '让状态和编号一起换行，避免状态逐字竖排。'),
    ]:
        images.append(f'<section class="pair"><h3>{title}</h3><p>{caption}</p><div class="samples-pair">')
        for stage, label in [('pilotc81', '调整前'), ('pilot83', '调整后')]:
            images.append(f'<figure><figcaption>{label}</figcaption>'
                          f'{image(root, stage, key, title + label + "的合成截图")}</figure>')
        images.append('</div></section>')
    content = Path(__file__).with_name('touch_report.html').read_text()
    for name, value in {
        'PANELS': ''.join(pages),
        'SHOTS': ''.join(images),
        'FAILURE': image(root, 'pilot83', 'offline', '资源中断时保留标题和状态，刷新需先处理草稿'),
        'BROWSER': next(iter(versions)),
        'LAB': f'{min(pressure):.2f}% 至 {max(pressure):.2f}%',
        'COLD': str(len(cold_rounds)),
    }.items():
        content = content.replace('@@' + name + '@@', value)
    return content


if __name__ == '__main__':
    source = Path(sys.argv[1]).resolve(strict=True)
    output = Path(sys.argv[2])
    if output.name != 'board-touch.html' or output.is_symlink():
        raise ValueError('Expected the review filename')
    output.write_text(render(source, 'bd'))
