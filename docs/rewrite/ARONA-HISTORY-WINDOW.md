# 阿罗娜长会话分段阅读

符合条件的长会话首次打开最近 16 轮。页脚显示绝对轮号和总数。滚到当前已载入记录的顶部、点击“更早”或输入轮次都能继续阅读。向前加载时保留在读位置。浏览器最多保留相邻 96 轮和末段；离开对话会取消请求并释放这两处快照。

| 操作 | 读取和恢复方式 |
|---|---|
| 打开、已读、改名 | 支持新路径时读取窗口，旧服务走原完整详情。读回仅确认实际进入视野的最新回复。改名和置顶使用服务器确认的字段；它们和已读都保留历史代次。 |
| 较早历史、锚点和并行编辑 | 同一代次内合并相邻页。收到 409 时先读当前代次，再恢复需要的范围。临时故障保留已读内容，显示重试；401、403 或已确认找不到时清除本页内容。 |
| 草稿附件、历史图片与执行 | 变更附件后复核末段及其代次。从历史轮打开或下载文件仍经过原附件授权。涉及完整历史的授权、压缩、执行和复核用完整详情。短会话、有待办的会话和运行中会话一开始就使用完整数据。 |
| 分支、新会话和轮数上限 | 上限仍是 200。达到上限后可压缩和查阅历史，或从较早的一轮分支继续。分支服务从选定轮截取原会话。压缩保留原始轮次，也保留轮数上限。 |
| 导出与打印 | JSON、Markdown、ZIP 和 PDF 使用原导出路径。打印会为本次操作独立获取完整详情。查看压缩原始回执可在详情中显式读取完整记录。 |
| 服务回退 | 版本探测复用当前账号的 `/info`。宣告新路径但实际返回 404 或 405 时，读取同一会话须经过原完整详情鉴权。完整查询缓存只接收完整记录。 |

专项工具使用一次性数据库、两名合成用户及隔离 TLS 模型，关闭调度、邮件和通知。主用例包含真实附件写入后的 409、千轮全文导出、点击分支后真实发送、200 轮边界的真实压缩，以及不同账号对初次/后续窗口和旧路径的独立授权。503、回退状态和迟到响应由浏览器有界控制，其余请求由冻结 Rust 处理。测的是浏览器和隔离服务；实际供应商、手机硬件和生产网络另行验收。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=gate323
source "$L/pw-env"
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/arona_history_window.py \
  --bundle pw325aw --mode window --width 390 --evidence arona-history-window-verify-390
```

使用 `--width 1366` 检查桌面，`--mode rolled-back` 或 `--mode rolled-back-after-open` 检查两种回退时点。比较旧服务时用 `ASTERING_TEST_PROFILE=opt304` 和 `--mode legacy`。每次使用新的证据目录。目录内的 `build.json` 固定二进制、Vite 清单和测试脚本摘要，`checks.json` 记录通过步骤，`peer.json` 仅存合成模型调用计数，`checks.exit` 记录浏览器退出状态。性能采样另沿用 [长会话首读基线](CONVERSATION-SCALE.md) 的同一设备和样本口径。

## 浏览器实测

| 冻结版本与场景 | 证据与结果 |
|---|---|
| gate323 + pw325aw，Chromium 390 × 844 | `$L/arona-history-window-325b/checks.json` 和 `$L/arona-history-325b.exit`，0。初读返回 16 / 1000 轮，首包 JSON 重编码为 30,969 字节。前插锚点实测偏移 0 像素。压缩前后保留第 200 轮，成功后重载重新使用窗口。 |
| gate323 + pw325aw，Chromium 1366 × 900 | `$L/arona-history-window-325d/checks.json` 和 `$L/arona-history-325d.exit`，0。压缩前主动跳到第 150 轮，完整记录接管后及操作结束后仍能看见这一轮。每种宽度都核对一次真正的模型回复和一次真正的压缩。 |
| gate323 + pw325aw，首次窗口路径出现 404 | `$L/arona-history-window-325e/checks.json` 和 `$L/arona-history-325e.exit`，0。浏览器一次窗口尝试、一次完整详情读取，仍能阅读第一轮和末轮。404 来自浏览器拦截，完整详情由真实服务响应。 |
| gate323 + pw325aw，已打开后续页出现 405 | `$L/arona-history-window-325k/checks.json` 和 `$L/arona-history-325k.exit`，0。浏览器先成功加载末段，旧范围请求遇到注入的 405，再向真实服务读取一次完整详情。直接定位第一轮和返回末轮均通过。 |
| opt304 + pw325aw，真实旧服务 | `$L/arona-history-window-325j/checks.json` 和 `$L/arona-history-325j.exit`，0。缺少能力标记时，浏览器走一次原完整详情，全程没有窗口请求。 |
| 类型与单测 | `$L/pw325aw-type.exit`，0，Svelte 无错误和警告。`$L/pw325aw-unit2.exit`，0，四文件 19 项通过，覆盖窗口格式校验和已有插话、委派逻辑。 |

保留了较早的失败证据。`$L/arona-history-window-323a/failure.png` 是短分支收到回复后的真实刷新未加载页面文件。同一浏览器主流程在 325b、325d 没有记录资源请求失败。324a 暴露分段切到完整执行态时的滚动定位偏移，修复后复验手机末轮和桌面较早轮次。

对 323a 的冻结组合 gate323 + pw323aw3，使用[既有入口故障工具](ARONA-VIEW-RECOVERY.md)受控复现。未启用 Service Worker 时，让真正的 `receipts-C8N-96-n.js` 模块预加载连接断开一次，Chromium CDP 同时记录 `ERR_CONNECTION_RESET`，用户会话读取仍为 200，页面进入相同的局部提示。改为让直接入口 `Conversations-SVysvomQ.js` 断开一次，页面经过 GET、匿名 HEAD、GET 在原文档恢复。两组均无业务写入，`$L/arona-history-323a-view-dependency.exit` 和 `$L/arona-history-323a-view-reset.exit` 均为 0。原 323a 缺少资源级观测，具体失败文件和原因仍未确定。

性能对照可原样复用 `conversation_scale.py chromium first-read`。现有监测同时匹配原详情及其子路径，仍要求从目录点击到实际第 1000 轮进入视口只发生一次正文读取。首次点击前先打开目录，所以该口径测的是目录到正文，也包含同文档的第二次打开；冷文档直达会话的能力探测耗时需要独立测量。新端的浏览器功能验证使用调试构建 gate323，正式耗时样本用经摘要核验的发布构建。

## Firefox 与 WebKit

使用同一份 `pw325aw` 前端和冻结的 `gate324` 服务。保留对 503 的重试测试，并在两个引擎各自的真实浏览器上下文临时禁用网络。跳转第 81 轮时，一次实际浏览器请求失败，已打开的第 1000 轮仍然可读。恢复网络后，点页面里的“重试”，同一范围由真实服务返回 200，浏览器定位第 81 轮。到达相邻分页边缘时，读者仍可按原逻辑载入另一段；证据单列各范围的 `start`。

两个场景实际点击“导出 JSON”并检查本地下载文件，包含原会话第 1 至第 1000 轮。另一个合成账号请求同一会话的导出，须收到 403 或 404 且没有正文或附件名。浏览器继续走真实授权、附件变动、分支及压缩流程。网络控制来自 Playwright 浏览器上下文；物理手机、Safari 和操作系统切网另行验收。

| 引擎和视口 | 冻结包证据 |
|---|---|
| WebKit 390 × 844 | `$L/arona-history-window-324wk-a/checks.json`、`$L/arona-history-324wk-a.exit`，0。相邻页前插偏移 0 像素，断线、重试、此前一页的范围起点依次为 80、80、64。完整导出、另一个账号被拒绝、短分支真发送及第 200 轮原地压缩全部通过。 |
| Firefox 1366 × 900 | `$L/arona-history-window-324ff-c/checks.json`、`$L/arona-history-324ff-c.exit`，0。前插偏移 0 像素，范围请求同为 80、80、64。下载及跨账号访问边界通过；压缩时停留在第 150 轮，操作完成后仍可继续读这一轮。 |

首轮 Firefox `$L/arona-history-324ff-a.log` 保留计数失败。初次断线后的测试把回到第 81 轮后自动加载的前一段也算作重试。最终按目标范围独立计数，并记录全部窗口请求。中间的 `324ff-b` 等待互斥锁超时，未启动浏览器或创建实验库。

沿用上文的环境和私有实验库，设置 `ASTERING_TEST_PROFILE=gate324`，两条命令分别运行并使用新的证据名。WebKit 直接使用本机已存在的 MiniBrowser；测试进程添加其 WPE 运行时库并保留 `pw-env` 的动态库路径。

```bash
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/arona_history_window.py \
  --bundle pw325aw --engine firefox --width 1366 --evidence arona-history-window-verify-ff
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/arona_history_window.py \
  --bundle pw325aw --engine webkit --width 390 --evidence arona-history-window-verify-wk \
  --webkit-runtime "$HOME/.cache/ms-playwright/webkit-2359/minibrowser-wpe"
```

## 加载转录脚本和保留阅读位置

首次进入无最近回复的目录仅加载框架。直接访问有效会话地址时，身份就绪后并行准备转录模块。最近三条已有回复的普通目录会准备排版和转录代码，仍不读正文。[首次查看对照](CONVERSATION-SCALE.md#同一优化后端的窗口脚本与格式化复测)说明了取舍。

- `pw327d` 中重复加载第 501 轮的前一段时，有一帧显示上一条目，原节点也可能短暂移出文档。最初四次诊断只有一次完全通过。新逻辑只在相同版本、前后窗口有交集且起点变化时，让虚拟列表用原条目的键保留可见范围。在内容高度更新后再应用变化量。定位到不相邻片段、记录版本变化仍按原有目标处理。
- `pw328a` 中前插已稳定。但 Firefox 和 WebKit 的离线重试均复现程序跳至第 81 轮后立即误读第 65 轮起始的上一片段，可能让真正的目标离开视口。程序滚动后同步记录新的比较位置，随后按真实上滚方向载入。测试显式要求重试前后各请求一次起点 80，无额外请求。再先下滚后上滚一次，起点 64 恰好一次，原行仍可见。桌面测试先等历史按钮挂载，避免误把尚在加载的历史目录当作已关闭而反向操作。
- `opt324 + pw328b` 的 `arona-history-window-328h-*` 通过。Chromium 390、Firefox 1366、WebKit 390 的相邻前插分别跟踪 10、15、14 帧，原条目未卸载，帧间最大偏移全为 0。后两种引擎覆盖了真实浏览器切断网络、重接和主动滚动，三种均测了 503、记录变化的 409、完整导出、分支、压缩和另一账号拒绝。
- 在 Chromium 历史用例增加 `--transcript-lazy-regression` 可检查脚本未到时点击第 150 轮回执，释放后原目标可读且焦点正确。首访用例 `ARONA_TRANSCRIPT_LAZY_REGRESSION=1 ENGINE=chromium tools/rewrite/lab run python3 -B tools/rewrite/arona_live.py first-visit` 另设 `A3_WEB` 和空的 `ARONA_EVIDENCE`。320 的首条真实 SSE 已完成、设置转录模块返回 503，键盘重试后仅一次实际发送，后续草稿不变，英文单数正确。`arona-first-visit-327d` 退出 0。
