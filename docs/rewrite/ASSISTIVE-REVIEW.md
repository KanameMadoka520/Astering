# 阿罗娜、笔记、语音控制与自动化独立交付审阅

2026-12-29。按执行书 §12–14，对照 `.81` 的用例、当前入口、[界面矩阵](UI-PARITY.csv)、[状态记录](STATUS.md)、[手机切换](CUTOVER-MOBILE.md)及本机合成验收。矩阵将以下条目标为「流程」。这里另查弱网、静态和跨页工作是否有操作证据。本轮只核对源码、已有验收和具名退出码。

| 入口与矩阵 | 已实测 | 仍需核对 |
| --- | --- | --- |
| [阿罗娜全页 `/ai` 与浮窗](../../web/src/shell/pages.ts)，W003、E016、E063–065、E134–135 | `opt291 + pw294z` 的 `arona-board-video-review-b` 在 Chromium 1366／390／320 完成真实审批、局部更新及撤权反馈。三宽都保留滚动位置和未发稿，成功后只读一次当前看板集合。`voice-account-isolation-{d,e}` 在同一文档换号，确认旧 ASR、SSE、朗读和草稿不进入 B。`gate290 + arona-view290-web1` 核对单次分片断线、503、真实 404、续期 401、保留草稿的手工恢复和真实 Service Worker。1,000 轮旧历史做过静态阅读；真实第 200 轮另验双标签未读、503 重试、阅读锚点和草稿。见 [局部更新](ARONA-BOARD-VIDEO.md)、[换号隔离](VOICE-ACCOUNT-ISOLATION.md)、[页面恢复](ARONA-VIEW-RECOVERY.md)、[长会话运行](ARONA-SCALE-LIVE.md)。 | `arona-view290-wkonline1.exit=1`。隔离 WebKit 复网后仍报告离线，多个依赖同时失败；联网指示正确的子组通过。尚缺能观察真实在线变化的冻结候选复验。旧 `pw275m` 的 390 弱网点击最近对话到富文本可读由 1,003 降至 532 ms，是两次均值；无当前冻结版热切换 P95。明确保留原版差异：3.0 重载只恢复服务端已接收插话，未确认指令限本页内存。见 [入口测量](ARONA-ENTRY.md)、[插话](ARONA-LIVE.md#插话回执丢失和同编号核验)。 |
| [笔记目录和详情 `/notes`、`/notes/:noteId`](../../web/src/notes/Notes.svelte)，W004–005、E059–062 | `notebook-sync-{e,f}` 的 390 Chromium 实际回访同一文档，聚焦和复网各只补读一次目录；还覆盖另一标签先提交后保留本机草稿。`gate263 + notebook-instrument-d-web` 在 390／1366 验证仪表裁切、减少动态和设置回焦；前后台事件模拟时 PCM 继续，装饰停止。`gate277 + pw275` 的 `cutover-mobile-voice-b` 在实停 Rust 后仅补传空窗的新音频，已确认段原样保留，旧 `.81` 真回读两段，未确认尾句提示检查。见 [笔记同步](NOTEBOOK-SYNC.md)、[录音仪](NOTES-INSTRUMENT.md)、[手机换版](CUTOVER-MOBILE.md)。 | 上述对照覆盖普通切页、并发草稿和单独服务重启；在当前冻结包下，尚缺 320／390 弱网点击停止、尾段待确认时经正常入口往返，核对原笔记的录音状态、实际保存段和正文各一次。录音跨到 Go 后保持同一活动连接也尚无证据。 |
| [全站语控](../../web/src/shell/Shell.svelte)及 [语控面板](../../web/src/speech/Control.svelte)，W006、E054–057 | `.81` 与 `gate245` 的 `dual-paths253a-chromium` 从同一手机文档实际操作 21 条指令。`vcontrol258pin{b,d,e}` 在 `gate245 + pw258` 三引擎验证独立识别源、手动选择与共享授权；`v-early-260b/261wk/261ffB` 检查同页切换、停止前保持原页、旧连接释放。`gate270 + motion-reading-c` 的 `motion-reading-final` 检查 390／1366 动态切换系统偏好，保持手动模式、零面板入场动画及强制色状态。见 [语音复核](VOICE.md)、[强制颜色和动效](MOTION-READING.md)。 | 实际站内音频路径与授权已由合成 PCM 和私网协议对端验证。最新候选仍缺含真实断续网络的全局语控两次导航，尤其是第一个命令目标尚在加载时第二个命令／手动切页、取消后焦点、复网后的本地状态和连接次数。真实识别准确率与设备行为另列。 |
| [自动化目录、详情 `/automations/:id?`](../../web/src/automations/Automations.svelte)，W050、E136–137 | `gate74 + automation-ux-web` 三引擎 1440／390／320 覆盖排期、暂停、409 保留编辑及同页重试。`gate270 + notice-journey270-final-web` 在 320 Chromium、390 WebKit 由真实通知打开计划和回执，GET 中断后重试，旧计划 404 后目录正确复核。`opt291 + pw299a` 恢复丢 201 后的跨页重试。`gate304 + pw304v` 验证请求未入站与计划改版的组合。见 [计划操作](AUTOMATION-UX.md)、[通知入口](NOTIFICATION-JOURNEY.md)和下节。 | `pw294z` 在跨页返回时丢未确认提示，用户再次点「立即运行」会创建第二条运行；基线与修复对照已留证。320 弱网和 WebKit 下的改版对照、首个可读状态与静态降级仍待同一冻结候选实测。 |
| 四入口的性能、静态与发布，§12–14 | `opt278 + pw278/pw278u` 有交错测量、单次弱网与保草稿断言，目标为日历、网盘、项目时间线。`pw275` 初始脚本静态图 gzip 6 为 255,343 B。`opt158 + pw185` 实测三引擎启动脚本、样式失败和禁用脚本提示。离线画册有笔记录音、语控、阿罗娜、自动化编辑图。`package289host1` 完成隔离交接和回退。见 [弱网切换](WEAK-NAVIGATION.md)、[版面画册](VISUAL.md)、[交接记录](HANDOVER.md)。 | 所查证据未给出同一冻结候选上这四个入口的热切换有效内容 P95 ≤ 150 ms、本地反馈 P95 ≤ 100 ms，以及主线程约 10 ms/帧的组合结果。分配 320／390 与桌面冷／热缓存、实际掉线和静态选项，分别记录内容、请求和帧。禁用脚本的启动说明、减少动态的业务页面和可离线查看的画册各有不同用途。隔离交接覆盖有限组合，不能据此签收现场切换。 |

## 下一步的实测优先级

1. **技术验收，补窄屏 WebKit 和现场网络切换。** 以下已核对请求未入站、丢回执与改版的顺序。下一组可在 320 弱网和 WebKit 验证原未确认提示、历史入口及焦点，继续用真实历史行数和原请求标识核对每次运行。
2. **技术验收，共用一套真实弱网旅程。** 先确认 WebKit 隔离网中的在线事件可靠，再分别测首个入口和间接依赖断开。原页保留未发稿和活动工作，通过恢复入口继续。从笔记尾段回读到语控二次导航、自动化回执与阿罗娜恢复，复用同一候选及合成账号。正常与 768 Kbit/s、180 ms RTT、手机 4 倍 CPU 降速分别采样；记录实际内容出现、键盘焦点、一项静态截图和请求计数。
3. **真实上游实测。** 有明确授权后，用专用测试账号与合成中英文录音分别验账号所选识别源、首个增量与最终句、断流、撤权和额度拒绝；丢失回执后核对上游调用次数。实际模型流、MCP、TTS、SMTP／推送只在启用且授权时分别验。现有成功记录来自独立本机协议对端和浏览器设备接口探针。见 [外部接口](PROVIDER-NATIVE.md)、[共享语音](SHARED-ASR.md)。

**Android 待验。** `gate282` 已在 JVM 和浏览器门面验证新旧录音首帧、设备继续显示实际旧端、换号隔离，本机 `android-check282.exit=0`。当前无获授权真机。设备可用后检查 WebView 系统权限、锁屏／前后台与音频焦点、网络切换后接回和本地离线录音入文，以及系统通知打开对应计划或回执。合成触屏、Java 单测和浏览器桥接结果不等同于这些设备实测。见 [Android](ANDROID-DEVICE.md)、[连接版本](SHARED-ASR.md#android-联机录音和重新接回)。

## 自动化手动回执跨页实测

`opt291 + pw294z` 在 1366 Chromium 直达真实计划。同一文档内使用侧栏进入笔记、浏览器返回原计划。第一次 POST 得到实际 201，浏览器探针仅丢弃交付给原页面的响应。页面立即提供「Retry same run」和未确认说明。返回后从历史能点开同一回执，只读时未发新 POST；按钮恢复为「Run now」。主动点它才发第二条带新标识的运行。另一次丢 201 后留在原页重试，两次 POST 使用同一标识，服务回同一回执。重启隔离 Rust 后再次提交首次标识，仍拿到原回执，持久账本为三条手动运行。

全部执行都在调用模型前以 `MODEL_NOT_CONFIGURED` 收尾。测试计划暂停，调度关闭，成功和失败通知均关闭，实际为零通知、零会话、零工具调用。此项证明浏览器离页会丢失核对语境、同页和服务端幂等仍生效；第二次运行由明确的用户点击触发。测试没有覆盖成功工具的重复副作用。

`$L/automation-receipt-nav-b.exit` 与内层 `checks.exit` 均为 0，表示复现和对照成功。该目录内 `build.json`、`result.json`、三张合成图与同名日志可复核。扩充的 `automation-receipt-nav-baseline1` 退出 0。第四条手动运行丢回执时，在同一文档切换到另一个合成账号。B 页面未继承重试入口或历史，API 读 A 历史得到 404。重启后仍可凭原请求读取原回执，A 历史四条、B 零条。首次 `automation-receipt-nav-a` 的夹具缺少必填选项，创建返回 422，未启动浏览器。

`opt291 + pw299a` 的 `automation-receipt-nav-fixed1`（Chromium 1366）和 `automation-receipt-nav-fixed390c`（Chromium 390 模拟触屏）外层及内层均退出 0。页面返回后仍显示「Retry same run」和「No confirmation. Check the history before retrying.」。重试读回原标识对应的原回执，历史仍只有一条，随即出现已受理反馈并清除未确认提示。之后按钮才恢复「Run now」，用户再次点击才出现第二个标识和回执。同页重试、账号隔离以及重启后幂等保持通过，390 换号后的页面无横向溢出。首轮手机 `fixed390a` 已实际走过手动回执步骤，换号时夹具误用了阿罗娜专属菜单选择器。`fixed390b` 等锁超时，未启动浏览器。

### 请求未送达与计划改版

`gate304 + pw304v` 的 `automation-receipt-nav-revision304a`（Chromium 1366）和 `automation-receipt-nav-revision304b`（Chromium 390 模拟触屏）外层及内层均退出 0。每个情形使用单独的合成计划，同一文档从计划切到笔记再返回。未送达的 POST 由浏览器探针在转发前直接中断，并以另一登录读取真实零条历史。改版通过同账户的另一授权登录，以实际 PUT 更新计划标题和说明。返回后仍显示原未确认文案，两次 POST 的请求标识与 `plan_revision` 完全相同。

| 首次动作和离页期间的变化 | 重试结果 | Rust 重启后的历史 |
| --- | --- | ---: |
| 未送达，计划原样 | 真实 201，首次执行使用原计划修订，清除未确认提示 | 1 |
| 未送达，另一登录改版 | 真实 409 `automation_changed`，显示核对最新计划提示，解除待确认 | 0 |
| 已提交，丢失真实 201，另一登录改版 | 真实 201，仍返回第一次的回执及原修订，清除未确认提示 | 1 |

另一个账户拿着原计划与原运行请求标识，读历史、写重试、改版均返回 404。同一文档真正切到该账户后，只有它自己的空计划历史，且没有前一账户的提示。调度关闭，两个账户都没有会话、通知或外部动作。三组截图、换号图、`build.json`、`result.json` 和真实退出码保存在同名私有目录。

## 已有命令与本机证据

在仓库根执行，`L=/opt/astering/worklogs/a3`，按原专项加载 `../tools/env.sh`、`$L/pw-env`，设置 `ASTERING_LAB_DIR="$L"`，一次只持一个浏览器锁。下列为各专项的复跑入口，证据名需新建；旧构建若已归档，保持原构建条件重建才可直接比较。

```bash
ASTERING_TEST_PROFILE=opt291 tools/rewrite/lab run python3 -Bu tools/rewrite/arona_board_video.py "$L/pw294z-web" assistive-board-repeat --smoke
ASTERING_TEST_PROFILE=opt291 tools/rewrite/lab run python3 -Bu tools/rewrite/voice_account_isolation.py "$L/pw294z-web" assistive-account-repeat --width 390
ASTERING_TEST_PROFILE=gate290 ENGINE=chromium A3_WEB="$L/arona-view290-web1" ARONA_VIEW_EXPECT=recover ARONA_VIEW_CASE=all tools/rewrite/lab run python3 -Bu tools/rewrite/arona_view_recovery.py
ASTERING_TEST_PROFILE=gate277 tools/rewrite/lab run python3 -Bu tools/rewrite/browser_cutover_mobile.py "$L/board/bundles/pw275" "$L/assistive-voice-repeat" --scenario voice
ASTERING_TEST_PROFILE=gate270 tools/rewrite/lab run python3 -Bu tools/rewrite/notice_flow.py automation "$L/notice-journey270-final-web" "$L/assistive-auto-repeat" webkit
ASTERING_TEST_PROFILE=opt291 flock "$L/interactive.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/automation_receipt_navigation.py automation-receipt-nav-repeat --expect baseline
ASTERING_TEST_PROFILE=opt291 flock "$L/interactive.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/automation_receipt_navigation.py automation-receipt-nav-fixed-repeat --expect fixed --web "$L/board/bundles/pw299a"
ASTERING_TEST_PROFILE=gate304 flock "$L/interactive.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/automation_receipt_navigation.py automation-receipt-nav-revision-repeat --expect revision
```

自动化回执三条命令均可加 `--width 390` 使用触屏分支，复跑须选用新的输出名。`--expect revision` 默认选用 `$L/board/bundles/pw304v`，启动器校验 gate304 和 pw304v 的真实构建退出码。

本轮直接核对上述具名的 `.exit`，包括 `notebook-sync-{e,f}`、`automation-ux-final-{chromium,firefox,webkit}`、`notice-journey270-final-automation-{chromium,webkit}`、`cutover-mobile-voice-b`、`motion-reading-final` 及 `opt291 + pw294z` 的两组换号和三宽录像，均为 0。WebKit 真实离线样本的退出码 1 保留。独立工作区的运行地址、账户和私网连接由各启动器临时分配。此表不改变 [交付状态](STATUS.md) 或 [原用例矩阵](UI-PARITY.csv)。

## 手动执行遇到断线和计划修改

在真实页面点击「立即运行」，切到另一页，浏览器后退，再从历史和提示中核对。使用两位合成用户、暂停的计划和没有可用模型的服务。每次执行以预期的缺少模型错误收尾。验收检查的是回执归属与次数。没有调用模型、投送通知或启动定时任务。

| 首次点击后发生的事 | 同一个请求标识重试 | 重启后执行记录数 |
| --- | --- | --- |
| 请求没有到达服务器，计划未改 | 201，执行原修订 | 1 |
| 请求没有到达服务器，同账号从另一端改了计划 | 409，提示计划已变更 | 0 |
| 服务端已接受，回执在返回途中丢失，随后同账号改了计划 | 201，取回旧修订的原始回执 | 1 |

- `automation-receipt-nav-revision352a-{chromium,firefox,webkit}-320` 在 `pw351arelease` 通过。检查窄屏消息和编号不溢出，键盘可用 Tab 及 Shift+Tab 往返，回车可展开回执，触屏能进入、重试和离开。换到另一账号无法读取原计划或历史。
- `automation-receipt-nav-revision352b-{webkit-320,firefox-390,chromium-1366}-weak` 在 `pw352c` 通过。冻结的 Rust 后端均为 `opt351`。每次独立建库、重启后按账号复核。每组 `.exit` 与 `checks.exit` 都为 0。构建摘要、截图和实际状态码分别见同名目录下的 `build.json`、PNG 和 `result.json`。
- 上述 `--expect revision` 支持 `--engine chromium|firefox|webkit` 和 `--width 320|390|1366`。加 `--weak` 时，浏览器独立网络空间到该次实验的回环服务只有一条链路，上下行各自共享 96,000 字节/秒，单向加 90 毫秒。记录的是 TCP 数据字节，不包括 IP 包头。该管道仅用于功能验证。链路复核命令为 `cd tools/rewrite && python3 -Bu -m unittest -v test_browser_bandwidth`，`bandwidth-352b` 通过 6 项。

## 2026 年 12 月 30 日 · 归档网页的六条操作路径

本次用 `349febc290dc` 的网页和 `opt351` 服务程序。每次创建合成数据库、两名用户、同一个标题的私人笔记、一段会话以及一份暂停的计划。退出后重新启动 Rust 进程，按原 ID、请求标识及文字出现次数重新核对。步骤见 `tools/rewrite/assistive_journey.py` 和 `web/tests/assistive-journey.mjs`。各次使用独立回环网络，双向分别限速 96,000 字节/秒，每方向配置 90 毫秒延迟。每组取 3 次 HTTP HEAD 的耗时中位数，下载固定的 388,148 字节样本校准吞吐。测试限制只施加到这一轮的浏览器。

| 记录名后缀 | 耗时中位数，毫秒 | 故障及检查 |
| --- | ---: | --- |
| webkit-320-renderer | 194 | 正文渲染组件不可用，先读原文再恢复排版 |
| chromium-390-preview | 193 | 笔记预览无法打开，重试可回到同一份编辑内容 |
| firefox-1366-format | 194 | Markdown 依赖报错，原文仍可阅读 |
| chromium-320-dependency | 195 | 对话消息组件取回失败，重试后继续读当前会话 |
| webkit-390-entry | 194 | 整个阿罗娜入口加载失败，主动重试进入，未擅自标记某段会话为已读 |
| firefox-390-empty-image | 197 | 消息只有不含替代文字的外链图片，显示原文入口，不请求外站图片 |

六组 `assistive-journey-352u-*` 均在资源计时缓冲已满时运行，完成后各有一次重启复核。每组在收到两次真实 201 后分别丢弃笔记和计划回执。在手机宽度下，未确认说明与操作按钮都应在可视区域。尝试退出分段表单时取消，保留输入和原编号。重试后数据库只有一个分段，正文只追加一次，计划只记录一次执行。计划缺少模型连接，执行历史应如实显示该次失败。检查记录的唯一性与执行成功是两回事。另一账号无法读取原分段或执行历史。没有真实通知或外部模型请求。

语音控制面板使用点击、焦点和键盘文字输入，先进入日历，再按完整标题回到原笔记。采集焦点、输入事件和长度，不记录真实录音。`352q` 在旧测试构建上有一次 WebKit 直接填入内容后输入框为空，缺少当时的输入事件，原因未确认。随后的 `352s` 和 `352u` 检查了输入事件和最后的实际值。原生录音、音质以及在线识别延迟不在这些试验范围内。

`automation-receipt-nav-revision352u-*` 在三种浏览器的 320 像素宽度下逐一验证上一节的三种结果。服务重启后按计划读取执行记录数，三组均为 1、0、1。`automation-run-cutover-352t` 另测新版、旧版和重回新版时的执行历史。没有以真实用户的计划做试验。

复跑时使用已准备好的隔离实验库、与运行包一致的站点和私有构建清单。以下示例只运行第一行。另五行需一并替换记录名、引擎、宽度和故障名。为每次复跑选择未使用的输出名。

```bash
export ASTERING_TEST_PROFILE=opt351
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3
. "$ASTERING_LAB_DIR/pw-env"
export GIO_EXTRA_MODULES="$ASTERING_LAB_DIR/pw-gio/unpack/usr/lib/x86_64-linux-gnu/gio/modules"
umask 077
run=assistive-journey-recheck-01-webkit-320-renderer
flock "$ASTERING_LAB_DIR/interactive.lock" tools/rewrite/lab run nice -n15 \
  python3 -Bu tools/rewrite/assistive_journey.py "$run" --engine webkit --width 320 \
  --fault renderer --bundle pw352arelease --weak --full-timing
```

页面层的检查结果见 `journey.json` 和 `browser.exit`。只有独立进程回读也通过、`checks.exit` 为 0 时才计入验收。最初三组并发命令收到终止信号，`release352-mixed`、`release352-history` 和 `release352-finalui` 都只留下部分记录。新结果分别使用 `release352-journeys`、`release352-readers` 和 `release352-verifiedui`。
