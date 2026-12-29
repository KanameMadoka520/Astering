# 议程中的日期定位与占用时间

执行书 §06 要求日历在手机优先显示议程，§04 与 §12 要求构图、标注和操作互相对应。本轮聚焦滚动后辨认当前日期，以及读懂忙碌时段。YHMX 的同一底图将标绘与主体分层，保持可定位的线索。本轮使用现有纸色、信号色、日期字形和刻度，图形由真实安排计算。

## 基线

- 旧版 .81 的普通日占用尺能看到 00:00、06:00、12:00、18:00 和次日 00:00。1440 的 `calendar-flow-dense-work-c/legacy/1440-dense-agenda.png` 与 390 的 `calendar-flow-toolbar-h/legacy/390-zh-CN-filtered-agenda.png` 保留实图。候选早期的占用条有划线和色块，缺少相应文字。
- `pw282s` 在同一个真实临时 API 项目中读取 500 条合成安排。滚到第 435 项，上方日期仍只说明两周的查询范围，11 月 7 日标题已离开视口。随后滚到 11 月 8 日的同类时段，日期标题仍不可见。1366、390、320 和 667 横屏都可复现。`calendar-agenda-before-f` 保留本机截图和 `summary.json`。基线记录 14 处缺口，包括横屏从日历选择器跳转后未露出日期、分组内和换日定位、常规时段刻度及 25 小时日的刻度。
- 初版吸顶之后，390 和 320 从下一项用 Shift+Tab 返回上一项时，项目时间被日期栏遮挡。该失败保留在 `calendar-agenda-282a-chromium.log` 和 `calendar-agenda-282a-chromium/summary.json`。下一轮在 `calendar-agenda-282c-firefox-final` 查到 667 × 320 向前 Tab 的下一项被底边裁去一部分。焦点滚动现同时计算顶部栏与滚动区底边。`calendar-agenda-282d-firefox/320-200-ruler.png` 还保留已修复的刻度重叠。

## 调整与浏览器结果

- 议程随正在读的日期停靠。当下一组进入时，旧日期随组退出。桌面日期继续占用原有侧栏。手机把日期和新建动作放在一行，并把滚动区的上留白移到选日区。390 与 320 的吸顶日期栏到滚动区顶边由 8 像素降为 0 像素，消除了上方露出的残字。月视图和任务弹层内的一日列表保留普通标题。
- 真实忙碌区间仍合并重叠时段，时间尺以服务端日边界为长度。纽约 25 小时日在 25%、50%、75% 的读数分别为 05:15、11:30、17:45。实测两小时的回拨安排从整日的 6% 开始，占 8%。同一张议程上，次日恢复常规四分点。较窄的摘要把文字与刻度上下排布。320 宽且根字号 200% 时保留两端和中点的文字，小时刻线和实际占用图形仍完整。
- 1366、390、320（200% 根字号）及 667 × 320 横屏复验中，逆向 Tab 时焦点项避开日期栏，顺向 Tab 时整行留在可读区域。390 在已打开的议程里改为 175% 根字号后继续用键盘。通过选日跳转、从日期栏打开对应日期的新建窗口并取消、查看任务再返回，也保留实际日期和滚动位置。每档只读取一次日历范围。390 对此请求加 350 毫秒延时。展开、滚动、键盘和取消无额外范围读取或任务写入。

最终 `calendar-agenda-282e-{chromium,firefox,webkit}` 每个引擎各通过五组，缺口均为零。`calendar-agenda-build282e.log` 记录 Svelte 零错误、零警告与 80 项日历单测通过。三引擎截图中，`1366-100-within-day.png` 记录第 435 项的日期，`390-100-ruler.png` 和 `320-200-ruler.png` 记录两档可读刻度，`667-100-keyboard-focus.png` 记录横屏焦点，`1366-fall-clock.png` 记录回拨时段。原始证据留在本机 `$L`，系统字号、实体触屏和真机浏览器未测。

## 复跑

在已准备的本机合成实验室设置 `ASTERING_TEST_PROFILE=gate282`。证据使用新目录。[calendar_agenda.py](../../tools/rewrite/calendar_agenda.py) 启动独立服务和临时数据库，[浏览器脚本](../../web/tests/calendar-agenda.mjs) 创建合成项目后打开真实候选应用。

```bash
flock "$L/interactive.lock" nice -n18 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/calendar_agenda.py pw282s calendar-agenda-baseline-repeat chromium --record
flock "$L/interactive.lock" nice -n18 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/calendar_agenda.py agenda282e calendar-agenda-candidate-repeat chromium
```

## 从任务详情回到日程

从日程进入任务时，只保留一个已打开的原生弹窗。日期清单保留挂载，返回时恢复原先的分组、展开范围、焦点和滚动位置。再关闭日期清单，焦点回到原时段的按钮。已切换登录会话、日期或筛选条件，或用户已移动焦点时，不再抢回焦点。

`gate347` 与 `pw346b` 在 Chromium、WebKit 和 Firefox 都通过 `calendar_agenda.py pw346b calendar-agenda-task-return-346b-<引擎> <引擎> --task-return`。覆盖一分钟日程、九项跨午夜组、展开后深处的第 41 项、按 Esc 回到触发按钮、筛选与日期不变、打开及返回零额外范围读取。原缺陷在 Chromium 390 px 和 WebKit 320 px 复现，两份修复对照中完整日清单分别恢复到 2378 和 2611 px。另用同一候选通过 `calendar_flow.py` 的 `continuity`、`dense-work` 与 `short-events`，500 项数据在本地缩放及展开时没有新增范围请求。原始观察见实验目录 `sol-web345/RESULTS.md`、`cal-346b-*.log` 和对应的退出码。

## 查看中撤回共享的键盘焦点

`tools/rewrite/lab run python3 -B tools/rewrite/calendar_agenda.py BUNDLE calendar-agenda-SAMPLE ENGINE --access-change` 使用临时库、发布者、只读成员和无会话的访客。周视图展开跨午夜的密集事项时撤回共享，成员收到项目权限变更事件后应清空旧条目、关闭已失效的弹窗，并将仍在弹窗内的焦点交给「清除筛选」。用户提前移到其他控件则不争抢焦点。公开页下次读取返回 503，应清空旧标题，日期控件消失时把焦点交给「重试」。

`pw348a` 与 `gate348` 通过 WebKit 320、Chromium 和 Firefox 390 的窄屏测试。核对了公开时间不跟着访问者或发布者所在时区走、日历没有整页刷新，以及浮窗中尚未发出的草稿仍可编辑。首次 Chromium 运行发现测试改了样本名称而断言仍保留旧字样，已统一取同一个标题变量。此项不代替 Android 真机验收。
