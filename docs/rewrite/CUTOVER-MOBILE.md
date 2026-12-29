# 手机浏览器的版本切换

既有切换验收在 1366 像素保持两个已经登录的页面，待请求排空后先从 `.81` 切到 3.0，再退回 `.81`。分别在旧页面向 Rust、Svelte 页面向 Go 新建一次任务，检查日历分片、会话与双向退出。空窗以 `/api/v2/info` 检查 GET 和 POST。[既有切换脚本](../../tools/rewrite/browser_cutover.py) · [安装与跨版资产](INSTALLATION.md) · [登录与权限](ACCESS-FLOWS.md)

## 当前构建的资产桥

`cutover-mobile-b` 用 `pw272` 复现跨版资产并集构建失败。候选 PDF 动态加载的 `NotoSansSC-Dz1u1FRy.ttf` 是 17,772,300 字节的公开内容哈希资源。旧构建把字体放在固定的 `/fonts/NotoSansSC.ttf`。新路径此前缺少对应的桥接白名单和 Nginx 类型。

资产桥复用发行包中的 PDF 字体文件名和 SHA-256 校验，Nginx 返回 `font/ttf`。新版构建为部分 JS、CSS 同时生成 `.br` 与 `.gz`。桥检查原文件、两个配对表示和大小后只复制原文件。`.br`、`.gz` 对应的单独 URL 返回 404。[资产桥](../../tools/rewrite/bridge_assets.py) · [发行包的预压表示检查](../../tools/rewrite/distribution/package.py)

`cutover-mobile-c` 的资产阶段用 `pw275` 实际通过。桥包含 446 份 `.81`、260 份去重后的 3.0 原始资源，总计 53,271,612 字节。PDF 字体的字节、`font/ttf`、`immutable` 与 `nosniff` 均核对通过。386 个预压表示 URL 各返回 404。`bridge-pw275-manifest.exit=0` 核对 261 个原始候选 URL 与 Worker 清单完全一致，386 个预压表示均未列入。`bridge-assets-fixture-a.exit=0` 覆盖双表示缺失、大小不合、未知资源类型和错误字体摘要。

## 在途操作

| 操作 | 已有证据与当前缺口 |
| --- | --- |
| 登录与任务描述 | 既有桌面流程覆盖切换后的普通写入、两版退出和旧懒载资源。单版编辑测试覆盖断网、保留草稿和冲突确认。新增手机验收将真实旧版编辑器、两次维护窗、Rust 409、第二登录的并发编辑及新旧草稿读取串在同一个回环来源和数据库。 |
| 上传 | 两版各自有慢上传、真实文件回读和写入后回执丢失证据。本轮另证 Rust 已提交、浏览器失回执后退回 `.81`。实际切换前尚未提交的请求仍需独立验证。需根据文件字节和数量核对，再决定是否重试。[任务附件](TASK-ATTACHMENTS.md) · [网盘流程](DRIVE-FLOWS.md) |
| 实时笔记录音 | 有实际合成音源、录音尾帧、正常停止、失权和音轨释放证据。还需在切换过程中让浏览器维持活动的录音和至少一次已确认分段，验证保留存量、限制未确认缓冲和重连、副作用去重，以及真正从前台转到后台再回来。事件替身和浏览器触屏模拟无法证明实体移动后台行为。参见[语音](VOICE.md)。 |
| 后台身份和运行内聊天草稿 | 会话续期、失效、旧标签退出已有独立覆盖。还需将到期或撤销安排在维护空窗内，核对 503 不被判作已注销，回切后拒绝旧身份。阿罗娜在途消息和文档刷新各有专测，普通内存草稿不能据此推断为冷刷新后自动恢复。参见[身份](IDENTITY.md)和[弱网导航](WEAK-NAVIGATION.md)。 |

手机描述流程仅使用现有测试镜像、只读合成基线的临时副本、临时文件根和本地 Nginx。Playwright 用 390 × 844 的触屏视口，同一浏览器只通过正常登录进入两个版本。维护期代理返回 JSON 503，冲突由另一个合成登录写入后由 Rust 实际返回。资源桥单独用真实 Nginx 请求取证。浏览器测试禁用 Service Worker，拦截只允许回环来源。Worker 的覆盖见既有切换验收。

`cutover-mobile-k-draft.exit=0`。在 Chromium 实测两次维护和两次换版。编辑请求按顺序得到 503、409、200、503、200。旧版编辑器自动保存遇维护空窗时保留草稿，3.0 用同一浏览器的登录打开同一任务并读取这份草稿。并发修改后，当前页面展示服务端正文与本机草稿，用户核对并确认才保存。第二次 503 后，Svelte 原文档将当前输入切到可复制的只读状态。退回 `.81` 后，任务展示最近已确认版本并提示有草稿，直到点击「恢复并保存」才发一次写入。以真实 API 核对正文更新，本机已保存草稿被清除。证据目录含旧版 503、新版 409、新版草稿保护及旧版恢复入口四张截图。

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate270
. "$L/pw-env"
flock "$L/heavy.lock" flock "$L/port13456.lock" tools/rewrite/lab run \
  nice -n15 python3 -Bu tools/rewrite/browser_cutover_mobile.py \
  "$L/board/bundles/pw275" "$L/cutover-mobile-replay" --scenario draft
python3 -B tools/rewrite/bridge_assets_test.py -v
```

上传场景使用 `--scenario upload` 和新的证据目录。`cutover-mobile-k-upload.exit=0` 在相同的 Chromium 触屏条件通过。Rust 返回真实 201 后暂缓交付回执，确认维护空窗开始才中止浏览器接收。原 Svelte 页面显示回执无法确认，未提供普通重试。退回 `.81` 后，原 Svelte 页面核对到同一附件，旧版新开的页面也显示它。全程一次 multipart POST、一个附件，通过 `.81` 下载的字节与原件一致。证据目录包含回执仍在途、回执丢失和旧版回读三张截图。

实时笔记录音的后续验收可复用隔离 TLS 识别器和合成麦克风，先记录确切的已保存分段 ID，再在另一段只有临时字幕时真实断开上游。分别检查默认和明确允许后台录音两种模式，记录实际 `visibilitychange`、WebSocket 结束、重连次数、音轨释放和数据库分段数。两个浏览器端都有有界重连、清空临时字幕与防止重发已发送音频的逻辑。已有测试与源码无法证明这些条件在真实切换和移动系统后台同时成立。[隔离识别器](../../tools/rewrite/private_realtime.py) · [.81 录音](../../frontend/src/composables/useLiveNoteRecording.ts) · [3.0 录音](../../web/src/notes/capture.svelte.ts)
