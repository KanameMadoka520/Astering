# 阿罗娜直接下载 PDF

.81 的 `frontend/tests/e2e/onboarding/arona-files.spec.ts` 在 390 与 1440 像素验证浏览器生成并直接下载 PDF，上传走真实接口，模型回合使用脚本。3.0 的对话导出菜单同时提供“下载 PDF”和“打印或保存为 PDF”。下载继续使用 .81 的 PDFMake 和 Noto Sans SC，保存后的中文文字可选取和检索。正文、标题、附件和图注依照回合顺序排版。重复引用同一附件时共用 PDF 内的图像对象。缺图时在原位置保留文件名及提示。远程 Markdown 图片不会加载。

仅点选下载时才启动排版 Worker，随后向本站加载 17,772,300 字节的字体，请求不带登录凭据。入口和应用安装没有这些请求。运行包只允许这份经过校验的哈希命名字体，并带有 PDFMake 和 Noto Sans SC 的许可。渲染完成、失败或取消时关闭 Worker。

下载以重新鉴权的对话导出记录为准。编辑器里尚未发送的文本不进入导出。仅读取已保存且仍有权访问的附件，排版完成后再次核对会话权限，再创建下载 URL。切出对话、取消与同源标签页退出会停止准备过程。下载 URL 使用后自动释放。

直接下载最多读取 4 MiB 会话 JSON、排版 512,000 个 UTF-16 代码单元并生成 32 MiB PDF。每次最多准备 48 张不同的图片，累计读取上限为 32 MiB，单张在解码前检查不超过 1,600 万像素。超过图片上限的项目仍有文件名说明。需要完整原件时可以下载 ZIP。依旧可单独调用浏览器打印。

使用实验室的 Gate196 和 `tools/rewrite/arona_live.py pdf` 复跑。模型通过私网 TLS 替身确认两张原始图片后返回中文结果，保存、SSE、账户切换、导出与附件鉴权使用真实 Rust 服务和临时 PostgreSQL。字体首次 503、第二张图读取 404、超过大小的会话响应和暂缓字体返回由浏览器测试注入。系统保存对话框和 Android WebView 的宿主保存能力需要独立设备证据。

- `arona-pdf-live4.exit=0` 与 `arona-pdf-live5.exit=0` 在模拟触摸的 320 像素 Chromium 和 WebKit 验证按需加载、字体失败后重试、缺图、大小限制、切换会话和同源真实退出换号时停止排版，以及下载对象 URL 释放。另一账号读取导出及原会话真实被拒。Poppler 检查 PDF 中的中文、缺图提示和图文顺序，确认同一 32×32 像素图出现在对话和未发送附件中，共用一个 PDF 图像对象，也保持合适的版面尺寸。
- `arona-pdf-ui3-{bundle,type}.exit`、`arona-pdf-pnpm-offline.exit` 和 `arona-pdf-release-assets.exit` 均为 0。构建检查包括发布清单、字体固定校验和、许可随包及入口和会话静态依赖没有 PDF 资源。

### 可变中文字形与可复测的阅读效果

实看 320 样张发现默认字体实际使用 Thin。pw203 尝试加载字重轴对应的命名实例后，`pdf-203a` 超时。本地相同 PDFMake 浏览器包复现了字形子集编码使用数字创建 EncodeStream 的异常。只修此处，PDFKit 又把同名不同字重合为一个字重，正文会跟随最先绘制的标题。pnpm 的 [固定补丁](../../web/patches/pdfmake-0.3.13.patch) 仅修订 PDFMake 0.3.13 浏览器包内这两处行为，使用明确长度的 Uint8Array，并在复用字体前比较变化轴。保留 [Fontkit](https://github.com/foliojs/fontkit/blob/master/LICENSE)、PDFKit、PDFMake 与 Noto Sans SC 的许可。升级依赖时先复查是否已在上游解决。

- 继续只在点击下载时加载原有一个校验过的站内字体。正文选 Regular，标题和强调选 Bold。包管理器校验依赖来源，临时空目录和工作目录分别执行 `pnpm install --offline --frozen-lockfile --ignore-scripts`，都已核对产物。pw204 构建和类型检查成功，其中一次类型检查还记录独立的看板弃用警告。
- `pdf-204a`（Chromium）、`pdf-204b`（WebKit）在 320 宽复验上述整套场景，退出 0。运行 `python3 -B tools/rewrite/pdf_weights.py $ASTERING_LAB_DIR/pdf-204a/conversation.pdf` 可对照 Poppler 输出。三个字重使用同一个 PostScript 名，不凭名字判断效果。脚本要求两个独立嵌入子集并在 288 dpi 下量取固定文字框的灰度墨量。原单子集标题 9.82%、正文 7.25%，新两份样张均为 33.41%、16.51%。样张为合成数据，结果不代表其他文字的字形覆盖率。
