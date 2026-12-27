"""Generate an offline, script-free before/after report from performance.mjs."""
from argparse import ArgumentParser
from collections import Counter
import html
import json
import math
from pathlib import Path
import re
from statistics import median, mean

INK = '#182129'
BLUE = '#046999'
YELLOW = '#ffc915'
RED = '#ae422c'
PALE = '#d7e5ea'
ACTIONS = {'station': '栏目切换', 'open': '展开任务', 'next': '下一项', 'close': '返回看板'}
COST = {'main': '主线程', 'style': '样式', 'layout': '布局', 'paint': '绘制', 'script': '脚本', 'gc': '回收'}
FILLS = ['#ffc522', '#80c6e7', '#ff9868', '#b8c0f1', '#bada77', '#8ecdbb']


def runs(file):
    records = {}
    for line in file.read_text(encoding='utf-8').splitlines():
        if line.startswith('{"width":'):
            data = json.loads(line)
            width = data['width']
            assert type(width) is int and width in (390, 1366)
            assert width not in records
            assert data['frames']['counts']['lane'] == 30
            assert data['frames']['counts']['station'] == 30
            assert type(data['rate']) is int and data['rate'] == (4 if width == 390 else 1)
            assert data['gpuMode'] in ('software', 'unverified')
            assert re.fullmatch(r'\d+(?:\.\d+){1,5}', data['version'])
            assert type(data['cpu']['idle']) is int
            assert all(type(count) is int and count > 0 for _, count in data['cpu']['stacks'])
            assert all(type(field) is int for field in data['frames']['counts'].values())
            records[width] = data
    assert set(records) == {390, 1366}
    return records


def percentile(values, p=0.95):
    return sorted(values)[math.ceil(len(values)*p)-1]


def label(x, y, value, colour=INK, anchor='start', size=12):
    return (f'<text x="{x:.2f}" y="{y:.2f}" fill="{colour}" '
            f'font-size="{size}" text-anchor="{anchor}">{html.escape(str(value))}</text>')


def rect(x, y, width, height, colour, title=''):
    tip = '<title>'+html.escape(title)+'</title>' if title else ''
    return (f'<rect x="{x:.2f}" y="{y:.2f}" width="{max(.1,width):.2f}" '
            f'height="{max(0,height):.2f}" fill="{colour}">{tip}</rect>')


def figure(title, contents, height):
    return (f'<div class="chart" tabindex="0" role="region" aria-label="{title}">'
            f'<svg role="img" aria-label="{title}" viewBox="0 0 1010 {height}">'
            f'<title>{title}</title>{"".join(contents)}</svg></div>')


def frames(first, last):
    ceiling = math.ceil(max(max(d['intervals']+d['cost']['main']) for d in (first,last))/20)*20
    output = ['<h3>逐帧耗时</h3><p>每条为一次动画帧回调之间的间隔。蓝色表示渲染主线程任务并集，淡灰为其余间隔。'
              '黄线为 16.7 ms，红色短标表示间隔超过 50 ms。横轴按帧编号排列，两个图使用相同的纵轴。</p>']
    for name,d in [('调整前', first),('调整后',last)]:
        values = d['intervals']
        h = 156/ceiling
        w = 933/len(values)
        c = []
        for n in range(5):
            y = 172-39*n
            c.extend((label(55,y+4,round(ceiling*n/4),anchor='end'),rect(64,y,933,.8,'#c7cdd5')))
        for index,(period,cpu) in enumerate(zip(values,d['cost']['main'],strict=True)):
            x = 64+w*index
            tip = f'帧 {index+1} · 间隔 {period:g} ms · 主线程 {cpu:g} ms'
            c.append(rect(x,172-h*period,w*.87,h*period,PALE,tip))
            c.append(rect(x,172-h*cpu,w*.87,h*cpu,BLUE,tip))
            if period>50:
                c.append(rect(x,177,w*.87,5,RED))
        c.append(rect(64,172-h*16.667,933,1.8,YELLOW))
        for i in range(5):
            c.append(label(64+i*933/4,202,round(len(values)*i/4),anchor='end' if i==4 else 'start'))
        output.append(f'<h4>{name}　{len(values)} 帧 · 主线程 P95 {percentile(d["cost"]["main"]):.1f} ms '
                      f'· 间隔 P95 {percentile(values):.1f} ms · 超过 50 ms 共 {sum(v>50 for v in values)} 帧</h4>')
        output.append(figure(name+'逐帧耗时，单位毫秒',c,211))
    return ''.join(output)


def transfer(data):
    cold,warm = data
    assert cold['phase']=='cold' and warm['phase']=='warm'
    tabs = []
    end = max(v[3] for sample in data for v in sample['items'])
    end = math.ceil(max(end,cold['card'],warm['card'])/1000)*1000
    scale = 810/end
    for sample,title in [(cold,'冷缓存'),(warm,'热缓存')]:
        assert all(type(sample[k]) is int for k in ('card', 'fcp'))
        items = sample['items']
        net = sum(item[4] for item in items)
        js = sum(item[4] for item in items if item[0].endswith('.js'))
        cached = sum(1 for item in items if not item[4])
        c = []
        for counter in range(6):
            time=end/5*counter
            x=131+time*scale
            c.extend((label(x,14,f'{time/1000:.1f} s',anchor='middle'),
                      rect(x,22,1,len(items)*18,'#d7dcde')))
        for i,(name,start,begin,finish,bytes_sent,_) in enumerate(items):
            assert re.fullmatch(r'[A-Za-z.0-9]{1,28}',name)
            y = 24+18*i
            if i%2==1:
                c.append(rect(0,y-1,1009,18,'#f1f3f5'))
            c.append(label(4,y+12,f'{i+1:02d} {name}',size=11))
            c.append(label(1007,y+12,f'{bytes_sent/1024:.1f}K' if bytes_sent else '0',anchor='end',size=11))
            c.append(rect(131+start*scale,y+3,max(1,(begin-start)*scale),9,PALE))
            colour = BLUE if name.endswith('.js') else '#8a8e97' if '.' in name and not name=='board.tasks' else RED
            tip = f'{start}–{finish} ms · {bytes_sent} B'
            c.append(rect(131+max(start,begin)*scale,y+3,max(1,(finish-max(start,begin))*scale),9,colour,tip))
        c.append(rect(131+sample['card']*scale,20,2,len(items)*18+3,YELLOW))
        caption=(f'{title} · 首卡 {sample["card"]:,} ms · FCP {sample["fcp"]:,} ms · '
                 f'JS {js/1024:.1f} KiB · 已记录总量 {net/1024:.1f} KiB · {cached} 项 0 B')
        tabs.append(f'<details><summary>{caption}</summary>{figure(title+"网络瀑布，右列为 KiB",c,30+18*len(items))}</details>')
    return ''.join(tabs)


def flame(cpu):
    # Keep the original module+line+column frames. Never put full URLs,
    # credentials, script source, third-party function names or traces in HTML.
    stacks=cpu['stacks']
    total=sum(n for _,n in stacks)
    counts,children=Counter(),{}
    for stack,n in stacks:
        p=()
        for key in stack.split():
            assert re.fullmatch(r'(?:[A-Za-z]{1,12})(?:@\d+:\d+)?',key)
            children.setdefault(p,set()).add(key)
            p=(*p,key)
            counts[p]+=n
    assert total>0
    # Draw visible widths only. Omitted subpixel nodes do not redistribute area.
    width=lambda p:1000*counts[p]/total
    largest=max(len(p) for p in counts if width(p)>=1)
    height=largest*19+15
    cells=[]
    def add(parent,x):
        for key in sorted(children.get(parent,())):
            path=(*parent,key)
            w=width(path)
            if w>=1:
                y=height-6-len(path)*19
                colour=FILLS[sum(map(ord,key))%len(FILLS)]
                if key=='native':colour='#d4dde0'
                elif key=='runtime':colour='#f4dd8a'
                pct=counts[path]/total*100
                tip=f'{key} · {counts[path]} / {total} · {pct:.1f}%'
                cells.append(rect(x,y,w-.7,18,colour,tip))
                text=key+f' {pct:.0f}%'
                if w>7.6*len(text):cells.append(label(x+3,y+13,text,size=11))
                add(path,x)
            x+=w
    add((),5)
    native=sum(n for path,n in counts.items() if path==('native',))
    return (f'<h4>非空闲采样 {total:,} 次 · 浏览器原生根栈 {native/total*100:.1f}% · '
            f'另有 {cpu["idle"]:,} 次空闲采样</h4>'+figure('主线程 CPU 调用栈，栈底在下',cells,height))


def category(frames,action):
    return [s for s in frames['steps'] if s['kind']==action]


def actions(a,b):
    rows=[]
    for action,name in ACTIONS.items():
        prev,now=category(a,action),category(b,action)
        assert prev and len(prev)==len(now)
        times=[[s['time'] for s in trial] for trial in (prev,now)]
        before,after=map(percentile,times)
        delta=100*(after-before)/before
        tone='faster' if after<before else 'slower'
        rows.append(f'<tr><th scope="row">{name}</th><td>{len(prev)}</td>'
                    f'<td>{median(times[0]):.1f}</td><td>{median(times[1]):.1f}</td>'
                    f'<td>{before:.1f}</td><td>{after:.1f}</td>'
                    f'<td class="{tone}">{delta:+.1f}%</td></tr>')
    return ('<h3>操作到绘制</h3><div class="chart" tabindex="0"><table><thead><tr>'
            '<th>操作</th><th>每版次数</th><th>P50 前</th><th>P50 后</th>'
            '<th>P95 前</th><th>P95 后</th><th>P95 变化</th></tr></thead>'
            '<tbody>'+''.join(rows)+'</tbody></table></div>')


def breakdown(a,b):
    def values(frames,key):
        series=frames['cost'][key]
        return [sum(series[item['first']:item['final']]) for item in category(frames,'open')]
    rows=[]
    for key,label in COST.items():
        first,last=values(a,key),values(b,key)
        rows.append(f'<tr><th scope="row">{label}</th><td>{mean(first):.2f}</td>'
                    f'<td>{mean(last):.2f}</td><td>{percentile(first):.2f}</td>'
                    f'<td>{percentile(last):.2f}</td></tr>')
    return ('<h3>展开任务时主线程在做什么</h3><p>按帧标记裁切 Chromium 时间线。'
            '同一分类先取时间区间并集，再按操作汇总。脚本可能触发布局，分类之间有重叠，不能相加。</p>'
            '<div class="chart" tabindex="0"><table><thead><tr>'
            '<th>耗时分类</th><th>均值前</th><th>均值后</th><th>P95 前</th><th>P95 后</th>'
            '</tr></thead><tbody>'+''.join(rows)+'</tbody></table></div>')


def section(width,before,after):
    a,b=before['frames'],after['frames']
    name='桌面' if width==1366 else '窄屏'
    assert before['version']==after['version'] and before['gpuMode']==after['gpuMode']
    capacity=f'{width} × {720 if width==1366 else 844}  ·  CPU {after["rate"]}×'
    c,d=a['counts'],b['counts']
    opened=[percentile([s['time'] for s in category(item,'open')]) for item in (a,b)]
    busy=[f'{len(v["busy"])} 次（最长 {max(v["busy"],default=0):.0f} ms）' for v in (a,b)]
    return (f'<section id="w{width}"><div class="stripe"></div><small>{capacity}</small>'
            f'<h2>{name}操作测试</h2><p class="headline">展开详情 P95 {opened[0]:.1f} → {opened[1]:.1f} ms</p>'
            f'<p>30 个栏目 · 收尾帧挂载的卡片 {c["card"]} → {d["card"]} · '
            f'页面元素 {c["dom"]:,} → {d["dom"]:,}</p>'
            f'<p>主线程长任务 {busy[0]} → {busy[1]}</p>'+actions(a,b)+breakdown(a,b)+frames(a,b)+
            '<h3>弱网传输</h3><p>展开查看瀑布图。灰蓝表示等待，蓝色是脚本传输，灰色是其他静态资源，'
            '棕红是文档与接口。竖黄线标记首张可操作卡片。0 表示浏览器报告的传输字节为零。</p>'
            '<h4>调整前</h4>'+transfer(before['network'])+'<h4>调整后</h4>'+transfer(after['network'])+
            '<h3>主线程 CPU 火焰图</h3><p>在同一项目另跑相同步骤，采样间隔约 1 ms。每块面积的宽度按非空闲采样占比绘制。'
            '下方是调用者，上方是被调用者。模块后标构建文件的行列，runtime 合并浏览器内部调用，native 为浏览器原生根栈。'
            '宽度不足 1 个单位的细小栈帧不绘制，不改变其余方块的占比。</p>'
            '<details><summary>调整前</summary>'+flame(before['cpu'])+'</details>'+flame(after['cpu'])+'</section>')


def main():
    parser=ArgumentParser(description=__doc__)
    parser.add_argument('--before',type=Path,required=True)
    parser.add_argument('--after',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    previous,latest=runs(args.before),runs(args.after)
    sections=''.join(section(w,previous[w],latest[w]) for w in (1366,390))
    contents=Path(__file__).with_name('performance.html').read_text(encoding='utf-8')
    path=args.output
    assert not path.is_symlink() and path.suffix=='.html'
    contents=contents.replace('@@SECTIONS@@',sections).replace('@@VERSION@@',latest[390]['version'])
    gpu='软件渲染' if latest[390]['gpuMode']=='software' else '未核实 GPU 硬件'
    contents=contents.replace('@@GPU@@',gpu)
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(contents,encoding='utf-8')
    print(f'{path.name} · {len(contents.encode()):,} bytes')


if __name__=='__main__':
    main()
