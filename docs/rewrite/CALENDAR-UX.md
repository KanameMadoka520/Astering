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

## 双版日历写入和近期日期

隔离 .81 和 gate138 分别恢复临时库。[浏览器脚本](../../web/tests/calendar-flow.mjs)保存两个真实安排，再用项目拥有者的会话读取持久化日期。当前浏览器时区为巴黎。日历账号使用上海和 Lord Howe，近期账号使用纽约。390 像素中文日历和 320 像素英文近期使用 Chromium 触屏模拟。

| 对应条目 | 操作与读回 | 证据目录 |
| --- | --- | --- |
| W051、E105 | 1440 桌面从 15:30 向上拖至 14:15，得到 14:15–15:45。只读项目的日历可打开，新建表单仅提供可写项目，私人项目不出现在选项里。目标项目收到一次创建，拥有者读回同一项目和两端时刻。 | `calendar-flow-schedule-verified/{legacy,candidate}/1440-upward-selection.png` |
| W051、E105 | Lord Howe 的 23.5 小时日按 End 到 23:30，再按 Enter 打开只到次日 00:00 的表单。候选早期构建关闭后焦点丢失。修改后在取消时恢复到当初触发新建的时间格。 | `calendar-flow-schedule-probe/candidate/` 与 `calendar-flow-schedule-verified/{legacy,candidate}/1440-lord-howe-keyboard.png` |
| W051、E105 | 手机点按空白的 09:15 并保存 09:15–09:45。普通滑动保持滚动。候选有单独的「选时段」开关，打开后触屏向上拖出 11:15–12:45。打开表单后撤销项目访问，读写拒绝，已输入标题留在表单，拥有者核对目标项目只有先前两条记录。 | `calendar-flow-schedule-verified/{legacy,candidate}/390-{tap-selection,revoked-project-draft}.png` 与 `candidate/390-touch-range.png` |
| W051、E105 | 320 中文、70% 缩放有两组同时安排和一项 08:00–08:02 的短安排。两版能读取短安排的两端时刻，时间文字在卡片内，页面无横向溢出。两组分别折叠 6 和 6 项、8 和 7 项。旧版展开跳到全日，候选先打开点中的组，再可查看当日全部 17 项。 | `calendar-flow-density-readable/{legacy,candidate}/320-dense-{timeline,full-day}.png` |
| W052、E117 | 纽约跳时当天只有 23 小时。明确指定 RFC 3339 端点的旧链接保留严格下界。自选日历日期含第一天，并在末日次日开始时结束。核对起止边界、早期与未定日期开关、今天与明天分组以及隐藏私人和已完成任务。 | `calendar-flow-upcoming-verified/{legacy,candidate}/320-upcoming-{spring-window,groups}.png` |
| W052、E117 | 以固定的浏览器时间复测「未来 7 天」的终点。02:30 落进缺失的春季小时后按 03:30 取界，请求保留秒和毫秒。用真实服务读回范围内的任务。320 像素宽度给日期范围选择器留出完整英文文案所需空间。 | `calendar-flow-upcoming-verified/candidate/320-upcoming-relative-dst.png` |
| W051、E105 | 390 英文，两版从日历修改既有全天安排。上海账户把首末日改为 11 月 4–6 日，两版保存右开端点 11 月 7 日。洛杉矶的只读账户在相同民用日期看到安排，且没有编辑入口。拥有者改用洛杉矶时区后转为 09:15–10:45，独立读回为 17:15–18:45 UTC。另一个安排清除时段后保留原截止日期，仍显示在时间线上。两版各三次 PATCH，只读账户零写。 | `calendar-flow-civil-d/{legacy,candidate}/390-calendar-{edit-civil,readonly-civil,converted-timed,retained-deadline}.png` 和 `calendar-civil-d.log` |
| W051、E105 | 390 英文，在浏览器断网后切到未加载日期，改前候选显示连接错误且要求人工重试。改后与 `.81` 一样显示等待网络，离线不发请求，恢复后只读一次当天真实安排，不沿用前一天任务或提前提示空日历。联网后模拟两次范围 503，两版见到手动重试提示，重试读取真实安排，全程零通用任务列表查询和零浏览器写请求。 | `calendar-flow-connection-e/candidate/failure.png`、`calendar-flow-connection-f/{legacy,candidate}/390-calendar-{waiting-for-connection,after-reconnect,range-read-error,range-retried}.png` 和 `calendar-connection-f.log` |
| W052、E117 | 390 英文，两版从独立服务读取按日期排序的 51 条有截止任务。第一页各 50 条，较早任务在前，未定日期任务未占用分页。只读共享任务的界面禁止完成，实测写入返回 403。当前账户完成末页唯一可写任务后，两版各提交一次 PATCH 并回到真实的第一页，保留原起止范围。 | `calendar-flow-upcoming-page-d/{legacy,candidate}/390-upcoming-last-page-{before,after}.png` 和 `calendar-upcoming-page-d.log` |
| W051、E105 | 390 中文，从日历发起新建后设置上海 09:00–10:00 活动、12:00 独立截止、优先级 3、08:45 精确提醒、每日重复和两段带特殊字符的地点备注。填写零写入，两版各一次创建，刷新与洛杉矶只读账号通过真实接口读回相同 UTC 时间和备注。浏览器按文字显示尖括号与 `&`。旧版只读会话从任务详情进入，3.0 可从日历深链进入。 | `calendar-flow-advanced-real-a/candidate/`、`calendar-flow-advanced-real-b/legacy/`，截图 `390-calendar-{reminder-repeat-before-save,created-notes,reminder-readonly-different-zone}.png` |
| W051、E105 | 1440 英文键盘和 390 英文触屏，双版实际读取同一上海民用周。跨午夜活动在两天各显示一段，独立截止仅显示截止标记。周视图缩放至 250%，开关任务详情保留同一文档、精确纵横滚动位置，期间零范围读取。重载详情后仍可读到真实正文，关闭回到同一周和缩放。月视图切换高优先级及显示已完成，重载仍保留已完成项。全程零业务写入。 | `calendar-flow-continuity-e/{legacy,candidate}/{1440,390}-task-{opened-on-zoomed-week,closed-and-month-filters-kept}.png` 与 `calendar-continuity-e.log` |

日历编辑仍要求用户解决缺失或重复时刻。近期日期查询可按日历日期跨过缺失小时。以上步骤覆盖这组日期、权限和交互，其他原版用例见本页与 [CALENDAR-CHECKS](CALENDAR-CHECKS.md)。本轮没有使用实体设备，也没有重跑原日历的全部浏览器组合。

| 原用例 | 现有可复核证据与覆盖边界 |
| --- | --- |
| E105 第 177、1027 行，短安排、重叠组和缩放成本 | `calendar-flow-density-c` 双版检查 320 中文短安排两端时刻、无横溢及两组重叠。`calendar-flow-dense-work-c` 双版用原范围的 500 条真实安排验证 1440 桌面时段、250% 原位缩放、80 条同日有序展开、月视图 42 格和议程全部 500 条，可展开路径全程零业务写入。候选的占用区在中段可直接打开组。 |
| E105 第 177 行，四种宽度的短安排与重叠 | `calendar-flow-short-c` 按原 1440 英文、2048 英文、390 中文、320 英文各在 100% 与 25% 复测，再加 320 的 250%。双版真实读取独立开始点、精确 1 分钟安排、独立截止、仅结束点、3 条真实同时段任务。卡片标题和时间各保留完整行高，首字形在卡片内；无横向溢出，展开当天全 7 条，展开不额外请求日期范围或写入。修改前的 `calendar-flow-short-b/candidate/failure.png` 上，390 的 25% 把 02:00、05:00 和 08:00 并入 11:00 的 3 条，变成一个六项组合。新版低倍率选用已有的紧凑行高预算，同时保留窄列及夏令时偏移所需的行数，视觉见 `calendar-flow-short-c/candidate/390-short-25.png`。`calendar-flow-short-continuity` 双版回归 1440 和 390 在 250% 查看跨午夜安排与独立截止，详情关闭后保留原滚动位置，零额外范围读取。 |
| E105 第 463、1184 行，任务入口、空白时段、向上拖选 | `calendar-tap-d-quarter-hour.log` 双版在 1440 英文、390 中文、320 英文点按空白时间，标题获得焦点。每个尺寸只提交一次，上海账号在巴黎浏览器中选择 10:15–10:45，独立读取 02:15–02:45 UTC。冷刷新后仍有一条安排，窄屏无横向溢出。表单文本对比度该次为候选 7.12:1、旧版 16.42:1。`calendar-tap-c-schedule.log` 双版回归桌面反向拖选、手机点按和滚动、Lord Howe 键盘、实际撤权后的草稿保留；候选另验触摸拖选。 |
| E105 第 277 行，周视图缩放、任务详情重载和月视图筛选 | `calendar-tap-e-continuity.log` 双版通过原 1440 英文、390 中文、320 英文。周视图有七天，跨午夜活动在两天各有一段，独立截止仅显示截止标记，无时段任务不出现。旧版显示两个并排安排，候选从重叠组读到两项。三种宽度均在 250% 查看详情并原位关闭，全程保留原文档与纵横滚动、零范围请求。冷刷新仍显示实际任务正文，关闭回原周且显示设置保留 250%。切月后高优先级及已完成筛选实际生效，后者刷新仍保持。全程零业务写入。截图在 `calendar-flow-tap-e-continuity/{legacy,candidate}/{1440,390,320}-task-{opened-on-zoomed-week,closed-and-month-filters-kept}.png`。 |
| E105 第 277 行末尾，手机从月视图新建定时安排 | `calendar-civil-create-h.log` 双版 390 中文一次真实创建，在账户为 `Pacific/Apia` 时将 11 月 3 日 09:00–10:00 保存为前一日 20:00–21:00 UTC，关闭详情后返回当月。刷新后在 11 月 3 日安排内仍能读到新记录。 |
| E105 第 277 行末尾，原三种宽度从月视图工具栏新建 | `calendar-month-create-a.log` 的 gate245 候选三宽通过，`.81` 单独重跑 `calendar-month-create-b.log` 退出 0。1440 英文、390 中文、320 英文各点击本宽度的月工具栏，上海账户在巴黎浏览器填写 11 月 3 日 09:00–10:00。编辑期间零写，提交各一次真 POST 201，独立请求读回 01:00–02:00 UTC。Esc 关闭任务后仍在月视图，冷刷新议程仍有原安排和唯一新安排。旧版 A 在 390 已读到真实创建结果，其后任务详情的懒加载遇 `ERR_NETWORK_CHANGED`，该轮汇总退出 1。截图见 `calendar-flow-month-create-{a/candidate,b/legacy}/{1440,390,320}-month-toolbar-timed-{form,reloaded}.png`。 |
| E105 第 516、596、764 行，时区变更、全天转换和高级表单 | `calendar-flow-civil-create-h/{legacy,candidate}/` 双版在 1440 英文和 390 中文从全天排行真实新建，11 月 3–5 日保存为首日 3 日、排除末日 6 日。上海账户切换到阿皮亚后，仍从服务端读出同样三个自然日，没有产生两个带时刻的端点。午夜开始的定时安排仍在时间轴上。`calendar-flow-civil-d` 双版核对既有安排的民用日期、转换及清除后保留截止。`calendar-advanced-real-a/b` 核对高级表单与实际提醒设置，未触发通知配送。 |
| E105 第 596 行，从月视图编辑全天、转为定时、清除另一项时段 | `.81` 和 gate245 在原 1440 英文、390 中文、320 英文各走三次真实 PATCH。独立读回的全天日期为 11 月 4 日至 7 日（排除 7 日），转换后的上海 09:15–10:45 为 01:15–02:45 UTC。冷刷新详情仍可见时段，返回日视图后可从时间轴打开。清除另一项的时段后，原截止 11 月 10 日 12:00 上海仍可独立读回并显示在时间轴。`calendar-civil-widths-lang-d.log` 的候选三宽通过，同轮旧版 1440、390 的三步截图齐全，第三次登录遇 429，汇总退出 1。重建隔离库单跑旧版 320 的 `calendar-civil-320-legacy-e.log` 退出 0。截图在 `calendar-flow-civil-widths-lang-d/{legacy,candidate}/`、`calendar-flow-civil-widths-lang-e/legacy/`，名称为 `{1440,390,320}-calendar-{edit-civil,converted-timed,retained-deadline}.png`。 |
| W051、E105 第 764 行设置提醒后的实际到期处理 | `calendar-reminder-b.log` 双版在 390 中文通过日历各创建一次提醒任务。第二账号先获得真实项目权限和订阅，提醒时间前撤权，之后读取任务遭拒。两版各自的正式调度循环在隔离合成库向任务所有者写入 1 条站内提醒，撤权账号为 0 条。候选调度回执为 1 条。所有者点击提醒打开对应任务，随后回读仍只有 1 条。截图见 `calendar-flow-reminder-b/{legacy,candidate}/reminder-inbox/390-reminder-{real-inbox,opened-task}.png`。本实验关闭出站渠道，仅验证站内真实提醒。 |
| E105 第 879、926 行，纽约 25 小时时间列和 Lord Howe 的 23.5 小时日 | `calendar-flow-schedule-verified` 保留半小时夏令时日键盘选择末段的双版证据。`calendar-flow-dates-a` 显示旧版正确分列标注，改前候选普通日借用共用刻度，无法让每列独立显示当地时间。`calendar-flow-mixed-week-d` 的候选与 `calendar-flow-dates-c` 的旧版都查到前两日 25/24 个时段。切换日依次显示 01:00 GMT−4、01:00 GMT−5，次日显示 01:00、02:00。`calendar-flow-wall-time-h/{legacy,candidate}/` 双版在 320 英文实测纽约春季 02:15 拦截零写，改为 03:15–03:45 后创建成功。秋季未选齐偏移时仍不提交，选择 01:45 GMT−4 至 01:15 GMT−5 后真实读回 05:45–06:15 UTC 共 30 分钟，重开当天从时间轴读到两个偏移。两版各两次创建。候选的两个偏移下拉可用名称区分开始和结束。 |
| E105 第 974、995 行，日期请求离线与失败 | `calendar-flow-connection-f` 双版看到等待或错误、恢复真实数据，无通用任务列表查询。 |
| E105 第 1127 行，保留月视图选中日、翻月和焦点 | 候选改前在新月数据载入时丢失焦点。`calendar-tap-c-month-keys-widths.log` 双版覆盖原 1440 英文、390 中文、320 英文，均显示 42 格，同月选日零范围读取、刷新保留选中日，按 PageDown 后实际读取新月、显示安排并恢复焦点，全程零写。候选在 390 额外延迟再下一个月的读取，确认等候时移到工具栏的焦点不被夺回。截图为 `calendar-flow-tap-c-month-keys-widths/{legacy,candidate}/{1440,390,320}-month-keyboard-next-selection.png`。 |
| E105 第 1258 行，工具栏首屏 | `calendar-toolbar-h.log` 双版覆盖原 2048、1440、1280、820、768、390、320 七种尺寸与各自语言。旧版桌面内容从 178 px 开始，820 宽时从 300 px 开始，移动端从 176 px 开始。候选桌面和移动端分别为 135 px 和 144 px。双版移动工具栏和固定操作按钮最小触摸目标为 44 px，首条安排完整位于固定操作栏上方。390 的显示设置用键盘缩至 25%，关闭再打开仍保留。项目、高优先级及包含完成三项筛选跨刷新保留，排除其他项目和普通优先级。复制的任务链接在独立的 320 × 740 标签中打开真实内容，旧版进入独立任务页，候选关闭详情返回原日期与筛选。原标签关闭任务时仍使用同一文档。全程零业务写入。 |
| W052、E117，近期任务 | `calendar-flow-upcoming-verified` 与 `calendar-flow-upcoming-page-d` 双版证实边界、排序、未定日期、超过一页和末页完成后回到有效页。`calendar-flow-upcoming-receipt-d` 在 390 英文对照服务端提交完成但浏览器收到 HTML 408，检查旧版手动刷新与候选自动只读核对、503 后人工重试、缓存页回落以及唯一 PATCH。旧 `overview.spec.ts` 从工作台验证新建任务和空状态提示，已有工作台直接验证见 [DASHBOARD-CHECKS](DASHBOARD-CHECKS.md)。 |

`calendar-flow-dense-work-b/c` 使用 500 条任务，每天从 06:00 开始每 10 分钟新增一项、每项 30 分钟，前 6 天各 80 条、最后一天 20 条。B 已读到全部条目，但候选在 250% 的 13:00–17:00 显示空白，重叠组仅在起点可见。C 在全占用范围绘制一条可点击的折叠组，组名随时间轴滚动，我在 1440 截图核对其出现于可见时段。旧版缩放保留顶部的 10:00，候选保留可见区中部约 15:06，前后相差约四分钟，两者均零范围请求。候选议程先渲染 260 条，分别展开 6 天可读全 500 条，无额外请求。此轮总范围读取为旧版 23、候选 3。单次本机 Chromium 记录的长任务为旧版 5 个共 560 ms、候选 4 个共 261 ms，测试序列含导航和展开，数字仅描述该次实验。前后截图为 `calendar-flow-dense-work-{b,c}/candidate/1440-dense-week.png`。C 同组包括双版 `1440-dense-crowded-day.png` 和 `1440-dense-agenda.png`，退出 0。布局单测见 `calendar-workflow-d-unit.log`，80 项通过。

`calendar-flow-upcoming-receipt-b` 核对真实 PATCH 已返回 200、任务独立读回已完成，而两版在浏览器收到 HTML 408 后仍显示旧行。C 发现候选首次核对 503 后虽能恢复末页，第一页缓存仍显示 51 条。D 从完成失败分支先标记近期查询过期，只重读列表。旧版先留旧行，手动刷新后遇到一次 503，再由旧查询自动重读；候选自动核对遇 503 后用界面重试，回到有 50 条的有效第一页。两版各一次真实完成写入，只读共享任务的更新均返回 403。D 退出 0，见 `calendar-upcoming-receipt-d.log`，对照 `calendar-flow-upcoming-receipt-d/legacy/390-upcoming-receipt-stale-after-408.png`、`candidate/390-upcoming-receipt-verification-failed.png` 和双版 `390-upcoming-last-page-after.png`。

手机触屏点按时间格时，原候选在 `pointerup` 就打开新建弹窗，浏览器随后把合成点击送给弹窗里的原生优先级下拉，遮住表单。前后可对照 `calendar-flow-quarter-final-c/candidate/320-quarter-hour-new-form.png` 和 `calendar-flow-tap-d-quarter-hour/candidate/320-quarter-hour-new-form.png`。改后点按等到时间格收到完整点击才打开，标题输入由弹窗原生聚焦；显式拖拽仍可直接打开时段。三种宽度的双版新建与冷刷新截图见 `calendar-flow-tap-d-quarter-hour/{legacy,candidate}/{1440,390,320}-quarter-hour-{new-form,after-cold-reload}.png`。C 轮候选三宽已通过，旧版的初次对比度探针采到了弹窗动画。D 在实际绘制稳定后取值，双版退出 0。

```bash
export ASTERING_TEST_PROFILE=gate138
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-flow-verified calendar-flow-schedule-repro schedule
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-flow-verified calendar-flow-upcoming-repro upcoming
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-flow-verified calendar-flow-density-repro density
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py compass-settings-review-i calendar-flow-civil-repro civil
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py compass-settings-review-i calendar-flow-upcoming-page-repro upcoming-page
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-connection-f calendar-flow-connection-repro connection
export ASTERING_TEST_PROFILE=gate193
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py compass-old-assertions-h calendar-flow-advanced-real-repro advanced
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-flow-month-focus-f calendar-flow-mixed-week-repro mixed-week
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-flow-month-focus-f calendar-flow-month-keys-repro month-keys
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py notebook-apply-receipt-b calendar-flow-continuity-repro continuity
export ASTERING_TEST_PROFILE=gate224
flock "$ASTERING_LAB_DIR/heavy.lock" tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-wall-toolbar-e calendar-flow-wall-time-repro wall-time
flock "$ASTERING_LAB_DIR/heavy.lock" tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-wall-toolbar-e calendar-flow-toolbar-repro toolbar
flock "$ASTERING_LAB_DIR/heavy.lock" tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-wall-toolbar-e calendar-flow-civil-create-repro civil-create
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/calendar_flow.py pw240-calendar calendar-flow-short-repeat short-events
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_reminder.py pw240-calendar calendar-flow-reminder-repeat
export ASTERING_TEST_PROFILE=gate245
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/calendar_flow.py calendar-tap-d calendar-flow-quarter-hour-repeat quarter-hour
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/calendar_flow.py calendar-tap-d calendar-flow-month-keys-repeat month-keys-widths
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/calendar_flow.py calendar-tap-d calendar-flow-continuity-widths-repeat continuity
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/calendar_flow.py drive-uploadnav-b calendar-flow-civil-widths-repeat civil-widths --version candidate
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/calendar_flow.py drive-uploadnav-b calendar-flow-civil-320-repeat civil-widths --version legacy --civil-width 320
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/calendar_flow.py drive-uploadnav-b calendar-flow-month-create-repeat month-create
```

本轮采用本机 Chromium 桌面及模拟触屏视口、独立 `.81` 和 gate224 合成库。工具栏改前的 `calendar-toolbar-b.log` 记录 2048 中文下拉框初始无选中项，修复后初始显示「全部可访问项目」。320 英文正确使用单数 `1 task`、`1 event`。首屏检查包含减少动态效果时的空闲动画、长项目名与文档横向边界。初次浏览器启动曾有 `ERR_NETWORK_CHANGED`，旧版的连续注册和登录轮次也曾触及 429。成功摘要与失败运行各自保留。历史 500 条用例只规定 1440 桌面视口并已验。实体 Android 和生产提醒配送仍未复验。

## 从任务链接回到同一天 · 2026 年 12 月 30 日

从没有查询参数的日历打开任务或新建安排时，把当前实际使用的日期和视图写入同一条详情历史记录，已有筛选条件不变。收件设备关闭任务后仍能看到分享时的日历，即使跨日或设备宽度变化。发起设备直接关闭时仍返回原有地址、滚动位置与键盘焦点。只含任务编号的旧链接继续使用收件设备默认值。

[真实分享流程](../../web/tests/calendar-agenda-task-share.mjs)在 pw356base 的 Chromium 与 WebKit 都确认缺少日期。pw356cal 在两个引擎均通过，覆盖 1440 周视图与 390 议程双向分享、次日打开、前进后退、放弃后退以保留未存描述、新建仅写一次。WebKit 键盘用例在触发前显式聚焦目标，另一个现有叠加议程回归也通过。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_agenda.py pw356cal calendar-sharing-recheck webkit --task-share
```

### 关闭任务后回到原时段　2026 年 12 月 30 日

`calendar-agenda-task-share357r-webkit` 曾在 390 像素宽度下丢失焦点。追踪显示原按钮仍在文档内，抽屉也已消失。首次调用聚焦后，焦点仍留在页面主体。现在只在会话、日期、入口和元素仍然有效，且用户尚未把焦点移至其他控件时，下一帧再试一次。

`calendar-agenda-reg-357bad-chromium` 在旧版复现。修复后，主动模拟首次失焦及用户改选的 Chromium、Firefox 和 WebKit 三组回归均通过。用与安装包相同的前端文件，WebKit 在 1440 及 390 像素各自然打开和关闭 10 次，20 次都回到原事项。`suite358-calendar` 在归档中的前端和服务上完成分享 3 项、返回 2 项、重复时刻提醒 2 项、零项目工作台 1 项，均通过。截图 `390-share-focus.png` 可见 12:15–12:45 原事项的焦点框。
