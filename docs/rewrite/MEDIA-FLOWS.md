# 看板媒体与任务编辑器联测

.81 的 `flow-media.spec.ts` 检查空项目录入、移动布局、本地背景和任务封面。项目背景页的图库另走 Unsplash。任务正文的图片、链接和格式工具栏分别对照 E028、E029、E031。[旧媒体流程](../../frontend/tests/e2e/onboarding/flow-media.spec.ts)

## E068 · 本地图片与项目入门

在 gate127 的合成空项目中，Chromium 以 1440 像素和 390 像素宽度打开列。点击「新建任务」后输入框聚焦，显示多行粘贴提示。按 Enter 创建任务并重载，原列仍显示该任务。项目编辑页的两档颜色选项均位于视口和面板边界内。

通过项目背景页上传 PNG，分别选择转换 WebP 与保留原始格式。后台读取到的原图字节与上传文件一致。转换产物的响应类型及文件头均为 WebP。随后通过真实任务附件上传 PNG 转 WebP 和已有 WebP，各设置为封面，看板任务详情刷新后仍有对应封面，附件预览正常解码。已有 WebP 字节与原件一致。截图保存在 `media-flow-local-2` 下，包含初始任务、颜色面板和保存后的任务封面。

## W059 · Unsplash 合成来源

浏览器通过带临时证书的本机 HTTPS 打开真实应用。Python 在启动浏览器前使用该证书验证同一入口。Rust 合同宿主使用生产查询、下载、应用与删改权限处理，明确将 Unsplash API、图片和浏览记录请求交给 HTTP 回环替身。浏览器只请求本机 HTTPS；来源链接只验证目标属性，未导航。实验中使用短期 PostgreSQL 库、独立文件目录与合成身份。[提供方合同](PROVIDER-NATIVE.md)

390 像素 Chromium 验证图库初始无搜索，用户提交后分页前进并返回，缩略图与应用前预览实际解码。预览不写入，应用只发一次 PUT，读回图库编号、作者及图片。服务器实际拒绝只读成员应用图库背景的请求。回环替身进一步确认收到了搜索、图片、下载及浏览记录。已有服务合同覆盖过期背景版本、图库资格关闭与第三方失败映射。[背景合同](BACKDROP-CHECKS.md)

真实 Unsplash 应用授权、现行配额和条款、公开网络或面向供应商的 TLS 仍需受权环境联调。截图 `media-flow-catalogue-1/catalogue-preview.png` 使用测试来源的合成署名和本机图片。

## E028、E029、E031 · 看板内的正文编辑

在 1440 及 390 像素宽度从实际看板卡片打开任务，确认详情确实作为浏览器模态对话框。格式工具栏只有一个 Tab 停靠点，方向键只访问可见工具，Home、End 定位首尾，Tab 离开工具栏。窄屏按键展开后聚焦第一个新工具，Escape 收起并把焦点交给展开按钮；横跨工具栏断点时原工具消失，焦点落到可见工具。

链接输入聚焦并提示不完整的网址。按 Escape 或再次点按链接按钮可关闭输入、回到原正文，任务详情和编辑会话保留。提交合成域名的有效网址，读回 HTML 链接并在重载后验证。首轮真实看板测试发现了正文节的原生 Escape 处理比子工具的委托事件更早触发，工具本身现于焦点所在节点先处理按键。[格式工具](../../web/src/editor/Editor.svelte)

独立描述编辑的「上传并插入图片」复用任务附件的上传确认和转换。服务确认文件属于同一任务后，编辑器重新读取任务再插入，替代文本输入得到焦点。Enter 保存说明，Escape 保留空说明，已上传文件留在任务附件中。保存和再次打开后，两个图片及链接仍显示；只读账户可查看图片。历史内容中任意外部图源保持只读且不会加载。[正文附件编辑](../../web/src/tasks/AttachmentEditor.svelte)

补测将一次真实上传的成功回执丢弃。服务端确有一件附件，工具提示核对、未提供立即重试，正文保持原样，未插入图片或弹出说明。另一项为历史外部图片数据，详情显示替代文字和来源提示，正文原值保持，浏览器无外部请求。

## 复验

先构建冻结前端，将其产物放在实验室目录，再从仓库根执行。每次使用新的证据目录。输入图片由浏览器画布生成，来源替身使用仓库里的测试 JPEG。测试运行时确认浏览器没有发出外部请求。

```bash
export ASTERING_TEST_PROFILE=gate127
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 \
  python3 -Bu tools/rewrite/media_flow.py local \
  "$ASTERING_LAB_DIR/media-flow-v2" "$ASTERING_LAB_DIR/media-flow-repeat-local"
```

选择 `local`、`editor` 或 `catalogue`。图库测试使用同一配置下已编译的 `contract_host`。对照的 Web 清单和服务二进制 SHA-256 写入日志，实验室以同名前缀保存日志和进程退出码。两档窄屏测试由浏览器模拟触控。真机、系统输入法及辅助技术另验。

| 证据前缀 | 内容 |
| --- | --- |
| `media-flow-local-2` | gate127 与 Chromium，1440 及 390 均通过 |
| `media-flow-catalogue-1` | gate127 合同宿主与 390 Chromium，浏览器到应用 HTTPS，应用到来源 HTTP 回环 |
| `media-flow-editor-2` | gate127 与 Chromium，1440 及 390 的键盘、链接及正文上传确认/取消，保存后截图 |
| `media-flow-editor-4-chromium` | 同一 Web 构建的加强复验，两档均追加真实写入后回执丢失和历史外部图源保护 |
| `media-flow-build2` | 冻结构建通过，24 项编辑器与任务单测，Svelte 检查零错误和警告 |

浏览器用例和数据库启动命令在仓库中可复用。[浏览器脚本](../../web/tests/media-flow-browser.mjs) · [隔离启动器](../../tools/rewrite/media_flow.py)
