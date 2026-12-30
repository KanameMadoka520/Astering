# 日历与近期的时间轴、触控和创建复测

2026-12-28 使用相同的合成日程对比两个 Vite 生产构建。基线为 `orbit123`，候选为 `calendar129`。两者都只连接本机回环服务，后端使用 `gate106`。浏览器按上海时区运行，任务和日期边界根据账户时区解释。测试账户覆盖纽约及东京。沿用[原有的查询与权限范围](CALENDAR.md)。

## 操作方式

旧版 [Calendar.vue](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/views/Calendar.vue#L427) 在显示面板中按 5 个百分点缩放。[CalendarTimeGrid.vue](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/components/calendar/CalendarTimeGrid.vue#L144) 只接受鼠标左键拖选空白时段。新版保留链接参数和面板控件，在桌面增加步长为 1 的常驻滑杆，在手机竖屏增加独立选时开关，便于区分滚动和创建。

- 手机默认进入议程。右上角可选日、三日、周、两周和月。底栏可以回到今天、打开近期或新建安排。时间轴和月历的「当天安排」保留完整清单，含很短的安排、独立截止和重叠项。议程的占用时间先合并重叠段，再按小时和分钟显示。
- [时间轴](../../web/src/calendar/Timeline.svelte)的任务位置取真实分钟数，文字高度按完整行计算。左侧短线标出短安排，最小长度 3 像素。窄列的长标题会省略，按钮读屏名称、详情和当天清单保留完整内容。默认字号下 320 和 390 宽的三日视图可以同时显示三列。大字号、周及两周视图允许在时间轴内横向滚动，时间刻度和日期栏保持固定。
- 桌面用滑杆在 25% 至 250% 间连续缩放，点击当前百分比恢复 100%。手机在「显示设置」调整。缩放时尽量保持目标时刻可见，手动滚动后更新参考位置。点击「今天」或按 T 回到当天和当前时刻。
- 桌面从空白时段向上、向下拖动可预填新建草稿。手机直接滑动仍然滚动时间轴，竖屏点击左上角「选时段」后再拖动可选范围。低高度横屏的左上角用于展开全天行，仍可点击空白处再填起止时间。按 15 分钟对齐，单击默认 30 分钟，末段截至当天结束。按 Esc 取消，键盘可用方向键和 Enter。沿用 .81 的操作边界，已有任务从详情调整，拖选空白时段只预填草稿。
- [近期](../../web/src/calendar/Upcoming.svelte)保留自定义范围、相对日期和筛选。点击日期标题定位到当日时间轴，后退可回到近期。键盘 J、K 移动选中项，X 在权限允许时完成普通任务。

## 版面与缩放

下表为 Chromium 的 CSS 像素。时间轴净高等于滚动区客户高度减去固定表头和全天行。内容上沿从窗口顶部量起。三日内容宽度含时标。

| 视口 | 周视图内容上沿 | 时间轴净高 | 三日内容宽度 | 近期内容上沿 |
| --- | ---: | ---: | ---: | ---: |
| 320 × 640 | 154 → 144 | 309 → 351 | 470 → 306 | 194 → 184 |
| 390 × 844 | 154 → 144 | 513 → 555 | 470 → 376 | 194 → 184 |
| 1440 × 900 | 151 → 135 | 638 → 654 | 1329 → 1329 | 192 → 133 |

[原有浏览器脚本](../../web/src/calendar/calendar-journey.mjs)在 Chromium、Firefox、WebKit 各通过 60 个状态，三者在 320、390、640、844、1366 宽度跨日返回的滚动偏差均为 0。Chromium 的 1366 × 800 时间轴净高从 538 增至 554，640 × 320 和 844 × 390 横屏仍分别有 127 和 197。

[新增检查](../../web/tests/calendar-design.mjs)逐项记录页面和弹窗横向越界、卡内子元素上下越界、钟点标签溢出及标题省略。前三项在候选检查中均为零。320 宽三日视图有 3 个标题省略，单独记录在 `elided`。滚动视口上下沿可能只露出一部分卡片。

在 320 宽英文星辰主题配合 200% 根字号、390 宽深色配合 150% 根字号、1440 宽配合 125% 根字号和 1366 宽减少动态效果四组中，分别测试 25%、40%、65%、75%、95%、100%、125%、155%、200%、250% 的时间轴。09:00 均在可见范围内，缩放未发出新的日历请求。另查 360、430、768、1024、1280、1920、2560 宽，含英文和浏览器可模拟的强制颜色。[几何单测](../../web/src/calendar/calendarGeometry.test.ts)覆盖每个整数缩放值、四档字号、23 至 25 小时的日界和反向拖选。

## 数据复核

- 新增脚本从界面切换视图，展开同时段八项及当天十四项，打开任务并后退，检查「今天」重新定位。从近期切到当日时间轴后返回，用键盘选中并完成普通任务，经单独 GET 确认。
- 320、390 竖屏的 Chromium 通过 CDP 发送触摸序列。先验证普通滑动不会新建，再拖选 09:15 至 10:30。Firefox 和 WebKit 的竖屏检查点选空白处预填半小时。三引擎都在 1440 桌面反向拖动、按 Esc 取消并用键盘打开草稿。保存检查 POST 201、独立 GET 的时间戳、全天标志及返回日历后的卡片。
- 之前已定位今天、滚动离开当前时刻再翻到明天，若更改项目筛选后点「今天」，`calendar128` 会恢复先前的滚动位置。读取日历时临时卸载了时间轴，导致请求丢失。`calendar129` 由同一日历页面记录这次定位，等新网格准备好再执行。`tap-320-return-today.png` 和 `tap-320-return-filter.png` 分别记录同一筛选与更改筛选路径，另有 390 宽对照。
- 创建跨日任务 23:30 至次日 00:15，另设 00:00 截止，验证次日同时出现延续片段和独立截止。显式全天的 6 月 17 至 18 日保存为 19 日结束的左闭右开窗口，并核对每周重复、两条提醒和转义备注。
- 纽约 2031-03-09 的 02:15 无法提交，01:45 GMT−5 至 03:15 GMT−4 实际历时 30 分钟。2031-11-02 的 01:30 必须选择偏移量，选第二个时刻后回读为 06:30 UTC。直接链接定位在第一次出现的 01:30。
- 模拟两次 503 后人工重试，在离线的已加载窗口中缩放。第二个合成账户只有读权限，共享项目不在新建选项中，近期无完成按钮。移除共享后重新加载，项目名和任务标题消失，清除筛选可见空日历。

## 性能和证据

三引擎在 320 和 1366 宽度各交替选日四次，均调用 8 次 `Intl.DateTimeFormat.format`，新增日历查询为 0。Chromium 1440 × 900 连续选日 100 次、来回拖动缩放滑杆、拖选并取消，新增日历查询为 0。`calendar129` 记录 521 个帧时间戳，相邻间隔最大 33 毫秒。前一轮 `calendar128` 记录 629 个帧时间戳，5 个相邻间隔超过 33 毫秒，最大 67 毫秒。采样从时间轴页面已加载后开始，包含浏览器自动操作和分析器开销。主机负载随其他作业变化，两次结果不构成提速结论。

前端类型检查为 0 错误、0 警告，107 个文件共 1187 项单测通过，日历目录占 5 个文件的 53 项。日历异步块的 gzip 体积从 JS 19.38、CSS 3.71 增至 21.56、4.79 kB，近期从 5.98、0.85 增至 6.33、1.25 kB，导航从 2.46、1.15 增至 2.71、1.34 kB。构建仍提示 Three.js 共享块压缩前超过 500 kB。

证据根目录为 `$ASTERING_LAB_DIR/calendar129/calendar/`，按浏览器名称分目录。`source-checksums.sha256` 相对仓库根记录日历源文件和检查脚本，`assets-checksums.sha256` 相对该次 Vite 输出根记录日历、近期和导航的六个 JS 与 CSS 文件。构图对照使用 `design-1440-week.png`、`design-1440-upcoming.png`、`design-390-three.png`、`design-320-three.png`，旧版同名图片在 `orbit123/calendar/chromium/`。Chromium 的 `calendar.webm` 为 390 × 844、20.28 秒的实际操作，含选日、拖动、保存、缩放和回看。`timing.svg` 同时展示网络瀑布和帧间隔，原始数据在 `timing.json`。此次回环采样中，日历 JS 在页面计时约 299 毫秒时发起请求，约 30 毫秒完成。任务接口在约 434 毫秒时发起，约 17 毫秒完成。`calendar.cpuprofile` 可直接导入浏览器开发工具。离线 `flame.html` 将 3231 个非空闲采样按调用栈归并，另有 4568 个空闲采样。图中行列对应构建后的资源。`Calendar@3:23948` 对应时间轴更新后保持滚动位置的回调，共 751 个栈顶样本。这个计数不能直接换算成耗时。

本机额外生成的 `calendar129/calendar/comparison.html` 将 7 组新旧构图及 8 张操作截图内嵌到离线对照页。对照页和火焰图在 1440、1120、390、320 宽度打开，切换前后图后没有外部请求或整页横向溢出。复现截图以 `visual`、`actions`、`create`、`extras` 和 `recovery` 的原图为准。首次运行 `journey-chromium.log` 时，844 宽从春季日期跳到秋季日期触发资源加载失败。另启独立临时库、保留原始断言的 `journey-recheck-chromium.log` 通过 60 个状态，首次失败仍保留。首轮 `scaling-interrupted-chromium.log` 因外部终止信号中断，未计入通过组数。

本轮未覆盖实体手机、原生 WebView、全部历史时区、离线写入重放、权限变更实时推送或长时负载。

## 独立临时库复跑

从仓库根执行。在[本机合成实验环境](IDENTITY.md#本机复跑)准备好对应后端二进制、`reference` 合成库和三个 Playwright 浏览器，先加载本机实验环境及浏览器路径。[启动脚本](../../tools/rewrite/calendar/design.py)逐套新建临时库和文件目录，恢复合成基线，只在回环地址启动候选服务，结束即移除临时资源。全程使用独立构建名。旧版构图采集可对改动前的独立构建运行 `baseline`，它只收集版面数据，不强制新版尺寸。

```bash
set -e
export ASTERING_TEST_PROFILE=gate106
L="$ASTERING_LAB_DIR"
name="calendar-$(date +%s)"
output="$L/$name"
bundle="$L/board/bundles/$name"
test -n "$L"
test ! -e "$bundle"
test ! -L "$bundle"
mkdir -m 700 "$output"

calendar_capture() {
    local label="$1" result=0
    shift
    "$@" > "$output/$label.log" 2>&1 || result=$?
    printf '%s\n' "$result" > "$output/$label.exit"
    printf '%s %s\n' "$label" "$result"
    return "$result"
}

(
    cd web
    calendar_capture typecheck pnpm typecheck
    calendar_capture test pnpm test --maxWorkers=1
    calendar_capture calendar-unit pnpm exec vitest run src/calendar --maxWorkers=1
    calendar_capture format node_modules/.bin/prettier --check \
        src/calendar/{Calendar,Timeline,Dates,Upcoming,Agenda}.svelte \
        src/calendar/{timeline,model,calendarGeometry.test}.ts \
        src/calendar/navigation.css tests/calendar-design.mjs
    calendar_capture build nice -n18 node_modules/.bin/vite build --outDir "$bundle" --emptyOutDir
)

calendar_probe() {
    calendar_capture "$2-$1" tools/rewrite/lab run nice -n15 python3 -B \
        tools/rewrite/calendar/design.py "$name" "$1" "$2"
}

for engine in chromium firefox webkit
do
    for suite in journey visual actions create extras recovery scaling layouts
    do
        calendar_probe "$engine" "$suite"
    done
done
for suite in measure trace video
do
    calendar_probe chromium "$suite"
done
calendar_capture flame python3 -B tools/rewrite/calendar/flame.py "$name"
```

## 2026-12-28　弱网下的连续日历页

同一周有 4,242 个任务时，原浏览器每次并发读取两页，需要 85 次独立查询。现在用户会话可在原路径发送 `X-Astering-Calendar-Pages: 16`。原响应的第一屏、页码和总数保持兼容，后续页通过只读的 `following_pages` 随同返回。服务在同一权限快照里查询，最多 16 页共 800 行，额外行的动态文本合计最多 512 KiB。这个限制约束行内文本，不等于最终 JSON 传输长度。大小超限时从下一个完整页继续。原始单页始终受旧分页上限约束。链接访客、限定权限的 API 密钥、内部工具和未给出有效请求头的客户端沿用单页。

浏览器在每个响应检查页号、总数、时区、日期范围、每页行数和任务标识。遇到重复标识或分页变动时丢弃本轮并完整重读至多一次，权限错误和取消不会触发重读。各个 HTTP 请求仍是独立事务，变化正好保持任务数和标识不变时，以每一页自己的读取时间为准。旧服务器忽略请求头时继续并发两页。浏览器内按会话短时复用，不增加磁盘缓存。

- `gate138` 与 .81 的独立合成数据库中，项目 12 在上海时区 2026-12-24 至 2027-01-05 左闭右开有 6,667 项。逐页核对原返回和全部追加页，134 页用 9 次请求完成。唯一样本归一化是确认规范地址路径一致后替换隔离主机。另一账号、超长标题、空数据、闰日、纽约春秋换时、非法请求头、无认证请求和禁止存储响应均经检查。运行记录为 `cal-batch138b`、`cal-sdk138`。这组脚本没有使用真实用户。
- `cal-speed138c` 按原、新、新、原次序，在同一 Rust 服务版本及各自恢复的数据库中，每组分别使用 1366 和 390 像素宽 Chromium。先打开前一周，再切换到账号周首日 12 月 27 日。计时起点是点击事件，终点是标题计数 4,242、日期、首日卡片或重叠组均进入页面后再过两个动画帧。桌面原始样本 1,919、2,037 毫秒，新版 518、497 毫秒。390 宽加入 180 毫秒延迟、768 Kbit/s 下载、512 Kbit/s 上传和四倍 CPU 降速，原始 9,581、9,572 毫秒，新版 1,995、1,978 毫秒。每次 85 个请求减少至 6 个，资源计时的编码响应体从约 104 KB 降到 48 KB。测试关闭 Service Worker，未计冷启动。每个条件只有两次，不能推算 P95。手机仍有约 190 到 205 毫秒的长任务。
- 首轮定位误用周一，第二轮只检查独立事件而本周每个时段都折叠到组合按钮。两次失败分别保留为 `cal-speed138a` 与 `cal-speed138b`。后续脚本还会实际点击首日组合、核对 606 项及从 40 到 80 项的展开结果。

复验时把两个前端构建各放在实验室的 `board/bundles` 内，替换下列示例名。输出目录须为新目录，原始 CPU 采样与计时分开采集。

```bash
tools/rewrite/lab run python3 -B tools/rewrite/calendar_window.py pw139
tools/rewrite/lab run python3 -B tools/rewrite/calendar_window.py pw139 --before pw137 --evidence calendar-window-repeat1
```

### 首屏列宽与二次布局

时间栅格等待容器首次测出非零宽度后再建立可见列、冲突组和时间槽。避免按 0 像素宽创建的窄版在桌面立即重建，同时等待宽度再应用首屏定位。没有修改事件日期或读写协议。

同一台主机 `gate138`、独立数据副本及相同 16 页连读。用下列命令按 A/B/B/A 依次运行。两版本前端均须支持连读，打开第一天的 606 项折叠组，并实测首批 40 项及展开为 80 项。每次 4,242 项、6 次 GET、零横向溢出。计时单位为毫秒。

| 构建 | 桌面进入这一周 | 390 像素、4 倍 CPU 降速和 768 Kbit/s、180 ms | 手机最长主线程任务 |
| --- | --- | --- | --- |
| pw140 | 509 / 483 | 1,917 / 1,974 | 185 / 167 |
| pw141 | 434 / 471 | 1,914 / 1,916 | 139 / 161 |

`cal-speed141ab` 和 `calendar141` 均退出 0。该组样本只支持减少重复布局，未证明大数据量首屏已无长任务。两份独立 CPU 采样在 `calendar-window-140a` 与 `calendar-window-141a`，计时时未打开分析器。首次交互加载与后续滚动分开统计。

```bash
tools/rewrite/lab run python3 -B tools/rewrite/calendar_window.py pw141 --before pw140 --before-batched --focus --evidence calendar-window-repeat2
```

`calendar141` 27 组均通过。Chromium、WebKit、Firefox 各回放 journey、actions、layouts、scaling、visual、recovery、extras、create。Chromium 单独完成 measure、trace、video。切换显示格式时，1366 和 320 像素各 8 次均为 0 次新日程读取。指定滚动轨迹录得 529 帧，最大帧间隔 33 ms，期间日程读取 0 次。此数值来自实验环境中的指定轨迹，不代表所有用户设备。
