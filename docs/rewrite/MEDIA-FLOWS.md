# 看板媒体与任务编辑器联测

.81 的 `flow-media.spec.ts` 检查空项目录入、移动布局、本地背景和任务封面。项目背景页的图库另走 Unsplash。任务正文的图片、链接和格式工具栏分别对照 E028、E029、E031。[旧媒体流程](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/onboarding/flow-media.spec.ts)

## E068 · 本地图片与项目入门

在 gate127 的合成空项目中，Chromium 以 1440 像素和 390 像素宽度打开列。点击「新建任务」后输入框聚焦，显示多行粘贴提示。按 Enter 创建任务并重载，原列仍显示该任务。项目编辑页的两档颜色选项均位于视口和面板边界内。

通过项目背景页上传 PNG，分别选择转换 WebP 与保留原始格式。后台读取到的原图字节与上传文件一致。转换产物的响应类型及文件头均为 WebP。随后通过真实任务附件上传 PNG 转 WebP 和已有 WebP，各设置为封面，任务详情刷新后仍有对应封面，附件预览正常解码。已有 WebP 字节与原件一致。最终复验还返回了项目看板，确认实际卡片封面可解码。截图保存在 `media-flow-local-7` 下，包含初始任务、颜色面板、附件与看板卡片封面。

## W059 · Unsplash 合成来源

浏览器通过带临时证书的本机 HTTPS 打开真实应用。Python 在启动浏览器前使用该证书验证同一入口。Rust 合同宿主使用生产查询、下载、应用与删改权限处理，明确将 Unsplash API、图片和浏览记录请求交给 HTTP 回环替身。浏览器只请求本机 HTTPS；来源链接只验证目标属性，未导航。实验中使用短期 PostgreSQL 库、独立文件目录与合成身份。[提供方合同](PROVIDER-NATIVE.md)

390 像素 Chromium 验证图库初始无搜索，用户提交后分页前进并返回，缩略图与应用前预览实际解码。预览不写入，应用只发一次 PUT，读回图库编号、作者及图片。服务器实际拒绝只读成员应用图库背景的请求。回环替身进一步确认收到了搜索、图片、下载及浏览记录。已有服务合同覆盖过期背景版本、图库资格关闭与第三方失败映射。[背景合同](BACKDROP-CHECKS.md)

真实 Unsplash 应用授权、现行配额和条款、公开网络或面向供应商的 TLS 仍需受权环境联调。截图 `media-flow-catalogue-1/catalogue-preview.png` 使用测试来源的合成署名和本机图片。

## E028、E029、E031 · 看板内的正文编辑

在 1440 及 390 像素宽度从实际看板卡片打开任务，确认详情确实作为浏览器模态对话框。格式工具栏只有一个 Tab 停靠点，方向键只访问可见工具，Home、End 定位首尾，Tab 离开工具栏。窄屏按键展开后聚焦第一个新工具，Escape 收起并把焦点交给展开按钮；横跨工具栏断点时原工具消失，焦点落到可见工具。

链接输入聚焦并提示不完整的网址。按 Escape 或再次点按链接按钮可关闭输入、回到原正文，任务详情和编辑会话保留。提交合成域名的有效网址，读回 HTML 链接并在重载后验证。首轮真实看板测试发现了正文节的原生 Escape 处理比子工具的委托事件更早触发，工具本身现于焦点所在节点先处理按键。[格式工具](../../web/src/editor/Editor.svelte)

独立描述编辑的「上传并插入图片」复用任务附件的上传确认和转换。服务确认文件属于同一任务后，编辑器重新读取任务再插入，替代文本输入得到焦点。Enter 保存说明，Escape 保留空说明，已上传文件留在任务附件中。保存和再次打开后，两个图片及链接仍显示；只读账户可查看图片。历史内容中任意外部图源保持只读且不会加载。[正文附件编辑](../../web/src/tasks/AttachmentEditor.svelte)

补测中，真实上传成功后，浏览器未向应用报告成功。服务端确有一件附件，工具提示核对、未提供立即重试，正文保持原样，未插入图片或弹出说明。另一项为历史外部图片数据，详情显示替代文字和来源提示，正文原值保持，浏览器无外部请求。Chromium 与 Firefox 的运行通过路由丢弃上传响应。WebKit 的工具路由无法转发原 multipart 请求，复测保留完整真实请求及 2xx 回执，再向应用交付合成 XHR 失败。其余浏览器断言一致。

## E132 · 等待权限核验时停止自动保存

在打开的看板详情中输入尚未保存的描述，令浏览器断线并跨过五秒自动保存期限。旧构建仍发起一次 PATCH。候选将正文转成只读，取消等待中的自动保存，发起零次 PATCH。重连后的看板核验先返回测试注入的 503，服务器描述仍为初始内容。真实核验通过后，编辑器保留原草稿并提示复核，后续五秒也未自动重传。手动点保存后实际读到新正文。

对另一段修改在后端实际写入后丢弃响应，再断线、重连和等待，服务器保留已提交值且浏览器未重发。此测试使用现有有条件任务写入；保存前先比较当前描述版本。

同一项目另用 390 像素移动视口和成员账号打开详情，在成员断线后通过项目所有者将其真实权限降为只读。成员重连核验后仍能复制当地未提交正文，编辑器与保存按钮消失。再等待五秒，服务器值不变，成员发起零次 PATCH。

## E133 · 任务附件回执丢失后的核对

旧候选 `task-upload-before1` 在 1440 桌面从附件区上传，再从正文选择同一 PNG，在 390 触屏反向操作。第一份实际保存并返回 201，浏览器丢弃该响应。旧候选随后再次保存同样文件，两份都可从服务端回读。该运行的候选步骤退出 0，整轮退出 1 来自旧版测试 PNG 没有在限时内收到成功回执。旧版普通文本上传由 `task-upload-baseline2` 和最终双版测试重新验证。

`task-upload-after3` 在隔离 .81 和 gate194 的 Chromium 双版退出 0。候选两种宽度互换上传入口并选取同一 PNG，未确认项等待核对。同批另选的文本可独立完成。首次核对读取注入 503，保留原行和待核对状态。重试读到有权查看的附件编号，其间没有上传或正文写入。明确选择再次上传才新增一件。实际下载的两份 PNG 字节皆与原文件一致。同一文档通过已记住的账号真实切换，再打开同一共享任务，另一账号独立上传，原账号的核对项没有进入新会话。

两版另在 1440 和 390 像素执行 32 KiB/s 限速下的 256 KiB 真实上传。进行中的速率区没有被其他元素遮挡，完成准确显示 100% 和平均速率，实际下载字节与源文件一致。截图在 `$L/task-upload-after3/{legacy,candidate}/`，候选包含 `attachment-matches-390.png` 和 `task-upload-average-rate-390.png`。`task-upload-build2` 的生产构建、Worker 类型、Svelte 检查和 54 项任务与网盘单测通过，Svelte 零错误零警告。

核对状态范围为当前文档里的账号会话与任务。安全上下文内不超过 32 MiB 的文件使用内容摘要辅助比对。超出大小、上下文限制或读取失败时，以文件名与大小提示可能匹配，仍可在核对后明确再次上传。服务端附件目录按文件名和大小提供可能匹配的编号，同名同尺寸不能单独证明哪次写入已完成。范围不含跨刷新或跨标签页重放、实体手机、独立网盘及其他浏览器。[旧上传进度用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/upload-progress.spec.ts) · [浏览器脚本](../../web/tests/task-upload-recovery.mjs) · [隔离启动器](../../tools/rewrite/task_upload.py)

`task-upload-phone-c4` 在实际 .81 与 gate217 的 320／390 Chromium 触屏通过。两版从实际看板点开任务，在首个 POST 人为返回 500 且服务器仍无附件时完成明确重试。候选先读取有权目录，确认没有同名同尺寸文件后才允许再次提交。两版都只接受一次 201，服务端仅保存一件，独立下载原字节一致。候选关闭上传弹窗后焦点回上传按钮。随后关任务、同一文档从原卡重开，再整页重载，都显示保存的文件，且没有重发。320 独立真实读者能看到附件，但没有上传按钮、直接上传得到 403。改前 `task-upload-phone-a3` 复现在候选真实 201 后关闭上传时未还焦。证据为 `$L/task-upload-phone-c4/{legacy,candidate}/phone-upload-{rejected,persisted,reopened}-{320,390}.png`。用隔离启动器的 `--phone-retry` 复验。

`task-upload-rate-c5` 按原 1440 与 390 用例从实际看板打开详情，两版 Chromium 均退出 0。按 32 KiB/s 真实上传 256 KiB，上传时的进度和速率未被其他元素遮挡，上传后显示 100% 和平均速率。退出限速、整页重载原详情，文件仍可见，独立下载字节与原件一致。`task-upload-direct-c6` 补原第三个用例，两版从 1440 的任务直达地址进入，首个 POST 在服务端前收到注入的 500，手动重试实际 201，随后整页重载仍看到同一附件。没有自动重跑上传。用 `--board-rate` 或 `--direct-retry` 复验。两组覆盖原上传套件的三个用户操作，移动为浏览器触屏模拟。

## E131 · 看板上的任务附件移除

按[旧版附件用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L1486)在 1440 及 320 像素从真实看板打开详情，上传一次文本附件，回看板即显示纸夹。重新打开后取消移除，零次删除，独立读取仍有原件。明确确认后服务端只收到一次 DELETE，返回 204，旧任务附件地址返回 404。再次回看板纸夹立即消失，原文档保留。刷新和重新打开详情仍显示相同结果。另一个真正只有读权限的成员能读取同样的字节，没有移除按钮，直接删除返回 403。候选移除任务上的引用后，仍能从自己的网盘下载原件，字节完全相同。

隔离 .81 和 gate217 的 `task-attachment-detach-final3` 在双版 Chromium 退出 0，候选 `task-attachment-detach-webkit1` 在同两宽度的 WebKit 也退出 0。用隔离启动器的 `--detach` 复验，候选可加 `--engine webkit --version candidate`。证明截图为 `$L/task-attachment-detach-final3/{legacy,candidate}/task-attachment-{detach-confirmation,detached}-{1440,320}.png` 和对应的 WebKit 目录。此次没有删除网盘原件或连接实体设备。

## E131 · 预览任务附件里的 PDF

`task-pdf-baseline-b2` 实际将同一测试 PDF 上传到两版。旧版可打开 PDF。候选原构建只有泛型附件下载，文件同时可经有权 API 原样读回。候选恢复附件区的预览。与图片一样，PDF 由当前任务的授权附件地址读取，在关闭预览、文件解除关联或离开任务时释放临时地址。不具备内联查看器的浏览器可主动下载原件。

`task-pdf-c3` 在实际 .81 和 gate217 的 1440 及 390 Chromium 中退出 0。四个视口实例均从真实上传读回同一 `application/pdf` 字节，在预览内验证 Chromium 已绘制白色纸页，通过截图确认正文文字。候选 1440 模拟收到 HTML，页面不显示错误响应的内容，可明确重试后实际显示 PDF；390 模拟缺查看器，主动下载的字节和原件精确相同。关闭后候选还焦，四次实际内联预览用到的临时地址均失效。截图为 `$L/task-pdf-c3/{legacy,candidate}/task-pdf-preview-{1440,390}.png`。用[原任务附件用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L1509)及[隔离启动器](../../tools/rewrite/task_upload.py)的 `--pdf-preview` 复验。此次未运行实体手机、Android WebView 或其他引擎。

## E131 · 粘贴图片及文字上下标

原[粘贴图片](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L1227)和[富文本文字](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L1258)的 `task-image-paste-baseline1` 中，隔离 .81 两个宽度均通过，旧候选 Chromium 1440 保留上下标但没有图片上传确认，零上传与附件。候选现在将剪贴板里第一张受支持的文件图片送入任务附件上传确认。取消不上传，再粘贴可重新确认，实际收到附件编号后复用图片插入、替代文字与权限控制。普通文字和 HTML 保持原剪贴流程。

`task-image-paste-final2` 的 .81 和 gate217 Chromium 以及 `task-image-paste-webkit1` 的候选 WebKit，在 1440 和 320 均退出 0。确认前、取消后均无附件，明确确认后仅一个真实 POST 201，独立下载 JPEG 字节与源文件相同。实际看到替代文字和图片像素，服务器保存上下标、替代文字及图片关系，冷重载后仍显示图片。候选 `final1` 的窄屏图片已插入，但加载占位在视口之外。最终复验在填写替代文字后滚动到占位区，等待真实图片预览。截图在同名产物目录，含 `task-paste-confirmation-{1440,320}.png` 和 `task-paste-saved-{1440,320}.png`。`task-image-paste-build1` 构建和 21 项单测通过，Svelte 检查零错误零警告。

使用[隔离启动器](../../tools/rewrite/task_upload.py)的 `--paste-image` 复跑。候选 WebKit 可加 `--engine webkit --version candidate`。两版文件粘贴均与原断言一样，由浏览器派发含实际 JPEG `File` 的 `ClipboardEvent`。确认、取消和正文操作仍在真浏览器执行。文字上下标在 Chromium 使用浏览器剪贴板和 Ctrl+V，WebKit 使用富文本事件。系统剪贴板和实体设备未测。

## 复验

先构建冻结前端，将其产物放在实验室目录，再从仓库根执行。每次使用新的证据目录。输入图片由浏览器画布生成，来源替身使用仓库里的测试 JPEG。测试运行时确认浏览器没有发出外部请求。

```bash
export ASTERING_TEST_PROFILE=gate127
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 \
  python3 -Bu tools/rewrite/media_flow.py local \
  "$ASTERING_LAB_DIR/media-flow-v2" "$ASTERING_LAB_DIR/media-flow-repeat-local"
```

选择 `local`、`editor`、`catalogue` 或 `pause`。图库测试使用同一配置下已编译的 `contract_host`。Firefox 和 WebKit 使用实验室已配置的浏览器环境并通过 `--engine` 指定。对照的 Web 清单和服务二进制 SHA-256 写入日志，实验室以同名前缀保存日志和进程退出码。390 像素视口由浏览器模拟触控。真机、系统输入法及辅助技术另验。

| 证据前缀 | 内容 |
| --- | --- |
| `media-flow-local-2` | gate127 与 Chromium，1440 及 390 均通过 |
| `media-flow-catalogue-1` | gate127 合同宿主与 390 Chromium，浏览器到应用 HTTPS，应用到来源 HTTP 回环 |
| `media-flow-editor-2` | gate127 与 Chromium，1440 及 390 的键盘、链接及正文上传确认/取消，保存后截图 |
| `media-flow-editor-4-chromium` | 同一 Web 构建的加强复验，两档均追加真实写入后回执丢失和历史外部图源保护 |
| `media-flow-editor-5-firefox` · `media-flow-editor-6-webkit` | 相同两档的 Firefox 与 WebKit 加强复验均退出 0 |
| `media-flow-build2` | 冻结构建通过，24 项编辑器与任务单测，Svelte 检查零错误和警告 |
| `media-flow-pause-v2` · `media-flow-pause-v3` | 同一 Rust 服务上的基线与候选 Chromium；离线写尝试 1 次降至 0 次，候选验证核验恢复、明确手动保存及未确认写入不重放 |
| `media-flow-pause-7` | 候选另验 390 像素真实降写为读，草稿可复制且没有写入 |
| `media-flow-build3` | 用已提交媒体基线加正文暂停改动重新构建，通过 24 项单测，Svelte 检查零错误和警告 |
| `media-flow-local-7` · `media-flow-editor-7` | 同一最新版在 1440 及 390 Chromium 完整复演本地媒体和编辑器，另证看板卡片上已保存的图片封面 |
| `task-upload-after3` | .81 和 gate194 候选 Chromium，双宽真实附件、限速与下载校验，候选另含跨入口回执恢复、失败后核对和同文档账号隔离 |

浏览器用例和数据库启动命令在仓库中可复用。[浏览器脚本](../../web/tests/media-flow-browser.mjs) · [隔离启动器](../../tools/rewrite/media_flow.py)
