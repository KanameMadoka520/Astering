# 日历的横屏、时区与切页复核

2026-12-27 在 gate74 的回环服务上用生产前端构建复测。每个引擎单独恢复合成库、创建项目并经 API 写入 21 个任务。浏览器时区设为上海，中文界面使用纽约账号时区，英文界面使用东京账号时区。沿用[日历原有路由与查询](CALENDAR.md)。

## 读时和选日

- [日历页](../../web/src/calendar/Calendar.svelte)在窗口高度不超过 500、日历区宽度 540 至 1060 个 CSS 像素时，将工具栏排成一行。「当天安排」进入底栏，筛选项改用弹窗。横屏周视图和日视图默认收起全天行，日期旁的蓝点提示当天有全天安排，读屏标签包含数量。点「全天」可以展开原有安排和新建入口。横屏月视图和议程将选日栏和任务列表分成可独立滚动的两栏。
- [议程](../../web/src/calendar/Agenda.svelte)让长标题换行，项目名限一行，优先级单独保留。窄时间轴上的长标题可截短，按钮的无障碍名称包含完整标题和真实时间。08:00 至 08:02 的短安排在画面上保留足够高度，标签仍为两分钟。09:00 截止、14:20 开始以及 23:59 截止各有单独时点。23:47 至次日 00:20 的跨日任务分成两段并标注延续箭头。
- [时间轴](../../web/src/calendar/Timeline.svelte)按服务返回的日界和账号时区显示刻度。纽约 2031-03-09 有 23 个小时，01:00 后直接显示 03:00。2031-11-02 有 25 个小时，两个 01:00 在正常缩放的日视图分别带有 GMT-4、GMT-5 标记。指向重复的 01:30 的链接定位到第一次出现的时刻。新建任务仍须明确选择偏移量。普通 24 小时日确认当地零点后可以直接生成刻度。

## 观察结果

下表记录 Chromium 生产构建的前后对照，单位均为 CSS 像素。时间轴可见高度取滚动区内容高度扣除固定日期栏与全天栏后的非负值。返回偏差取日视图滚到最下方、切至次日并返回后两次滚动位置之差的绝对值。

| 视口 | 可见高度改前 | 可见高度改后 | 返回偏差改前 | 返回偏差改后 |
| --- | ---: | ---: | ---: | ---: |
| 320 × 640 | 309 | 309 | 715 | 0 |
| 390 × 844 | 513 | 513 | 511 | 0 |
| 640 × 320 | 0 | 127 | 1035 | 0 |
| 844 × 390 | 52 | 197 | 924 | 0 |
| 1366 × 800 | 538 | 538 | 486 | 0 |

- 第一次只合并横屏工具栏与底栏，640 × 320 仍仅剩 78 像素。收起全天行后增至 127 像素，可以完整显示连续两行中的短任务和截止事项。旋转 320 × 640 视口后再转回，全天入口和两个全天片段恢复，未新增日历查询。
- [位置记录](../../web/src/calendar/timeline.ts)以时区、首日和天数区分窗口，在挂载的日历中最多保存 16 对分钟与列偏移。初次定位也记录位置，否则午夜附近的目标恰好位于可见区时浏览器不会触发滚动事件。离开日历后释放这组记录，不存任务内容。日视图切换至议程、月视图再切回，以及凌晨或深夜前往次日再返回，均在原有 30 秒查询新鲜期内复用缓存。
- 在 320 与 1366 宽度，各交替选择周二、周一两轮。浏览器计数器仅统计这四次选择期间全页的 `Intl.DateTimeFormat.format` 调用。Chromium 改动前各 768 次，单独复用时隙后各 124 次，隔离查询观察器变化并复用相同的窗口数据后各 8 次。两种宽度前后新增日历查询都为 0。WebKit、Firefox 最终也各为 8 次。该计数不衡量端到端耗时。Vite 报告的日历异步块 gzip 体积，JS 从 18.37 增至 19.32 kB，CSS 从 3.32 增至 3.71 kB。
- [浏览器脚本](../../web/src/calendar/calendar-journey.mjs)在 Chromium、WebKit、Firefox 各检查 60 个状态，共 180 个。涵盖上述中文视口、横竖屏切换及 640、320 宽的英文日视图。筛选弹窗和页面外框未出现横向越界，卡片子元素底部与时间标签均未溢出。宽度允许时两项重叠任务左右并排，周视图同时段八项展开后均可单独查看。账号切到东京后，同一任务显示为 21:00 至 21:02。
- 前端类型检查为 0 错误、0 警告，日历单测 40 项通过。[新增单测](../../web/src/calendar/timeline.test.ts)覆盖中英文春秋季刻度、重复与缺失时间、半小时夏令时变化、位置容量与零偏移。

触摸与旋转通过浏览器模拟。上述结果未覆盖实体手机、所有历法和历史时区、长时间滚动或跨设备同步。浏览器性能对照只涉及同周选日、缓存返回和可见面积。

## 隔离复跑

参考[本机实验环境](IDENTITY.md#本机复跑)，准备对应二进制、合成库和 Playwright 本地依赖。若 WebKit 需要自定义启动器，设置 `BROWSER_PATH`。以下命令从仓库根执行。只向每轮新建的临时库写入测试账号设置和任务。

```bash
export ASTERING_TEST_PROFILE=gate74
mkdir -p "$ASTERING_LAB_DIR/cal-ux"
export UX="$(basename "$(mktemp -d "$ASTERING_LAB_DIR/cal-ux/build-XXXXXXXX")")"
(
    cd web
    pnpm typecheck
    pnpm exec vitest run src/calendar
    pnpm exec vite build --outDir "$ASTERING_LAB_DIR/cal-ux/$UX"
)
for ENGINE in chromium webkit firefox; do
    export ENGINE
    PYTHONPATH=tools/rewrite tools/rewrite/lab run python3 -Bu - <<'PY'
import os, json, tempfile, subprocess
from pathlib import Path
from restore import verify_lab, ROOT, database, restore, dump, new
verify_lab()
os.umask(0o077)
out=Path(os.environ['ASTERING_LAB_DIR'])/'cal-ux'
web=out/os.environ['UX']
engine=os.environ['ENGINE']
with tempfile.TemporaryDirectory() as work, database("a") as db:
    root=Path(work)
    files=root/'files'
    files.mkdir()
    d=root/'dump'
    restore(db,d,dump('reference',d))
    with new(db,files,web_root=web) as api:
        folder=Path(tempfile.mkdtemp(dir=out,prefix=web.name+'-'+engine+'-'))
        print('Evidence',folder.name,flush=True)
        args=dict(base=api.removesuffix('/api'),password=os.environ['LAB_LOGIN'],
                  folder=str(folder),engine=engine)
        env={k:v for k,v in os.environ.items() if not k.startswith(('LAB_','ASTERING_', 'DATABASE_'))}
        subprocess.run(['node','src/calendar/calendar-journey.mjs'],cwd=ROOT/'web',env=env,
                       input=json.dumps(args),text=True,check=True,timeout=225)
PY
done
```

## English summary

The landscape calendar combines its controls in one row. All-day entries can be expanded from the corner button. Month and agenda views keep the picker beside a separately scrollable event list. The day axis accounts for missing and repeated local hours. Links to an ambiguous time select its first occurrence, while edits still require an explicit offset.

The Chromium comparison measured 127 visible timeline pixels at 640 × 320 and 197 at 844 × 390, up from 0 and 52. Returning from the following day restored the original position at all five sizes. Four date selections in one week reduced page-wide date formatting calls from 768 to 8 at widths 320 and 1366, with no additional queries. The production calendar chunks grew by 1.34 kB combined after gzip compression.

Chromium, WebKit and Firefox each passed 60 browser states using isolated synthetic data. The checks used emulated touch and rotation. Physical phones and end-to-end timing remain untested.

## 2026-12-28　从空白时段定位到实际安排

测试周每个可见日期都有 606 项在 06:00 截止。旧默认位置落在 13:00 附近，周标题有 4,242 项，所有可见列却是空的。首次进入新时段时，时间轴会先检查可见列中的普通卡片和组合按钮。若默认时段仍能读到卡片，就保留原位置。否则定位到离该时段最近的安排，并留出时间刻度。按钮高度以实际显示为准，不按被折叠的整个时间跨度计算。点击今天、指定 `at`、已保存的滚动位置以及缩放中心都优先于自动选择。没有定时安排的日期保留原来的默认位置。

在 `gate138`、`pw140` 上执行 `tools/rewrite/lab run python3 -B tools/rewrite/calendar_window.py pw140 --profile --evidence calendar-window-140a`。1366 和 390 像素宽的首个可见时段均为 05:00，首日 06:00 组合完整呈现，点击后显示合成项目的任务标题和总数 606，继续加载从 40 项增到 80 项。仅记录读取，未写入任务。另运行日历全部 65 个单测、整站类型检查和构建。此次会话为 CPU 采样，独立计时见[弱网连续页对照](CALENDAR-CHECKS.md#2026-12-28弱网下的连续日历页)。
