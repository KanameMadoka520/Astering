# 笔记录音仪与长时听写复核

对照版本为 .81。此轮采用隔离 PostgreSQL、独立的候选服务和合成文本。入口、数据格式与服务端完整契约见[个人笔记](NOTES.md)、[笔记接口复核](NOTE-CHECKS.md)和[旧版网页矩阵](UI-PARITY.csv)。有线或无线真人麦克风、手机系统中断、真实 WebView 和服务商识别质量由各自的环境验收。

## 录音与尾段

- 录音仪明确区分待机、麦克风授权、连接、收音、轮换、断网重连、等待尾段和结束。停表和熄灭声波跟随停止操作，麦克风释放后仍可收到服务端的最后一段。待机不打开麦克风或套接字。
- 旧套接字可能提交分段后丢失回执。新套接字确认连接时，回读最新原文及正文版本。停在旧页或已经选择的文字保持可用。断线前的临时字幕清空，已交给旧套接字的音频不重播。网络恢复时仍提示检查可能缺失的尾句。
- 仪表计数采用笔记的原始分段总数，恢复读取到的分段也计入。详情单独列本次收到的实时保存回执。重复回执行为由服务端幂等分段编号和浏览器输入校验共同约束。
- 录音日期按用户选择的采集时区展示，原始采集时间缺失时显示未知。同一秒内的非零区间显示毫秒，使两个端点可区分。
- 手机保持正文和原始转录分别可选。版芯有足够宽度时，原始转录可和正文并排。分区支持方向键及 Home、End。宽屏点击转录后，可直接在原始转录区继续键盘操作。
- 整理开始后可离开。确认采用期间如果正文修订已变更，返回预览并刷新正文，再以更新后的版本显式确认。

## 纸带与显示档

可展开仪表取材于 YHMX Field Terminal 的纸路和传动，在组件内独立画出滚轮、穿孔纸带、读数、刻线和定位针。纸带位移和滚轮转角按同一段实际采样时长换算，只在精细和常规动态显示条件下推进。目录插画仍沿用单独署名的原有 WebP，见[美术来源](NOTES.md#记录仪美术来源)。

显示档是本机外观偏好。精细档显示真实采样历史与双滚轮。节能档停用传动和历史绘制，保留输入电平。静态档保留刻线、纯静态纸带和每秒一次的输入读数。自动档按流量偏好、硬件能力和视口决定效果，系统减少动态优先于本机选项。折叠时销毁细节图形，切到正文时停彩饰计算。无录音时没有持续运行的图形计时器，仪表无需下载 WebGL、字体或模型。

## 本机复跑

[隔离启动器](../../tools/rewrite/notebook.py)为每次运行复制一份新的合成数据库。运行后清理临时服务及库，截图和日志留在实验室。浏览器测试脚本只允许本机服务地址，识别端使用合成协议替身。组织离开／回来专项使用界面作业替身，服务端真实短流程使用独立 Rust 测试进程。

```sh
export ASTERING_TEST_PROFILE=gate116
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3
cd web
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 pnpm build --outDir "$ASTERING_LAB_DIR/board/bundles/notebook-local"
cd ..
for suite in clock recorder identity workflows; do
  flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/notebook.py notebook-local "notebook-local-$suite" chromium "$suite"
done
for group in portable wide; do
  flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/notebook.py notebook-local "notebook-local-$group" chromium layouts --layout-group "$group"
done
for engine in firefox webkit; do
  flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/notebook.py notebook-local "notebook-local-$engine" "$engine" layouts
done
```

短流程可用现有 gate116 库测试程序后缀 `--ignored --nocapture notes_browser_journey`，详见[浏览器到候选后端](NOTES.md#真实浏览器到候选后端的录音整理与确认)。各项回归的源码在[录音](../../web/tests/notebook-recorder.mjs)、[工作流](../../web/tests/notebook-workflows.mjs)和[布局](../../web/tests/notebook-layouts.mjs)。

### 分项证据

| 证据                                                                     | 结果                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notebook-clock-b.log`                                                   | 临时 .81 与 gate116 使用相同合成时间。旧分段保持采集时刻未知，导入后采集时刻为 `2026-11-09T07:08:10.123Z`，正文显示 `15:08:10`，笔记偏移为 3000–5000 毫秒，重复导入只写一次。                                                                                             |
| `notebook-baseline-b/` 与同名日志                                        | 3.0 修复前构建在 390×844 实际复现。原话已提交但回执丢失，重连后仍是零段，临时字幕仍显示。                                                                                                                                                                                 |
| `notebook-recorder-b/` 与同名日志                                        | 第一轮修复在 390×844 Chromium 正常回读已提交的尾句。实际 AudioWorklet 发送 1,022,456 字节 PCM，连续采样跨越 30 秒夹具轮换边界。四个合法分段各保存一次，连接撤销停止上行，音频没有作为附件上传。                                                                           |
| `notebook-workflows-c/` 与同名日志                                       | Chromium 在 320、390、1366 像素复核亚秒区间、未确认保存后的相同分段编号、导入后正文冲突、手动保留草稿、并排编辑、未发送移交与其他账户拒绝。整理界面使用确定性的进度／预览夹具。离开后重新打开，复核共享模型显式选取、一次成功采用、修订冲突回读和删除整理记录后正文保持。 |
| `notebook-real-rust-a/` 与同名日志                                       | gate116 在独立 PostgreSQL schema 启动实际 WebSocket、提交原始分段及整理作业。1366、390、320 像素发送 78,392、71,332、69,754 字节。各宽度一次正文采用，先确认后写入，页面未重新加载。语音识别及模型响应来自进程内夹具。                                                    |
| `notebook-account-origin-check.log`                                      | 临时服务以随机端口监听。记住账号接口在错误来源返回 403，匹配来源返回 200。专项浏览器启动器为候选服务设置实测监听来源。                                                                                                                                                    |
| `notebook-recorder-d/`、`notebook-identity-a/` 与同名日志                | D 轮 390 像素长录音使用六条连接并发送 1,017,962 字节 PCM。静音八秒以上仍持续送样，回读期间的选段保持，点停止后追加的尾句只保存一次。切换笔记可取消，确认后释放麦克风和旧连接。使用真实账号切换入口得到 HTTP 200，另一合成账号打开原笔记时没有正文、转录或麦克风请求。     |
| `notebook-recorder120/` 与同名日志                                       | 390 像素复核修复后的英文单段提示、重连和收尾。Chromium 经六条连接发送 1,022,420 字节 PCM，未重复插入。                                                                                                                                                                    |
| `notebook-workflows-d/` 与同名日志                                       | 在 C 轮工作流上补验下载的 Markdown 正文与真实内部笔记链接。阿罗娜只打开一条未发送草稿。                                                                                                                                                                                   |
| `notebook-layouts-portable/`、`notebook-layouts-wide/` 与同名日志        | Chromium 在 320、390、768、1366、2048 像素验证亮色、暗色、星夜、模拟 2G、减少动态和精细、节能、静态档。每档独立观察 2300 毫秒，均为零动画回调、零仪表 DOM 变化、零运行中动画、零麦克风申请、零语音连接。CDP 页面任务累计分别为 8.37、9.09、15.17、7.02、6.75 毫秒。       |
| `notebook-layouts-compatibility/`、`notebook-layouts-webkit/` 与同名日志 | Firefox 和 WebKit 各在 320、390、1366 像素通过同样的空闲与横向溢出检查。浏览器测试逐档分组，新开临时服务以遵守登录限流。                                                                                                                                                  |

修复前构建清单摘要为 `eed095bbb11d73f9feeb4a06fa89b3a8c19fc49c37c427f17fa23af4d1eab68d`。首次录音修复的清单摘要为 `8b14fd35e5b8226d8a39e2d248e472103d3c387a050673592c4d26eeee835d80`。C 轮工作流与 Rust 短流程使用清单 `d4d68ecfac56e71dca85a170db2d35ff143bb4575c61f0e725459db3e4e45031`。D 轮候选构建使用清单 `d7f721ff064b9bcda8cc83b052e12356d81c7a97951afa5b8255c59bd4e640e5`。清单、退出状态及前后截图保存在 `/opt/astering/worklogs/a3`。

| 旧版矩阵 | 可复验证据                                                                                                                                                                                                                     | 本轮边界                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| E059     | `notebook-clock-b` 双版验证旧分段时间未知、采集时区、导入时间戳和幂等追加。候选 `notebook-workflows-d` 验证亚秒和正文冲突                                                                                                      | 采集源的硬件时钟漂移未测                                          |
| E060     | `notebook-parity-capture-fix1` 双版验证静音、断线、自动入正文与跨账号拒绝。`notebook-parity-capture-tail-a` 追加验证点击停止后、服务端确认结束前收到的末句。`notebook-parity-catchup-fix1` 验证尾页慢响应与新回执交错。`notebook-parity-diagnostics-final` 双版核对取消授权等待、低电平、识别等待和诊断脱敏 | 合成 PCM 和本机协议替身。真实设备中断、WebView 和外部识别服务未测 |
| E061     | `notebook-parity-append-fix1` 双版验证选段入正文、并发编辑及跨账号拒绝。`notebook-parity-handoff-final` 验证 Markdown、未发送的草稿和桌面定位。`notebook-parity-pages-selected-b` 双版验证两设备、103 段翻页与失败恢复，第二页选中的三段进入草稿预览、追加与实际保存。`notebook-parity-clock-zones-b` 验证回拨时同名时间、时区切换及带时间的正文保存 | 物理设备及屏幕阅读器未测 |
| E062     | `notebook-parity-jobs-f` 双版验证双账户长作业、离页、越权拒绝、修订冲突和重新确认。`notebook-parity-shared-job-final` 核对共享模型与撤权。`notebook-parity-apply-receipt-b` 验证实际采用后丢失回执及明确重试。`notebook-parity-transcript-job-b` 证实整份原文跨页有序整理，启动后新段另留在原文 | 模型为隔离的本地 TLS SSE 夹具。模型质量和其他断线组合未测 |

### 双版原文与整理联测

.81 与 gate138 分别启动于独立的合成库。Chromium 在 390 逻辑像素通过真实 AudioWorklet 发送 8.5 秒以上的静音 PCM。套接字替身控制断线与回执时序，原始分段、正文和账号权限均由各版实际 HTTP 服务处理。两版恢复后的录音编号、起始时刻和下一段偏移一致，保持相同的自动入正文设置。旧版重连时仍显示断线前的临时字幕，收到后续回执后提示手动刷新。3.0 重连后清除已失效的临时字幕并自动读回首段。两句合成文本各有一个原文分段和一个带采集时间的正文副本，原有正文保留。截图见 `notebook-parity-capture-fix1/{legacy,candidate}/01-connected-after-silence.png`。

候选旧构建 `pw159` 复现了重连后的尾页请求只读到第一段、第二段回执先到而其文字仍不可见的情况。现在已读到更长的尾页时保留该页，发现分段数量落后于回执时复用当前读取并补一次尾页读取。常规连续回执直接推进列表。复验在同样的请求时序下显示两段，最多发起两次恢复读取。候选修复前日志为 `notebook-parity-catchup-baseline.log`，修复后为 `notebook-parity-catchup-fix1.log`，截图为 `candidate/06-both-receipts-after-stale-read.png`。

追加的 .81 和 gate193 实验在 390 像素保持同一个录音编号，静音至少 8.5 秒后断开套接字并继续。前两句在录制中写入，第三句在浏览器发送 Stop 后由实际 HTTP 服务保存，套接字替身先送分段回执，再发送 Done。结束前能看见第三句，刷新后三句原文与带采集时间的正文副本各只出现一次，合成音频没有作为附件上传。麦克风轨道结束，另一账号读取笔记、原文或该偏好均受限。见 `notebook-parity-capture-tail-a.log` 和 `notebook-parity-capture-tail-a/{legacy,candidate}/02-tail-after-stop-before-done.png`。

原文分页使用真实的两台合成会话。一台在 320 像素选中最新页，另一台以同一账号保存第 103 段后立即读到它。第一台选区保持，主动回到最新后显示新的末句。第一历史页有 100 段，第二页有 3 段且边界无重复。模拟第二页 503 时，旧版可以退回第一页，原候选「上一页」已启用却无法操作。修复后按已保存游标回退，保留单独重试第二页的入口，翻页清除页内选择。浏览、回退和只读重试零写入，正文保持原样，其他账号的原文游标返回 404。见 `notebook-parity-pages-a.log`、`notebook-parity-pages-b.log` 和两次证据中的 `320-second-page-{outage,recovered}.png`。

`notebook-parity-pages-selected-b` 在隔离的 .81 与 gate193 上继续操作 320 像素的第二页。点全选后，交接草稿预览和正文编辑器逐字只含选中的 101–103 三句，保留原正文。关闭交接、选段和追加到编辑器阶段零写入，点保存后各版产生一个 PUT 和一个新修订。独立读取精确匹配编辑器，整个流程零聊天提交。A 轮旧版通过，候选浏览器断言误把「关闭」写成「取消」，整体退出 1。B 双版都通过并退出 0。日志 `notebook-pages-selected-{a,b}.log`，双版截图 `notebook-parity-pages-selected-b/{legacy,candidate}/320-{only-second-page-in-chat-draft,saved-only-second-page}.png`。

W005 / E061 的 `notebook-parity-clock-zones-b` 在 320 像素的 .81 和 gate193 各导入两个保留上海采集时区的原始时刻。按纽约账户偏好显示时，两条都为 01:30，但分别标明 GMT−4 和 GMT−5，机器可读时间分别为 05:30Z 和 06:30Z。旧分段保持采集时间未知，仅保留相对偏移。两版选段后，草稿引用和加入正文的三行保留同样的时间与原文，关闭草稿和加入正文编辑器时零写入，点击保存才有一次 PUT。改成 UTC 后，原始转录显示 05:30、06:30，已保存正文没有重写。时区偏好由隔离 API 设置，原始行、引用、正文编辑和保存均用浏览器操作。`notebook-parity-clock-zones-a.log` 旧版通过，初版断言误把候选阿罗娜草稿的说明文字当作正文。B 对照实际引用行，两版退出 0，截图见 `notebook-parity-clock-zones-b/{legacy,candidate}/320-clock-*.png`。

正文对照先选中已存在的分段，由用户显式追加到文章，再测试两标签页的正文修订冲突。两版都保留未保存草稿，比较弹窗显示服务器正文，经明确选择再采用服务器版本。候选的手工输入另注入一次保存成功后的断线，界面保留同一个分段编号重试，最终保留一份原文和一份正文副本。见 `notebook-parity-append-fix1/{legacy,candidate}/07-compare-before-replacing-draft.png` 和候选 `08-manual-segment-after-lost-response.png`。

整理走内部网络中的本地 HTTPS 流式服务。独立的请求和预览均使用各自账号的合成资料。每人有五次模型请求，最大输入 5848 字节，均开启流式响应并且没有传入工具。两人离开后保持后台任务。跨账号读取、新建、停止、采用全部拒绝。确认期间另一标签保存正文会触发修订冲突，原文和预览保留，重新确认才追加。截图包含 390 像素运行中、1440 像素预览、修订冲突和候选换号后的拒绝。每版的 `provider.txt` 只记录合成作业标记和输入字节数。

### 麦克风、Markdown 草稿与共享模型复验

- E060 `notebook-parity-diagnostics-final` 在 390 像素取消等待授权后放行系统输入，双方都释放了迟到的音轨，零录音套接字。320 像素以中文验证低电平提示，1440 像素以英文验证收到真实 PCM 音频仍无字幕时的识别等待提示，送达临时字幕后提示清除。双方能查看状态码、请求编号和服务端字节数。注入的合成服务商原文只出现在 .81 的文档中，候选未写入页面。服务端回读确认正文未改、分段数为零。截图包括 `390-pending-cancelled.png`、`320-silent-warning.png`、`1440-tone-provider-error.png`。
- E061 `notebook-parity-handoff-final` 双版均通过 320 像素中文及 1440 像素英文。实际下载的 Markdown 文件字节与原标题、换行和正文完全一致。桌面切换原文后焦点落在原文区域，小屏可从原文回到正文。选段进入草稿后保留时间范围、原文和笔记链接，零消息提交，原笔记修订与分段不变。候选建立一条无附加工具授权的对话记录，原话未进入 URL 或浏览器存储。证据包括 `320-downloaded.md`、`1440-transcript-focused.png` 和 `320-unsent-arona-draft.png`。
- E062 `notebook-parity-shared-job-final` 双版使用真实模型分享记录和内部 HTTPS SSE。受领账号只在主动选择共享模型后发起一次整理，离开后继续。模型提供者不能读取或停止受领账号的作业。每版五次模型请求，最大输入 5848 字节，不传工具。预览采用前原正文不变，采用后新增一份整理内容。整理占用只计入受领账号，删除预览后占用回到初值，正文和原转录保持。撤权后选项消失，旧共享编号无法新建作业。仅本轮合成服务为本机指定的 TLS 连接显式允许共享。截图含 `390-shared-model-waits-for-selection.png`、`390-shared-model-tls-preview.png` 和 `390-shared-model-revoked.png`。

交接首轮在 .81 的桌面创建与候选手机对话打开时分别超时。两种视口改用不同合成账号，并增加失败时的导航与请求记录后，原构建的两轮双版复验均通过。三个最终流程的 `.exit` 均为 0，截图和下载文件分别保存在 `$ASTERING_LAB_DIR/notebook-parity-{diagnostics,handoff,shared-job}-final`。

W005 / E061 的 `notebook-parity-editing-before` 在 320 像素触屏录下候选空白正文仍提示 Ctrl / ⌘ + S。`notebook-parity-editing-a` 用 .81 和 gate138 的独立合成账户，在 320 中文、390 英文触屏实际点按顶部保存，两版都写入一次并精确读回 Markdown。3.0 按主要输入方式提供双语点按提示，1440 英文桌面仍提示键盘快捷键。双版桌面复验从真正的并发修订打开比较界面，保留本机草稿时服务端正文不变，再按 Ctrl+S 才写入，重载后读回原稿。两版各有一次冲突请求和一次明确保存。`notebook-parity-editing-a.exit` 为 0，日志为 `site-notes-final-a.log`，截图包括 `320-empty-article.png`、`390-empty-article.png`、`1440-empty-article.png` 和 `1440-explicit-draft-choice.png`。触屏使用 Chromium 输入模拟。

W005 / E062 的 `notebook-parity-checkpoint-d` 在 390 像素以本地 HTTPS SSE 响应完成一个真实检查点，再暂缓后续模型请求。两版一次停止后都保留作业编号、已完成步数和处理字节。离开后重新进入，用户明确选择继续，从同一检查点开始新尝试。模型收到六个请求，服务端完成五步，只有未完成的请求重发。完成后出现预览，正文修订、原话和分段都未改变。候选补齐检查点说明与英文单数步数。早期复验分别遇到一次旧版入口未出现、一次候选全页离返显示登录、一次断言判错换行。候选最终由笔记目录组件实际站内离返。最终退出码 0，日志 `notebook-library-d.log`。两版可查看 `04-cancelled-checkpoint.png`、`05-resumed-checkpoint.png` 和 `06-resumed-preview.png`。本轮没有使用外部服务商或硬件。

W005 / E062 的 `notebook-parity-apply-receipt-b` 在 390 像素使用 .81 和 gate193 的本地 TLS 流式整理。两版真实追加返回 201，浏览器夹具丢弃该响应。旧版显示错误，重载后读回正文。候选通过一次正文读取核对内容与修订，确认追加已落盘后回到更新后的编辑器。另在候选阻断一次替换请求并返回 503，用户看到需先核对正文的提示，原确认按钮关闭且正文保持不变。用户返回并核对正文后重新打开整理，明确执行替换，只新增一个修订，原转录仍完整。追加丢回执和替换故障均未自动重发。`notebook-apply-receipt-a.log` 旧版通过，首次导航遇到 `ERR_NETWORK_CHANGED` 后安全重试，原候选确认框停留导致合计退出 1。`notebook-apply-receipt-b.log` 两版均通过，退出 0。截图 `notebook-parity-apply-receipt-b/{legacy,candidate}/390-article-verified-after-lost-apply-response.png` 和候选 `390-unknown-apply-review-required.png`。两版的合成模型各处理五步，证据文件只保存标记及字节数。

W005 / E062 的 `notebook-parity-transcript-job-b` 使用 320 像素的 .81 与 gate193，默认打开的尾页从第六段开始。用户选择整份原始转录，服务端记录启动时的第 105 段。另一设备在作业运行时提交第 106 段，随后用户离开笔记。两版的内部 TLS 模型各收到六次流式请求，最多 5875 字节，合成标记按次序覆盖原来的 105 段。第 106 段未送入本次整理，应用后通过独立设备的游标调用读回原文。返回后显示结果预览，候选也显示整理截至哪个分段。真实正文读取显示预览前修订不变，点确认后才追加一次并增加一个修订，原文仍为 106 段。`notebook-parity-transcript-job-b.log` 与 `.exit` 记录双版结果。截图见同名目录 `{legacy,candidate}/320-{tail-excludes-first-transcript-page,active-job-for-full-transcript,multipage-transcript-preview-after-return}.png`。`provider.txt` 只包含合成标记、输入字节与段号。

两项复验使用构建 `notebook-clock-zones-a`，该构建的全量类型检查为 0 错误、0 警告。日志 `notebook-clock-zones-a-build.log`。

```sh
export ASTERING_TEST_PROFILE=gate193
for suite in clock-zones transcript-job; do
  flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/notebook_parity.py notebook-clock-zones-a "notebook-parity-$suite-local" "$suite"
done
```

以 gate138 为例，构建后在一个空证据目录下复跑。以下构建名与诊断、草稿交接和共享模型的正式复验相同。[双版驱动](../../tools/rewrite/notebook_parity.py) · [浏览器断言](../../web/tests/notebook-parity.mjs) · [本地模型夹具](../../tools/rewrite/notebook/organization_peer.py)

```sh
export ASTERING_TEST_PROFILE=gate138
bundle=compass-flow-exports-team-web
for suite in capture append jobs diagnostics handoff shared-job; do
  flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/notebook_parity.py "$bundle" "notebook-parity-$suite-local" "$suite"
done
for suite in editing checkpoint; do
  flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/notebook_parity.py personal-space-c "notebook-parity-$suite-local" "$suite"
done
flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/notebook_parity.py "$bundle" notebook-parity-catchup-local catchup --version candidate
```

### 创建和正文保存的离线回执

W004 的 `notebook-parity-create-receipt-before` 在 320 像素 Chromium 用真实 .81 和 gate193 的旧候选 Web 复现相同问题。创建实际成功返回 201，浏览器丢弃该响应。点一次重试后，两版各生成两个 ID 和两条同标题的库记录。旧候选基线退出 1。`notebook-parity-create-receipt-a` 使用构建 `notes-receipts-a` 和独立、已应用 0009 的 gate220 数据库。候选第一次与重试各收到 201，按同一提交键返回同一 ID，目录精确读到一条记录，另一合成账号无法读取对应笔记或转录。显式重试限首次提交后的十分钟。测试用浏览器时钟推进十一分钟，点击后只有查目录入口，零新建请求。另一设备编辑已创建的笔记后，再次使用相同键返回 409，显示查目录入口，无重复写入。修改标题需明确选择另建；后续新弹窗允许正常创建同名笔记。首次操作键没有出现在位置栏或浏览器存储。`.81` 保持原数据库与原行为。双版最终退出 0，截图包括 `320-create-committed-response-lost.png`、`320-create-resolved-after-explicit-retry.png` 及候选 `320-create-{changed-title-explicit-choice,retry-expired-check-library,conflict-reloads-private-library}.png`。

W005 的 `notebook-parity-article-receipt-a` 用 .81 和 gate193 在 320 像素复核三个正文写入结果。写入已落盘时，.81 回读并要求比较，候选在明确重试后回读、确认相同正文并标为已保存，两版都只有一个 PUT。请求在提交前被拒绝时，候选又遇到读取 503，仍保留编辑器草稿且未再写；下一次明确点击依次读、写，保存版本加一。另一设备已改正文时，两版都显示可比较的服务端版本并保留本机草稿，浏览器没有发第二次 PUT。双版退出 0，证据为同名目录下的 `{legacy,candidate}/320-article-{committed,blocked,superseded}-{unconfirmed,resolved}.png` 与日志。首次基线程序误把 .81 的立即比较当作仍可直接保存，随后读取修订的断言已分版；旧候选复现再次 PUT 后进入修订冲突。

```sh
export ASTERING_TEST_PROFILE=gate220
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/notebook_parity.py notes-receipts-a notebook-parity-create-receipt-local \
  create-receipt --migrate-creation-receipts
export ASTERING_TEST_PROFILE=gate193
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/notebook_parity.py notes-receipts-a notebook-parity-article-receipt-local article-receipt
```

`notes-receipts-b` 在独立 gate221 复验限流和超时，类型检查为 0 错误 0 警告。W004 补验实际 201 已写入后浏览器丢回执，第一次明确重试收到模拟网关 429，再点一次由服务器返回 201，三个请求的提交键相同，目录仍只有一个 ID。`notebook-parity-create-receipt-b` 退出 0，截图 `candidate/320-create-still-unconfirmed-after-rate-limit.png` 保留核对目录和重试两个操作。E061 正文从实际保存 200 改为丢回执并向浏览器返回非 JSON 408，两版均只发出一个 PUT。候选再次点保存先读一次正文，内容及修订匹配后显示已保存。证据为 `notebook-parity-article-receipt-b.log`、`.exit`（0）及双版 `320-article-gateway-{unconfirmed,resolved}.png`。新版复跑将前述构建名改成 `notes-receipts-b`，候选 `ASTERING_TEST_PROFILE=gate221`，两项均带上 `--migrate-creation-receipts`，只迁移实验库。

### 默认原话、跨重载偏好与短屏

`notebook-parity-recording-prefs-c` 在 .81 和 gate221 核对原 E060 的 1440 英文与 320 中文路径。浏览器实际发送 16 kHz DashScope 和 24 kHz OpenAI 夹具的 PCM；切换后能读到另一个连接的相应识别地址，重载恢复账户默认连接。两版各在录音中读到第一段，停止时再收到第二段；原文写到隔离服务，正文和修订无变化。应用在录音期间零正文 GET/PUT、零附件上传。后台与常亮偏好开启和关闭均写到服务端并经浏览器重载验明，后续没有自动申请麦克风。320 录音中点回正文，使用录音状态入口回原文并实际停止。新版在转录分区显示状态标记并提供可访问说明。合成音源与语音协议只在本机，真实设备的常亮锁、后台策略和服务商识别另行验收。

B 轮两版录音路径均通过，旧版第三次登录限流，候选追加的 E061.04 键盘关闭时焦点回位失败，整组退出 1。C 复用合成账号的同一手机上下文，旧版通过 E061.04；候选以键盘实际打开后按 Esc 仍把焦点丢到页面，合计退出 1。C 首次旧版有一次容器网络变化，安全重读后继续，无重复写入。

`notebook-parity-recording-prefs-d.log` 在 `pw222` 的四条 E060 路径通过，录音中的每个原文首段和停止后的第二段各仅一条，录中正文请求均为零。该轮末尾另外验证 E061.04，320 候选已通过 Enter 打开后用 Esc 或取消删除返回操作按钮，1120 原文区已获焦点。附带布局旧断言误用候选未设置的标题，整体退出 1。由于旧版和新版录音主路径已有完整记录，后续只复验独立 `article-viewport`。

E061.04 的 `notebook-parity-article-viewport-g` 双版均通过，退出 0。320×640 默认可见至少 27% 的编辑框。候选按向左进入只读预览、按 Home 回正文编辑，More actions 从 Esc 关闭与取消删除都恢复原按钮焦点，全程零写入。1120 实测版芯 717 像素，旧候选早期把正文隐藏，F 轮将双栏阈值降到 720 像素仍未出现正文。G 在版芯 704 像素即可并排，本场实测正文宽 386、原文宽 330，两栏不横溢、录音按钮可见且可用，转录区焦点与正文均保留。使用同一份本机语音连接夹具，无音频上行。两版截图为 `320x640-article-first-viewport.png` 及 `1120-recording-in-reach-while-article-kept.png`。G 使用正式本机构建 `notes-article-viewport-g`，编译退出 0。

```sh
export ASTERING_TEST_PROFILE=gate221
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/notebook_parity.py pw222 notebook-parity-recording-prefs-local \
  recording-prefs --migrate-creation-receipts
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/notebook_parity.py notes-article-viewport-g notebook-parity-article-viewport-local \
  article-viewport --migrate-creation-receipts
```
