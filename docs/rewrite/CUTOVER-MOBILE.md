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
| 上传 | 已验证 Rust 提交后浏览器丢失回执，以及 `.81` 仍在上传时遇到停服这两类切换。用附件 ID、数量和下载字节分别核对。[任务附件](TASK-ATTACHMENTS.md) · [网盘流程](DRIVE-FLOWS.md) |
| 实时笔记录音 | 已验证活动录音在 3.0 暂停和恢复时保留已确认文字、续传尚未发出的音频及避免分段重复，再退回 `.81` 核对。跨到 Go 时保持一条活动录音、实体手机后台运行及系统返回仍需分别验收。[语音](VOICE.md) |
| 后台身份和运行内聊天草稿 | 已验证跨版到期、撤销、维护期续期以及旧标签退出。阿罗娜在途消息和文档刷新各有专测，冷刷新后的普通内存聊天草稿仍缺切换证据。[身份](IDENTITY.md) · [弱网导航](WEAK-NAVIGATION.md) |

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

### 源版上传还在传输

`cutover-mobile-incomplete-b.exit=0` 使用 `pw275`、`gate277` 和 390 × 844 Chromium。旧版选择 384 KiB 的合成文件，以约 24 KiB/s 向回环代理上传。停服前观察到 4% 传输进度。空窗内原 multipart POST 收到代理真实 503，旧页面留在原文档并显示失败。按 Nginx 的请求体缓冲配置，该进度表示浏览器正在向代理传输。

3.0 打开任务后查到零附件。使用者重新选择文件并明确开始上传，得到真实 201。回到 `.81`，真实 API 和旧页面均只找到一个附件，附件 ID 与 3.0 一致，下载字节逐一匹配。浏览器记录全程只有两次 multipart POST，各对应一次用户操作。用 `--scenario upload-incomplete` 和新的证据目录复跑。

### 到期和撤销

`cutover-mobile-session-d.exit=0` 使用相同构建和触屏视口。三个浏览器上下文均从 `.81` 的真实登录开始。第一段空窗内只将一个合成会话的最后活跃时间置为 45 天前。该会话迁入 3.0 时收到真实续期 401（16003），新旧标签同时清除会话。

剩余两枚 Rust 签发的 16 秒访问令牌实际到期。试验把服务端真实返回的详情 401 暂留到第二个空窗再交给网页，两个续期请求因而都收到代理真实 503。两份原文档均保留登录和详情重试入口。其中一个会话由另一次登录通过真实会话 API 撤销。退回 `.81` 后，有效会话在原 3.0 页面续回同一 SID 并打开受权详情。被撤销的会话收到真实续期 401（16002），两版标签再次同时清除。此测试屏蔽实时通道，以独立验证 HTTP 续期和同浏览器标签的状态。用 `--scenario session` 和新的证据目录复跑。

### 活动录音和已确认分段

`cutover-mobile-voice-b.exit=0` 使用相同构建和触屏视口。从 `.81` 正常登录并打开一份合成笔记，再在 3.0 文档用 Web Audio 合成麦克风和真实 AudioWorklet 录音。浏览器至 3.0 和 3.0 至识别器都使用真实 WebSocket。Rust 通过按账户和连接配置的固定地址及测试 CA 连接隔离 TLS 识别器。维护窗真实终止 Rust 服务和正在使用的 WebSocket，随后恢复同一个 Rust 服务，用户停止录音后退回 `.81`。

第一次发出的语音已确认，恢复时保留分段 ID 和正文。第二次语音在断开前只有临时字幕，页面清除预览并提示检查可能缺失的尾句，持久分段仍为一条。空窗中新采的音频显示约 1.0 秒待传，传输字节保持不变，麦克风音轨仍活跃。恢复后用两个测试频段核对，首条 WebSocket 上的低频语音未重发，第二条 WebSocket 只发送空窗采集的高频语音。两段持久分段属于同一次录音，ID 不同且时间不重叠。停止后音轨已释放，退回 `.81` 后实际 API 与页面都能读到原来两条分段，正文各有一次对应追加。

真实断线中，已经发给服务却没有持久化确认的尾句仍可能缺失。试验刻意让识别器停在中间状态，页面能提示这一情况。固定的 `.81` 没有 3.0 的隔离私有识别器接入配置，此项只验了 3.0 实时重启和 `.81` 回读。实体设备锁屏、前后台切换、音频焦点和系统返回仍单列。用 `--scenario voice` 和新的证据目录复跑。[隔离识别器](../../tools/rewrite/private_realtime.py) · [.81 录音](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/composables/useLiveNoteRecording.ts) · [3.0 录音](../../web/src/notes/capture.svelte.ts)

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate277
. "$L/pw-env"
scenario=session
run="$L/cutover-mobile-${scenario}-replay-$(date +%s)"
status=0
flock "$L/heavy.lock" flock "$L/port13456.lock" tools/rewrite/lab run \
  nice -n15 python3 -Bu tools/rewrite/browser_cutover_mobile.py \
  "$L/board/bundles/pw275" "$run" --scenario "$scenario" > "$run.log" 2>&1 || status=$?
printf '%s\n' "$status" > "$run.exit"
```

## 切换期间的词表

`pw340aqa` 首轮切换三组都在资源并集阶段因 `ar-SA-D2E0nzYK.json` 停止。原工具按设计只批准过表情数据。现在额外接受列表中的 30 种语言，核对 Vite 源文件、输出路径的八位指纹、完整集合与每份源文件的逐字节内容。旧候选不含词表时仍可通过。有一项词表就要求整组齐全。通用 JSON、缺失映射、伪造内容和错误指纹长度仍拒绝。HTML、Worker、凭据和 API 响应不能进入并集。

`asset-bridge-340` 四例通过。用同一候选包的页面重跑，`cutover-draft-340qb`、`cutover-history-340qb` 和 `automation-run-cutover-340qb` 退出 0。三次都包含旧版 446 份和新版去重后 299 份静态资源，共 55,390,036 字节。真实 Nginx 为全部词表和表情返回 JSON MIME、nosniff、Vary、缓存策略，identity 及 gzip 还原后逐字节相同，缺失返回 404。三组分别覆盖草稿、窗口与完整历史切换、跨版本重试自动化。已打开的页签仍可能在回退后请求未用过的词表，保持资源并集直到这些页签退出。

直接访问候选时，公开词表通过同源、无凭据的 HTTP 缓存请求。私有 JSON 不进入 Service Worker，也不因扩展名被延长缓存。`lang-login-340qb-*` 读取法语词表的 Resource Timing。Chromium 与 Firefox 首次报告传输 17,720 字节，再选和刷新为 0。WebKit 的无持久化上下文在三个阶段均传输约 17.8 KB。`dic-340-baseline` 与 `dic-340-fingerprint` 各用同一 Nginx 计数，对比原缓存头和只为法语带指纹资源设置一年 immutable 的临时试验。两组在包含重试和切换的整段脚本各出现五次 200，未观察到后者减少请求。没有扩大常规部署缓存范围，不据此推断真机 Safari。

## 自用包 358 补验　2026 年 12 月 30 日

实测使用 3.0 运行提交 `3fbcffdfa973`、`opt357` 和 `pw358arelease`。启动前后比对后端二进制和前端逐文件清单。每个流程使用相互独立的数据库副本、文件根、反向代理和浏览器上下文。不使用生产数据。实体安卓仍见[真机待验项](ANDROID-DEVICE.md)。

- 首次 7 项通过 6 项。WebKit 的附件场景在旧版登录后的第二次整页跳转遇到浏览器请求错误。单项重测又发现 WebKit 的 `route.fetch()` 对原生 Blob 上传返回 422。用内存中的同一张 203 字节表单独立对照，WebKit 原生与 Chromium 两种方式均送达 203 字节，WebKit 经过转发后服务器收到空正文，日志为 `transport358b`。首次启动这个探针时本地 WebKit 导航失败，使用浏览器测试工具相同的代理解析环境后完成四项对照。
- 过渡测试 `touch-cutover358-t` 等到旧版工作台显示再跳转，WebKit 两项仍在旧版跳转过程中失败。原请求缺少精确响应，不能追溯具体原因。新脚本直接访问受保护的任务链接，由旧版完成登录后的导航。成功判断仍要求旧任务描述正确，且未捕获的浏览器错误列表为空。
- `touch-cutover358-u` 在新脚本覆盖的 5 个场景全部通过。Chromium 与 WebKit 各复核编辑草稿和回执丢失。真实描述保存均依次返回 503、409、200、503、200。WebKit 在原生上传的回调处暂留结果，Chromium 仍使用网络转发和中止。两个浏览器都需等真实 201、服务器只有一份附件和浏览器只发出一次 POST，再在另一次维护 503 后令应用收到错误。回退后核对附件编号与全部字节。Chromium 另测了 .81 上传 384 KiB 文件至 4% 时暂停服务，没有残留附件。用户显式重选后回退，读到唯一一份完整文件。
- `cutover-mobile-358r-chromium-voice` 与 `cutover-mobile-358r-chromium-session` 使用独立脚本，首次均通过。模拟语音对端给不同时间段返回相同短句，依据编号、接收的音频、时间及正文次数核对只补传一次。已发给识别端但未确认的文字仍可能缺失，保留人工检查提示。会话用例在旧版启动按只读页面提示重载一次，实际验证闲置到期、维护期间续期失败及主动撤销后不再获准访问。

复验时为每组设置独立目录名。指定测试构建，载入本机 Playwright 环境。下面以 WebKit 丢失回执为例，其他组合见上文。

```bash
export ASTERING_TEST_PROFILE=opt357 ASTERING_LAB_DIR="$L"
out="$L/cutover-mobile-verify-$(date +%s)"
flock "$L/interactive.lock" flock "$L/port13456.lock" tools/rewrite/lab run \
  nice -n15 python3 -Bu tools/rewrite/browser_cutover_mobile.py \
  "$L/board/bundles/pw358arelease" "$out" --engine webkit --scenario upload
```
