# 个人笔记与原始转录

适用版本为 3.0 开发分支。以 .81 的私有笔记语义和生成的 SDK 为基线。Web 入口位于 `web/src/notes/Notes.svelte`，主路由为 `/notes`、`/notes/:id`。可用 `?section=preview`、`?section=transcript&segment=段号` 和 `?page=页号` 深链。检索原话只发给 POST lookup，不写地址和本地存储。普通关键词沿用 SDK 的列表参数。

## 阅读、编辑与协作边界

- 目录按 30 篇分页。搜索框延迟 275 毫秒后提交。日期筛选按账户所在时区的自然日查询，界面显示含末日的区间，API 使用次日为开区间端点。选择一个自然日后可进一步限定上午、下午和晚上。按录音日期与短语查找时，可从结果直接跳到命中的私有原始分段。
- Ctrl / ⌘ + S 手动保存，停止编辑 1.2 秒后自动保存。请求期间的新输入留在草稿中，收到旧回执不会覆盖。提交使用 expected_revision。发现冲突立即停掉自动保存，可对照双方全文，选择保留草稿时必须手动复核并再次保存。导出文本和 Markdown 取自本地编辑区，便于离线带走未成功提交的草稿。
- 标题按 Unicode 字符计数，正文限制为 8 MiB UTF-8。长文每次只渲染约 64,000 个 UTF-16 单元，优先按空行断开，保护代理对。长代码围栏、跨段引用或表格可能在分段处失去连续格式，编辑原文和导出不经过预览。复用聊天 Markdown 安全渲染，禁止预览里嵌入任意远程图片，外链另开。
- 原始转录与可编辑正文分开管理。每页至多 100 段。分段为只追加记录，可使用时间戳、选句、选区、复制、追加到正文或预填阿罗娜对话。选择或滚动时暂停自动跟随。手动补录沿用幂等分段编号，分段上限 64 KiB，未提供的采集日期不推断。删除整篇笔记会同时删除原始转录和整理记录，明确二次确认范围并检查版本。
- 阿罗娜草稿只在当前 Session 的内存中保存一次，60 秒后失效，账号失效立即清空。草稿不经 URL，不自动提交，也不额外授予笔记权限。正文或整篇转录的整理使用单独的后台作业，可观察进度与用量、停止、重试、删除和预览结果。确认追加或替换时同时核对预览任务和当前正文版本。
- 新版路由离开守卫覆盖编辑中、录音中、分段填写中和在途更新。若操作系统杀死浏览器，无法保证恢复未提交的内存草稿。当前分支不会把私密草稿写入持久缓存。

## 浏览器采音

录音仅在明确点击后启动。录音仪从传入的浏览器 PCM 样本计算 RMS、峰值、帧计数、时间和待传字节。点击声波展开纸带仪表，样本累计时长每秒推进 50 个图形单位，滚轮按相同弧长换算转角。折叠时销毁细节图形，停止时电平归零并单独标明尾段等待。纸带为独立绘制的 SVG，构图参考 YHMX 的 tape 和 transport，不包含外部文件、模型或贴图。

只在内存暂存待发 PCM，不建录音文件。采音与 WS 鉴权分开。Session 仅向本站固定的 WS 路径发连接首帧，凭据不会进入 URL。授权收回时立即清空队列并关闭采音。自动轮换、短时受限缓冲、指数退避和帧交接逻辑承接 .81。重连不重播已交给上一个套接字的音频，明确提示用户检查可能缺失的尾句。临时字幕不会写入正文。收到最终回执后增量更新原始转录和统计，只有正文版本确实变化或回执缺少版本时才合并刷新正文。切后台、屏幕常亮、时区和自动追加使用账户偏好，浏览器及系统仍可暂停后台麦克风。

## 可重复验收

仅在隔离 candidate 库执行，要求本地构建的 Rust 调试二进制、已安装的 Playwright Chromium 以及隔离目录下的环境文件。测试直接加载临时回环服务上的本地静态构建 web/dist。不要在生产实例、真实账户或外发模型上运行。

```bash
cd web
nice -n 15 pnpm typecheck
nice -n 15 pnpm exec vitest run src/notes
ASTERING_LAB_DIR="$L" NOTES_EVIDENCE="$L/board/notes" \
  flock "$L/heavy.lock" nice -n 15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
  node --input-type=module < ../tools/rewrite/notes/test.mjs
```

- 11 个单元用例覆盖大小与 Unicode、民用日期、夏令时空洞、偏好、原始分段、回执去重、缺失分段、长文、账号隔离和仅交付一次。
- Chromium 在 1366×720、320×640、390×844、768×915、900×845、2048×1070 六种尺寸检查目录、文章、预览、录音详情、整理入口、转录与深链。静态构建复测结果保存在隔离目录 `board/notes9/`，64 张截图的主要容器无横向溢出。另覆盖 101 段跨页、录音原话检索、未保存离开阻止、409 后对照保留并手动保存、保存期间再次输入、选择分段预填阿罗娜、导出、新建、删除与偏好修改后核读。
- 1366 宽度使用 Chromium 模拟麦克风和脚本化 WS 验证浏览器 AudioWorklet、首帧、瞬断、同一 recording_id 重连、真实 PCM 帧、临时字幕和停止交接。其余尺寸复测了真实 Rust GET `/notes/live-connections` 成功响应，首次验收时另测了未挂载时的错误态。后端整理空状态已读取，未向真实模型发送请求。
- 仍需与 Rust 在线 WS 合测、长时间录音与掉线恢复、真实服务商与设备识别率、安卓离线模型选择与原生录音桥、账号切换、长时间弱网和完整跨浏览器验收。该记录不能作为生产切换依据。

## 目录、专注编辑和录音入口

新版目录的纸带记录仪与录音中的实时仪表各有用途。首页是排版插画，屏幕上只印有型号和 LOG / NOTES 字样。进入转录页，点「开始录音」后才启用麦克风和实时电平。点击目录的「录音笔记」会预选「创建后打开转录页」，可在确认前切回文字笔记。首页列出当前筛选和当前页中最后更新的一篇，可直达阅读、正文或已有转录。直接阅读或编写笔记不渲染目录插画。桌面可以在工具栏收起目录扩大编辑区，切换时不卸载编辑器。关闭笔记后回到目录。正文用 CSS 绘制与行高对齐的淡色横线，正文输入、导出格式和编辑历史保持不变。

2026-12-27 的浏览器脚本改为使用临时合成账号，不再需要已存在的笔记。使用独立 Rust 候选版和静态构建，在上述六种 Chromium 视口完成 72 张截图，见实验室 `board/session112-notes/` 与 `board/session112-notes.log`。覆盖打开本页最近编辑、宽屏收起目录前后全文一致、两种新建方式、未点击开始时无录音流、正文编辑、转录与原冲突回归。目录图片按实际布局宽度分别只请求一份，900 像素视口扣掉导航栏后采用窄屏版。其余录音与 AI 仍遵守上述本机测试边界。

### 记录仪美术来源

[Field Terminal · YHMX (2026)](https://github.com/KanameMadoka520/YHMX/tree/bf356537acc4a16eaa1f3c57a5946316db4f0755) 的程序几何、材质和光照模型用于生成 Astering 笔记插画。采用原模型第 2 个站点构图，重新排版纸带、机身铭牌和显示器，使用 ASTERING、FIELD NOTES、LOG 字样，移除模拟声波。网页中仅使用两种静态 WebP，用户设备无需加载 Three.js、模型文件或光照贴图。显示宽度为 860 px 及以下或浏览器报告节省流量、2G 连接时，使用小图。

按现有作者授权使用。[署名和上游来源](../../web/public/credits/YHMX.txt)、[模型代码 MIT](../../web/public/credits/YHMX-MIT.txt)、[视觉素材 CC BY-NC 4.0](../../web/public/credits/CC-BY-NC-4.0.txt)。参照仓库的[素材清单](ARTWORK.md)，该插画保留单独授权，商业分发前核对授权或替换。生成工具只读取本机指定版本及其锁定的 Three.js 0.187.0、esbuild 0.28.2 等依赖，不改写参考仓库。复渲染应先写入临时输出。不同平台的字体、WebGL 实现或编码器可能造成少量像素差异。

```bash
cd web
export YHMX_DIR="$L/yhmx"
OUTPUT="$L/board/field-recorder.webp" flock "$L/heavy.lock" nice -n 15 \
  node --input-type=module < ../tools/rewrite/notes/render.mjs
MOBILE=1 OUTPUT="$L/board/field-recorder-sm.webp" flock "$L/heavy.lock" nice -n 15 \
  node --input-type=module < ../tools/rewrite/notes/render.mjs
```

[复现脚本](../../tools/rewrite/notes/render.mjs) 校验参考仓库的版本、工作区和模型摘要，离线使用 Chromium 153.0.8010.12 WebGL2。生成页不发出网络请求。机身与灯光的输入文件校验值保存在脚本内。输出文件校验如下。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| [field-recorder.webp](../../web/src/notes/field-recorder.webp) | 132700 | `524f624200c5afbf8531476835fdde63160e20906cba48968da3ad1ccdc56a2d` |
| [field-recorder-sm.webp](../../web/src/notes/field-recorder-sm.webp) | 10266 | `2b8de83cfe7a180e918010bd86583ded374532d4cabf92fe77d9c39f0816048e` |

## 真实浏览器到候选后端的录音、整理与确认

2026-12-27 隔离运行 notes-browser1。在 Chromium 使用模拟麦克风和真实 AudioWorklet，浏览器连接本机回环上的测试进程，实际传送 PCM 到 Rust 的 WebSocket。ASR 与整理模型使用测试进程内的固定回答，未访问厂商。登录后直达转录页，展开仪表，停止，查看分段，整理后在二次确认前不写正文。确认后仅发出一次 apply，正文保留最初的交接清单。逐个宽度重新用认证接口读取合成 PostgreSQL 中的正文和分段，只有一份整理结果和一段文字。每个流程只加载一次主文档。

| 视口 | 发送音频字节 | 录像秒数 | 播放帧数 |
| --- | ---: | ---: | ---: |
| 1366×820 | 70404 | 9.92 | 248 |
| 390×844 | 68732 | 9.44 | 236 |
| 320×640 | 69104 | 9.48 | 237 |

在 [隔离实验室](../../tools/rewrite/lab) 的 run 子命令内，指定 A3_WEB 为构建目录，WALK_OUTPUT 为空的私有目录，ASTERING_TEST_PG 指向合成 conversations 库。在 server 下执行下列命令，测试仅监听回环 13789。两个流程共用监听器生命周期和有界的 Chromium 子进程。ast-board4 同批复测通过。

```sh
cargo test --locked --offline -p astering --lib notes_browser_journey -- --ignored --nocapture
cargo test --locked --offline -p astering --lib assistant_board_journey -- --ignored --nocapture
```

这次录音属于短流程。真人识别准确率、持续录音恢复、设备切换、长时间弱网与安卓原生链路仍需专门验收。

## .81 个人导出和只含笔记的 ZIP

删除默认收件箱后，如果没有其他可访问项目，.81 省略 `data.json`。此时只在版本匹配、没有独立附件、每篇笔记都有正文元数据及对应的 `transcript.jsonl` 且分段数量一致时按零个项目导入。空笔记也必须有空分段文件。新格式仍要求项目清单。导入后按当前账户分配新笔记 ID，转录分段 UUID、录制时间、时区、估算及已入文标记保持不变。

`gate347` 在 `legacy_notes_only_zip.py` 中直接导入真实 .81 合成账号的 ZIP，保留两篇笔记，项目数未变，原账号笔记对新账号不可见。此前 `gate345` 返回 HTTP 400。另用 `note_export_content.py` 比较新旧账户 ZIP，补齐整理记录的连接编号和逻辑占用，未写入凭据或整理会话编号。验证未知录制起点不伪造时刻，十处有偏移的时间戳按时间点比较一致，空值省略规则与旧版相同。带项目及文件的 `import_http.py` 也通过。记录见 `oldzip-347`、`notezip-347` 和 `import-347`。
