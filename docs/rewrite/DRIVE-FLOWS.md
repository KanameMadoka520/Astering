# 网盘、个人存储与材料生命周期

这轮对照 .81 和 3.0 的 E039、E066、E067、E102、E142、E175 和 W014。浏览器测试在独立临时库运行。每个版本恢复同一个合成快照，使用不同的库、文件目录和回环端口。测试现场上传 PNG 与文本原件，真实创建项目、任务、附件、评论、会话与引用。弱网测试将选定请求提交给对应版本的服务，再断开浏览器收到响应的连接。

## 交互整改

- 网盘的搜索结果、置顶与回收站共用上传入口。取消上传保留当前范围，收到成功回执后返回全部文件并清除筛选。选择文件时，正在等待提交的搜索词延至取消上传后应用，避免迟到的范围更新关掉上传对话框。
- 上传期间通过应用内浏览历史离开会要求确认。中断后先在网盘核对当前文件。行级回执区分已确认写入、结果未知和可重试的失败，重试只发送明确未上传的文件。批量操作、详情改动在写入阶段也会守卫应用内导航。
- 批量复核和回执显示期间，底部多选栏暂时隐藏并保留布局占位。列表重新读取时，对话框继续显示本批结果和被保护文件的详情入口，背景页不再显示过时的选择计数。
- 大分类索引分页展示分类。键盘关闭索引或选中分类后，焦点返回分类按钮，用户可以继续筛选。
- 个人存储的永久删除确认按单项和多项显示英文提示。窄屏将有效期和时区成组显示，确认框保留原来的复选与文字校验。
- 网盘预览和任务正文内嵌图通过同源生成 SDK 请求使用 HTTP 本地缓存。每次复用都以 `Cache-Control: private, no-cache` 与 `ETag` 重新鉴权，服务端响应以 `Authorization` 与 `Cookie` 区分身份。普通 JSON 仍使用 `no-store`。浏览器工作线程的静态白名单排除这些请求，网盘 Blob、任务会话查询与分类索引留在内存，会话切换会释放旧对象 URL。

## 复验方式

在实验环境用 [drive_flow.py](../../tools/rewrite/drive_flow.py) 和 [drive-flow.mjs](../../web/tests/drive-flow.mjs) 运行。缓存场景不拦截请求，保留 Chromium HTTP 缓存。CDP 只收集所查图片的响应状态、校验器和缓存响应头，其余场景可按断言中描述的条件注入网络错误。3.0 用页面上的“记住并切换”进入另一个合成账号，.81 使用两个合成账号正常登录获得的令牌，在同一浏览器验证切换。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/drive_flow.py \
  drive-flow-d drive-flow-cache-review chromium cache
```

| 场景 | 核验内容 |
|---|---|
| `cache` | 私人原件预览从 200 到 304、元数据 `no-store`、同一浏览器换账号后的拒绝、旧 Blob URL 释放 |
| `taskcache` | 可读成员的正文图缓存复检、撤权后同一缓存校验器被拒绝、再次进入任务时不显示材料 |
| `browser` | 320 px 视图、搜索去抖期间选文件、取消与从搜索和回收站上传、同一文档导航、中文界面、空闲无无限动画 |
| `categories` | 97 个分类、折叠与键盘返回、搜索到最后一类并显示对应文件 |
| `batch` | 两个同名原件分别回收和恢复、保留字节，61 项分页末项的结果可见，关回执后回到剩余 60 项 |
| `batchfields` | 1440 与 390 px 下批量置顶、分类、取消置顶、回收、恢复，保留文件编号、名称、原件字节及未操作字段。另核并发修订、部分成功与任务引用保护 |
| `lifecycle` | 任务读者和原件所有者权限、从引用链接直达任务、封面与附件分别移除、正文和评论保留文字、原件可下载 |
| `storage` | 320 px 折叠清单、空格选择、确认取消和确认重置、引用阻止永久删除、核实释放空间、失去回执时停止后续清理。加 `--width 390` 或 `--width 1440` 可跑对应尺寸的清理流程 |
| `storagechat` | 390 px 从个人存储删除会话、从任务正文移除图片，两次操作后任务附件和网盘原件的字节保持一致。320 px 验证中文筛选和缩略图清理方式 |
| `network` | 真实提交后模拟断线、批量与上传各写入一次、拒绝离开时继续展示回执、可重试的上传行只发送一次重试 |
| `bulknetwork` | 390 px 下选择满页 60 项，模拟限流、回执丢失和并发修订，刷新后只重选剩余两项。该场景使用 Chromium |
| `ownership` | 1440 英文与 360 中文检查详情、所有权、引用和独立账号撤权。保留真实原件字节，确认回收前重读引用 |
| `ownershipretry` | 候选另模拟通过授权引用打开任务时项目列表返回一次 503，检查只在明确点击后重读，保持原文档 |
| `surfaces` | 1440 与 360 的原详情断言，检查暗色文件名输入与面板背景逐值相同、关闭位置及空搜索恢复 |
| `referencechain` | 一个网盘原件同时成为项目背景、任务附件和私人聊天材料。验证真实账号授权撤回、累计原件字节及最后一次永久删除 |
| `uploadbatch` | 390 英文取消网盘与任务附件队列，两图一文只问一次，逐件下载核对原件 |

浏览器的 HTTP 缓存使用原生 Vary 规则。同一个应用会话从网盘到存储再返回会销毁预览组件并保留当前授权，适合测量 304。完整导航后如果会话换发授权，浏览器按新的授权重新下载并验证权限。任务场景先关闭任务正文，再在同一会话重开。

实验日志和截图位于 `$ASTERING_LAB_DIR`。日志旁的 `.exit` 记录真实退出码，场景目录按版本存放截图。

| 证据 | 结果 |
|---|---|
| `drive-flow-browser-before-candidate.log`、`drive-flow-cache-before-candidate.log` | 修复前的候选回收站没有文件控件，私人图片没有发生 304 |
| `drive-flow-browser-d`、`drive-flow-categories-d` | 双版走完筛选、上传与分类。320 px 下保留清楚的操作区。候选大索引关闭后恢复入口焦点 |
| `drive-flow-cache-d`、`drive-flow-taskcache-b` | Chromium 在两版均收到私人图像 304。带旧校验器的越权请求被拒绝 |
| `drive-flow-taskcache-headed`、`drive-flow-taskcache-foreground` | Xvfb 中分别尝试自然切换标签页和取消 CDP 焦点模拟后切换。原标签页均持续报告 `visible`，未观测到真实的前后台切换 |
| `drive-flow-taskcache-visible`、`drive-flow-storage-g` | Xvfb 派发 `visibilitychange` 后，候选仍在原页面，实际服务器返回撤权状态，正文和图片消失，旧对象 URL 无法读取。最终版的 320 px 存储清理流程已复验 |
| `drive-flow-network-d`、`drive-flow-storage-d` | 已写入但回执丢失时没有自动重放。永久删除只解除确认过的无引用项，未知回执停止后续项 |
| `drive-flow-bulknetwork-c` | .81 和 gate138 的首轮均发出 60 次回收请求且没有自动重放，57 项收到成功回执。另有一项已写入但回执断开、一项收到 HTTP 429、一项遇到并发修订。关闭报告后只重选仍在目录的失败项和已更新项。最终回收站恰有 60 个唯一文件编号，未触及第二页的文件，保留并发更新的分类和当前文档。两版各附确认、结果和复选后的截图。 |
| `drive-flow-batch-review`、`drive-flow-lifecycle-f` | 双版的同名原件拥有独立文件编号。恢复、末页回执和任务材料全程通过。任务附件重复复用仍只有一条，移除后正文和评论保留文字，原件可下载 |
| `drive-flow-batch-fields-e`、`drive-flow-batch-fields-f` | 两版的置顶、分类和回收循环在 1440/390 px 通过。另一请求并发修改文件后原名称变化、分类与置顶状态都按新修订保留，另一项正常写入。混合回收保留带任务引用的原件。候选 f 对照修订后回执，背景无旧多选计数 |
| `drive-flow-storage-390-a`、`drive-flow-storage-1440-a`、`drive-flow-storage-chat-b` | 两版在移动与桌面通过清理及字节核验。删除会话前两次确认说明保留网盘与任务图片，真删除后会话返回 404，任务图仍可解码。移除正文图并保存后，任务附件和网盘原件仍可原字节下载。320 px 中文筛选可见并能操作 |
| `drive-flow-browser-webkit-e`、`drive-flow-browser-firefox-e`、`drive-flow-storage-webkit-e`、`drive-flow-storage-firefox-e` | 3.0 在另外两个浏览器引擎走完 320 px 网盘和存储流程，永久删除结果也保持明确 |

实验中记录到 Docker 服务创建时的 `ERR_NETWORK_CHANGED`。只有初始只读导航按日志重试。变更请求不会随导航重放。旧版的浏览器经实验回环代理访问，保存的同源测试图使用代理 URL 供浏览器显示。删除前改用服务可以按其配置识别的本地附件路径，原件与附件编号保持一致。

| 旧版矩阵 | 可复验证据 | 本轮边界 |
| --- | --- | --- |
| E039 | `drive-flow-cache-d` 双版验证网盘 304、换账号拒绝及元数据策略。任务正文用 `drive-flow-taskcache-b` 验证成员授权、304 与撤权拒绝，`drive-flow-taskcache-visible` 验证前台处理程序收到事件后清理已载入的正文图 | HTTP 缓存细节用 Chromium CDP 采集。Xvfb 的 `visibilitychange` 由测试派发，操作系统触发的切换未验证 |
| E066 | `drive-flow-browser-d`、`drive-flow-batch-review`、`drive-flow-network-d` 与 `drive-flow-categories-d` 验证上传、筛选、末页、弱网和分类。`drive-flow-bulknetwork-c` 双版验证满页回收及失回执、限流、冲突后的局部重试。候选有另外两引擎证据 | 手机为浏览器模拟视口，物理设备和 Android WebView 未测 |
| E067 | `drive-flow-lifecycle-f`、`drive-flow-batch-review`、`drive-flow-storage-d` 验证材料复用、账号原件归属、同名原件、引用保护与回收 | 以任务材料与个人存储作为代表路径 |
| E102 | `drive-flow-lifecycle-f` 验证移除封面仍保正文图、移除附件清理正文和评论中的对应图、原件仍可下载 | 未逐项重放旧版所有附件失败与编辑器组合 |
| E142 | `drive-flow-batch-fields-f`、`drive-flow-batch-review`、`drive-flow-network-d` 和[密集网盘](DRIVE-DENSE.md)覆盖桌面、手机、字段保留、并发修订、引用保护、分页筛选、末页结果和丢失回执 | Chromium 逐项对照，触控由浏览器模拟 |
| E175 / W014 | `drive-flow-storage-390-a`、`drive-flow-storage-1440-a`、`drive-flow-storage-chat-b`、`drive-flow-storage-g` 对照清理、文件引用、会话原件保留和中文小屏。跨页/混合清理及另外两个引擎参见[存储清单](STORAGE-UX.md) | 实验服务使用本机文件目录，物理手机、真实云存储和磁盘故障未测 |

满页回收对照使用 390 × 844 的英文视口。确认后通过 CDP 加入 70 毫秒延迟，限下行 96,000 B/s、上行 48,000 B/s。同一轮从点击确认到显示 60 项结果，.81 为 6,558 毫秒，3.0 为 6,280 毫秒。这两个单次测量用于校验此操作能在模拟弱网完成。候选用独立的行状态区分未知回执、限流拒绝和版本更新提示。合法的手动重试以前一步服务器列表为准，已回收的文件在列表中消失。

## 2026-12-29　同一浏览器彻底删除后的重验

`drive-flow-cache186a` 用 gate186 与 pw185 和独立 .81 再跑 390 宽 Chromium。两版各自真实上传两张独立图片。第一张按原流程核对有效 ETag、浏览器自动附带验证标记以及 304，连续两次身份请求都返回 JSON、200 与 `no-store`。第二张在同一个页面、同一凭据、同一地址先取得真实图片，移入回收站再提交版本、确认和原名永久删除。再次直接读取得到 404 和非图片内容，重开网盘只看得到第一张，随后换号拿第一张的旧 ETag 读取也返回 404。在旧文件的换号和删除断言之外，继续检查候选切换账号后原对象地址已经失效，缓存存储没有私有响应。两版退出码均为 0。仅操作临时数据库和目录中的合成文件。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/drive_flow.py pw185 drive-flow-cache-local chromium cache --version both
```

## E066 旧用例逐项对照

| 旧 `drive-ux.spec.ts` 位置 | 双版证据与边界 |
|---|---|
| 8，22–36 | `drive-flow-batch-review` 验证第 2 页末件回收后退到真实 60 件。`drive-flow-browser-d` 验证搜索和回收站均可上传，原搜索清空，新件无需换文档即可见。 |
| 38、51、305 | `drive-uploadbatch-c.log` 双版检查首图确认取消后网盘与任务附件均无上传请求，服务端查无两件文件。两张原图和一份文本只经过一次图片处理确认，服务各收三次写入，独立下载三份原件核对字节。截图为 `drive-flow-uploadbatch-c/{legacy,candidate}/390-{single-image-choice,mixed-upload-complete}.png`。 |
| 67、92 | `drive-flow-network-d` 双版复现写入后回执丢失和取消离开，候选再模拟第二件明确失败，单独重试且不重发未知结果。旧脚本的 HTTP 500 在候选按不确定结果处理，提示先核对网盘，候选的可明确重试分支用 413 验证。`drive-uploadnav-b.log` 双版用 1440 真鼠标核对上传中保持任务、实际保存后进入近期，以及中途停止后可退出。 |
| 121 | `drive-uploadbatch-c.log` 双版以没有历史的新账号打开阿罗娜。旧版再点「Conversations」触发目录读取，候选进入页面后主动读取。目录真实返回空列表，页面无连接或轮询提示，也未读取任何会话或建立会话 SSE。截图为 `drive-flow-uploadbatch-c/{legacy,candidate}/390-assistant-without-conversation.png`。 |
| 128–159 | `drive-ownership-d.log` 检查不透明详情、长所有者名字无横向溢出、移动面板居中、关闭图标在触点中央。`drive-surfaces-c.log` 在原 1440 和 360 切换暗色状态，并真实写入同账户的暗色偏好后重载。两种情况下双版输入与详情表面逐值相等，持久暗色的文件名与其底色对比至少 4.5:1。关闭后搜索无结果，清除筛选恢复同一文件。真实暗色截图见 `drive-flow-surfaces-c/{legacy,candidate}/{1440,360}-details-dark.png`。 |
| 193–301 | 独立账户拥有项目并把操作权授给原件所有者。原件被任务实际引用后，项目拥有者能下载任务附件，但无权浏览网盘原件或引用接口。回收复核在真正的引用 GET 暂缓期间收起旧空态并禁止确认。撤销项目权限后引用保留匿名占位，标题、链接和已勾选确认从页面消失，原件和任务附件仍可按权限原样下载。 |

`.81` 对照通过关闭并重开回收复核刷新权限。候选基线 `drive-ownership-b.log` 中，服务已经拒绝打开任务且实际返回脱敏引用，旧前端仍保留可点击的标题。修订后的 `drive-ownership-d.exit` 为 0，候选在保持当前文档时收到测试派发的前台事件后清空旧结果和确认，然后读取服务。对应截图在 `drive-flow-ownership-d/{legacy,candidate}/`，包含 `1440-owner-and-detail.png`、`360-dark-owner-and-detail.png`、`360-live-reference-protects-trash.png`、`360-revoked-reference-redacted.png`。浏览器测试模拟手机视口和前台事件，实体设备切回未实测。

重新授权后直接打开引用在较早候选构建里曾被缓存的项目目录挡住。`drive-ownership-e.log` 记录 .81 可以打开而修复前候选显示不可用。通用任务深链修订后，候选从同一文档打开真实任务，看到实际附件名。证据为 `deep-drive-205a.log` 与 `drive-flow-ownership-deep-205a/candidate/360-restored-task-reference.png`。`drive-ownership-retry-a.log` 另证目录 GET 第一次回 503 时显示重试，经用户点击只再读一次，任务附件在原文档出现，全程零网盘、项目及任务写入。截图在 `drive-flow-ownership-retry-a/candidate/360-{catalog-retry-required,restored-task-reference}.png`。

`drive-uploadnav-b.log/.exit` 对照 .81 与 gate245。上传未放行时，点击近期，旧版弹窗聚焦「继续上传」，候选将焦点留在上传对话框，点击遮罩或按 Esc 仍保持上传。放行后各实际保存一次，网盘可见，用户可进入近期。第二批的第一件由实际服务保存，浏览器回执暂缓，用户主动停止。旧版从近期确认离开并取消，候选显示首件回执不明及第二件未上传，可以在目录 GET 暂缓期间点击「完成」并进入近期。双版各仅发送两批的第一件，独立读取确认两件各一份、第二批未开始的文件无记录。A 轮候选曾在等目录读取时禁用停止、关闭和完成，无法退出。前后截图见 `drive-flow-uploadnav-a/candidate/1440-stopped-waiting-for-directory.png` 和 `drive-flow-uploadnav-b/candidate/1440-upload-stopped-without-waiting-for-directory.png`。双版上传保持截图见 `drive-flow-uploadnav-b/{legacy,candidate}/1440-upload-kept-before-releasing.png`。

`drive-batchread-a.log` 在 390 模拟触屏用两个独立账号复现分类已修改但回执界面锁住。服务已确认两次 PATCH 200，独立读回原 ID、文件字节和更新后的分类，从任务读取同一附件的成员不会取得网盘原件或用途权限。成员被撤权后同一任务附件地址马上拒绝。暂缓后续目录 GET 时，两版仍停在进度且无法关闭。旧版放行后完成，并通过另一个文件真实用途检查失败时的保护；候选在 3.5 秒内仍未出回执，A 汇总退出 1。截图见 `drive-flow-batchread-a/{legacy,candidate}/390-category-written-waiting-for-directory.png`。

`drive-batchread-b.log` 退出 0。候选在目录 GET 尚未放行时显示两件已经完成的回执，并可点「完成」回原文档。等待目录期间「全选本页」仍禁用，旧快照不能再次提交。目录恢复后用实际任务附件的原件和另一份独立文件再做混合回收。对原件的用途 GET 注入 HTML 503，两版均提示无法核实，原件、字节与任务引用保留，仅确认无引用的另一件成功回收。两版各两次真分类写入、一次真回收写入，另一个成员账号实际收到原件改分类、下载、用途的权限拒绝。前景切换与设备触摸不在本组，浏览器连隔离回环服务。旧版遇一次主机 `ERR_NETWORK_CHANGED`，仅重试了导航。截图见 `drive-flow-batchread-b/candidate/390-category-results-before-directory.png` 和 `drive-flow-batchread-b/{legacy,candidate}/390-reference-outage-protects-original.png`。

```bash
export ASTERING_TEST_PROFILE=gate193
tools/rewrite/lab run python3 -Bu tools/rewrite/drive_flow.py pw205 drive-flow-ownership-repro chromium ownership
tools/rewrite/lab run python3 -Bu tools/rewrite/drive_flow.py pw205 drive-flow-ownership-retry-repro chromium ownershipretry --version candidate
tools/rewrite/lab run python3 -Bu tools/rewrite/drive_flow.py pw205 drive-flow-uploadbatch-repro chromium uploadbatch
export ASTERING_TEST_PROFILE=gate245
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/drive_flow.py drive-uploadnav-b drive-flow-uploadnav-repeat chromium uploadnav
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu tools/rewrite/drive_flow.py drive-views-layout-a drive-flow-batchread-repeat chromium batchread
```

## 一原件同时成为背景、附件和聊天材料

`drive-referencechain-c.log` 在 390 × 844、.81 与 gate224 使用真实浏览器从背景设置选择网盘图片，候选选中只预览，用户明确应用才创建项目引用。之后将相同网盘 ID 实际用于任务和私人聊天，网盘统计只增加一件及 683 字节，独立附件用量保持原值。另一个账号获真实只读授权后，可按项目路径读回相同的原始背景和任务附件字节，不能查到私人聊天、原件或用途。撤销授权后，项目背景和附件请求也真实被拒绝。当次 .81 的只读导航遇 `ERR_NETWORK_CHANGED`，重新加载成功，未重发写入。

在回收站里，原件仍保留已授权引用并禁止复用，683 字节列入回收站，原件总量不减。删除项目背景、任务附件后，唯一剩下的聊天引用仍使「永久删除」禁用。删除聊天只解除最后一个引用，原件仍能完整下载。直到用户正确输入文件全名并确认，原件才消失且下载返回 404，原件和回收站用量回到基线。在 `drive-flow-referencechain-c/{legacy,candidate}/` 保存三处引用、仅聊天保护和最终确认画面。用量只反映逻辑原件与回收站；云存储与物理磁盘回收时点未测。

```sh
export ASTERING_TEST_PROFILE=gate224
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/drive_flow.py drive-backdrop-c drive-flow-chain-local chromium referencechain
```

## 2026-12-29　选用文件、设为封面和反向定位的连续录像

通过 `tools/rewrite/lab run python3 -Bu tools/rewrite/drive_preview_session.py "$L/drive-preview-session-film-recheck" --web "$L/board/bundles/pw293b" --video` 在隔离库运行。先设置 `ASTERING_LAB_DIR` 和 `ASTERING_TEST_PROFILE=opt291`。视频场景独立生成三个账户、三个项目和三份各四张的合成日出照片，账户与样本只在临时环境中有效。对照 [选择与引用脚本](../../web/tests/drive-reference-video.mjs)。

从进入任务详情开始记录真实浏览器操作。打开网盘选择器、选图、附加、设为封面。关闭详情，通过站内导航到网盘，打开原图文件详情，从任务引用回到正确的详情页。各档从头到尾保持同一文档。全程网盘仅一次 attach 写入，未出现第二次上传。回读项目任务仅一个附件，附件 ID 与封面字段一致。下载任务附件和网盘原件的每个字节都与初始图片相同，列表仍为四张。

`drive-preview-session-film293b` 和内层 `checks.exit` 均退出 0。三份 WebM 分别为 390 × 844、1366 × 844、320 × 640，每份另存六张停留画面和 JSON 摘要。Chromium 两档触屏模拟与桌面点击，录制中的阅读停留不参加性能统计。构建用 `opt291` 和 `pw293b`，前端为 `608ecaac3` 加 `cdba75073` 的四处详情界面变化，三份录像均未使用真实文件或生产账户。
