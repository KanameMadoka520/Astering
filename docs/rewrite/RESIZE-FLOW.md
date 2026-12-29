# 日历与项目历史的视口切换

在冻结源码 `918a23a6bd5ca13e3c7e5031358fa24e39ab0bca` 上对照。两份前端共用 `opt304`，SHA-256 为 `1480bd37adc66f68d9e84e96f04132cec1d342b1423de98dedc9726076cfd648`。每次运行创建和迁移独立临时库，再用真实接口注册账户，写入一个长标题项目、两条带日期的历史记录和两条不同优先级的安排。账户用 `Asia/Shanghai`，浏览器用 `Europe/Paris`。浏览器只连接隔离回环服务。

## 操作和现象

| 路径 | 冻结版 WebKit | 修改 |
| --- | --- | --- |
| 冷打开项目历史，URL 指定 2039 年、3 月 17 日、合成项目和进行中状态。按 PageDown 把键盘光标移到 4 月 17 日，依次变为 844×390、640×760、320×768 并回到 1366×850。 | 首次缩窄时日期图回到三月，焦点落回页面。恢复宽屏后四月的日期按钮重新出现，焦点仍在页面。记录到可信 `ResizeObserver loop` 和 Playwright `pageerror`。 | 日期图只在跨过当前容器宽度阈值时排一帧更新。窄屏读取光标所属月份，URL 内已选日期继续控制列表。节点拆除时解除观察并取消待执行帧。 |
| 在 320×768 将根字号放大到 200%，检查项目历史的 `Schedules` 和 `Milestones` 两个真实链接。 | 文字越出热区且相接，页面整体宽度检查未捕获。 | 允许两个标签按照各自内容所需的宽度分行，保留足够空间时的同行布局。以文本范围和链接坐标分别量测。 |
| 在同一窄屏继续滚动到四月日期图。 | 筛选和日期可操作后，截图仍能看到相邻月份、周标题和两位日期挤在一起。 | 月份按钮随字号重排，保留整年 12 个月和 44px 高热区。星期与日期的字号按七列表格实际空间调整，在常规字号下保留原尺寸。 |
| 在 320×768 从冷链接打开带搜索词的空里程碑页，再用键盘打开安排。 | WebKit 的筛选区域内部宽出 40px，历史视口可以横向偏移 26px。 | 搜索框在分配到的栅格中收缩，保留搜索词、刷新和筛选入口。历史视口溢出归零。 |
| 冷打开日历三日视图，URL 指定 10 月 26 日、项目、高优先级、125% 时间轴和 08:30 锚点。Enter 开筛选并聚焦项目下拉框，从 390×844 旋转到 844×390，再进入 640×760 分屏、宽屏和 320×768 200%。 | 四次转换中焦点均丢失。筛选值、安排时间和 URL 保留。 | 在移动面板、横屏模态框与宽屏工具栏之间把焦点交给对应控件。离开横屏时先关闭原生模态，在下一帧正常聚焦新控件。若用户已聚焦其它区域，就保留该焦点。 |

项目历史重新展开后继续按方向键，检查游标能到 4 月 24 日，列表仍只显示指定日期与项目。日历检查冷重载后仍显示同一真实安排的上海时间 09:00–10:00，能完整读取安排名称的无障碍标签，低优先级的安排保持隐藏。冷重载也应用 200% 根字号。两条路径分别核对冷打开与显式重载共两次文档导航，视口变化期间的新增业务读取为零，浏览器业务写入为零。

单纯延迟聚焦在 WebKit 的横屏对话框转分屏路径仍会失败。隔离诊断显示新下拉框已连接，第一次聚焦之后 `document.activeElement` 仍为 `body`。候选先释放旧原生模态，在新控件拥有渲染矩形后正常聚焦。若离开模态的一帧内浏览器仍将焦点留在 `body`，最多再尝试一帧。测试等待可见的真实焦点状态，最长 750ms。换焦到其它控件、布局再次改变或页面卸载后终止尝试。

200% 使用 32px 根字号验证 `rem` 排版。旋转和分屏用引擎真实改变 CSS 视口，触屏由 Chromium 和 WebKit 浏览器仿真。此轮覆盖页面行为、焦点和横向溢出，未执行物理设备旋转、系统分屏、原生辅助功能字号、整页浏览器缩放或真机性能测量。

## 实测记录

日志与退出码位于 `$L/resize-flow-sol/`，截图与结构化记录位于 `$L/` 下同名子目录。

| 对照 | 浏览器记录 |
| --- | --- |
| `resize-flow-sol-base` | `resize-flow-sol-g-webkit-calendar` 和 `resize-flow-sol-g-webkit-history` 均退出 1。历史记录一次 `pageerror` 及两次可信尺寸观察器事件，两个标签分别溢出 19px、24px。日历在四次布局切换中均未恢复当前筛选焦点。 |
| 中途修订 | `resize-flow-sol-h-webkit-calendar` 退出 1，只剩原生对话框到分屏的筛选回焦。`resize-flow-sol-traces-webkit-calendar.log` 记录新下拉框已连接、首次聚焦后仍为 `body`。`resize-flow-sol-l-webkit-history` 退出 1，月份、星期、日期文字分别最多越格 18px、22px、4px。 |
| 日历 | `resize-flow-sol-i-{webkit,chromium,firefox}-calendar` 均退出 0。WebKit 的 `j`、`k` 两次独立复跑和叠加历史日期排版后的 `resize-flow-sol-m-webkit-calendar` 同样退出 0。 |
| 项目历史 | `resize-flow-sol-m-{webkit,chromium,firefox}-history` 均退出 0。三引擎的月、星期和日期文本全部留在各自区域，WebKit 两个模式链接均为 49px 高、文字越界均为 0px。 |
| 构建和类型 | `build-fit.exit`、`type-fit.exit`、`build-flow.exit`、`type-flow.exit` 均为 0。Svelte 检查为 0 错误、0 警告。 |
| 最终包 | `resize-flow-sol-r-{webkit,chromium,firefox}-history`、`resize-flow-sol-r-webkit-calendar`、`resize-flow-sol-r-webkit-milestones` 及 `resize-flow-sol-r-{webkit,chromium}-calendar-detail` 均退出 0。逐项保留零 `pageerror`、零尺寸观察器错误及零业务写入。 |
| 原项目历史驱动 | `history-journey-resize-visible` 在 WebKit 空里程碑的原内部宽度断言退出 1。最终包的 `history-journey-resize-flow` 退出 0，保留原两账号、跨时区与空里程碑断言。 |
| 原日历驱动 | 最终包的 `calendar-flow-resize-flow` 退出 0，原 `continuity` 的 1440 英文、390 中文、320 英文真实任务打开、冷重载、退出与筛选回读均通过。 |

看得到旋转前后的筛选焦点和 08:30 定位线。 [原横屏](/opt/astering/worklogs/a3/resize-flow-sol-g-webkit-calendar/calendar-filter-landscape.png) · [候选分屏](/opt/astering/worklogs/a3/resize-flow-sol-m-webkit-calendar/calendar-filter-split.png)

放大后可读出当前月份、星期与键盘日期。 [文字越格](/opt/astering/worklogs/a3/resize-flow-sol-l-webkit-history/history-zoomed-date.png) · [候选日期图](/opt/astering/worklogs/a3/resize-flow-sol-m-webkit-history/history-zoomed-date.png) · [候选页签](/opt/astering/worklogs/a3/resize-flow-sol-m-webkit-history/history-zoomed-phone.png)

`resize-flow-sol-fit` 的 Vite 清单 SHA-256 为 `6804970141caefa6b4f3ccece2e6a4af5d32d3791be279d64b2568a6488cab9a`，`index.html` SHA-256 为 `345aabe1b0d0f434e5463ee24bc80c14e00fe684ed4c2cfc0d505488cac22c8e`。

补充的里程碑复现 `resize-flow-sol-p-webkit-milestones` 退出 1。`resize-flow-sol-r-webkit-milestones` 退出 0，空状态仍显示合成账户可访问的一个项目，键盘从空状态能返回已筛选的真实计划。日历任务详情复验从直接链接打开真实任务，在短横屏和 320×768 200% 冷重载后用文字区间验证长描述的最后一句完整可读，按 Escape 关闭后同一项目、日期和高优先级筛选保持生效。 [WebKit 短横屏长描述](/opt/astering/worklogs/a3/resize-flow-sol-r-webkit-calendar-detail/calendar-detail-landscape.png) · [Chromium 窄屏 200%](/opt/astering/worklogs/a3/resize-flow-sol-r-chromium-calendar-detail/calendar-detail-cold.png)

冻结版 WebKit 的独立长任务对照 `resize-flow-sol-s-webkit-calendar-detail` 也为 0。中途原 `calendar_flow.py` 的 `continuity` 运行在 390 冷重载时转入公共资源恢复页，保留 `calendar-flow-resize-visible.log`、`.exit=1` 及 `calendar-flow-resize-visible/candidate/failure.png`。该旧驱动直接启动浏览器，本轮复核长任务的独立驱动使用私有网络命名空间，两个驱动的加载结果分别记录。

最终包 `resize-flow-sol-flow` 的 Vite 清单 SHA-256 为 `cb2209f68214c6787308cb9a12fc13e58db743ec6083c218c86c3cdaf406dd65`，`index.html` SHA-256 为 `a8ffdb21cecf5b06a7d91dc2bf3d72cc533289fdd0e0bd682896f199995f1a92`。

## 复跑

`BUNDLE` 指既有实验目录 `board/bundles` 下的冻结前端名。`ENGINE` 取 `webkit`、`chromium` 或 `firefox`，`SCENARIO` 取 `calendar`、`calendar-detail`、`history` 或 `milestones`。每次使用新的证据目录名。命令的真实退出码对应所跑场景，`verification.json` 包含每项实测断言、业务路径计数和错误类别。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/resize_flow.py BUNDLE resize-flow-own-run ENGINE SCENARIO
```
