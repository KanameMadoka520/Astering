# Astering 3.0 技术架构与开发导览

Astering 基于 Vikunja 改造而来，保留上游版权与许可。本文介绍 3.0.0 公开发行版，面向自托管用户、集成开发者和贡献者。[上游项目说明](../README.upstream.md) · [许可证](../LICENSE)

## 运行结构

`server/` 是 Rust 服务，使用 Tokio、Axum、SQLx 和 PostgreSQL。`web/` 是 Svelte 5、TypeScript 和 Vite 构建的单页应用。配置 `ASTERING_WEB_ROOT` 后，Rust 进程可同时从该目录提供网页构建产物，并在同一站点提供 API。浏览器内的旧链接可交给单页路由处理，API、DAV 和静态文件有独立的路由边界。[服务启动](../server/crates/app/src/main.rs) · [路由装配](../server/crates/app/src/lib.rs) · [网页资源服务](../server/crates/app/src/resources.rs)

```mermaid
flowchart LR
    Browser["浏览器 / PWA"]
    Android["Android 原生容器"]
    Web["Svelte 5 单页应用"]
    SDK["会话、查询模块与生成 SDK"]
    App["Rust / Axum 路由与业务模块"]
    Identity["身份、能力与业务权限校验"]
    Chat["对话、执行、审核与事件"]
    Runtime["模型与语音协议适配"]
    PG[("PostgreSQL")]
    Files[("文件存储与加密会话目录")]
    Services["已配置的模型、语音与 MCP 服务"]

    Browser --> Web
    Android -->|"WebView 加载同一站点"| Web
    Web <-->|"同源 WebMessage"| Android
    Web --> SDK
    SDK <-->|"API v2 / 对话 SSE / 业务 WebSocket"| App
    Android <-->|"续期、听写、文字补传、通知"| App
    App -->|"HTML 与构建资源"| Web
    App --> Identity
    App --> PG
    App --> Files
    Identity --> PG
    App <-->|"内置工具及业务回执"| Chat
    Chat --> Files
    Chat --> Runtime
    App -->|"实时语音"| Runtime
    Runtime --> Services
```

旧 Go 服务、Vue 网页、Electron 客户端及原构建工具已归档到 [legacy/v2.7.1-aster.81](https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81)。[`veans/`](../veans) 是通过 HTTP 使用服务的独立 Go 命令行客户端。3.x 的构建直接读取 [SDK](../sdk/)、[公共资源与翻译](../assets/) 和[兼容资料](../compat/v81/)，无需检出旧应用。

部分 v1 接口通过 Rust 适配路由复用 v2 业务处理，另有 v1 登录和 WebSocket 等入口。兼容范围以实际路由和专项测试为准。[旧路由适配](../server/crates/app/src/legacy.rs) · [HTTP 兼容性](rewrite/COMPATIBILITY.md)

## Rust 工作区

以下十一个 crate 属于同一 [Cargo 工作区](../server/Cargo.toml)。常规自托管服务由 `astering` 二进制启动，库 crate 由该服务或独立转移工具复用。

| crate | 职责与源码入口 |
| --- | --- |
| [`astering`](../server/crates/app/src/lib.rs) | 装配路由、配置、业务模块、存储和后台作业。项目与任务、看板、工时、网盘、笔记、星图、DAV、通知及内置助手工具均在这一层接入。 |
| [`astering-identity`](../server/crates/identity/src/lib.rs) | 浏览器登录、会话与身份生命周期。项目 API 密钥、分享链接、DAV 凭据分别按各自适用的能力处理。 |
| [`astering-conversations`](../server/crates/conversations/src/lib.rs) | 私人对话存储、按账户建立的可重建历史索引。启用 `http` 后还负责设置、运行、审核、事件及自动化的 HTTP 与执行流程。 |
| [`astering-agent-runtime`](../server/crates/agent-runtime/src/lib.rs) | 无状态的模型和语音协议适配、出站连接、MCP 客户端与执行策略。宿主提供认证、持久化和业务访问权限。 |
| [`astering-project-core`](../server/crates/project-core/src/lib.rs) | 创建项目或私人筛选时初始化默认视图、看板列，并提供项目授权查询用的共享 SQL。 |
| [`astering-partial`](../server/crates/partial/src/lib.rs) | 解析沿用的 AutoPatch 请求格式。业务处理器在事务内读取和授权对象后，将补丁应用到允许编辑的字段。 |
| [`astering-richtext`](../server/crates/richtext/src/lib.rs) | 在传输用的 Markdown 和编辑器 HTML 间转换，保留任务清单等结构。业务调用者仍负责 HTML 净化。 |
| [`astering-postgres`](../server/crates/postgres/src/lib.rs) | 提供主服务和离线转移工具共同使用的 PostgreSQL 连接目标解析与检查。 |
| [`astering-records`](../server/crates/records/src/lib.rs) | 提供归档和转移使用的基线表、字段类型、记录表示与比对逻辑。 |
| [`astering-source-transfer`](../server/crates/source-transfer/src/main.rs) | 独立离线 CLI。读取受支持的旧 SQLite、MySQL 或 MariaDB 源，将记录转入 PostgreSQL 并复核目标数据。文件与隐藏目录也有迁移核对流程。 |
| [`astering-certificates`](../server/crates/certificates/src/lib.rs) | 没有上游 TLS 终止时可启用的单站点 HTTPS 模块，负责申请、续期和监听。 |

项目或任务操作从 API 路由进入对应业务模块。服务端先解析当前会话或该入口允许的专用凭据，再按项目归属、用户与团队授予的权限、继承关系和目标对象复核。分享链接仅覆盖指定项目。需要修改资源时，按业务路径在事务中读取并校验目标，使用参数绑定写入 PostgreSQL。普通业务 WebSocket 可收到通知、连接变化或项目授权变化等信号。数据库产生的相关信号使用 PostgreSQL 通知，客户端收到后按当前授权重新读取受影响的数据。[项目路由](../server/crates/app/src/projects.rs) · [任务路由](../server/crates/app/src/tasks.rs) · [访问控制](../server/crates/app/src/access.rs) · [业务事件协议](../server/crates/app/src/realtime/README.md)

## Svelte、SDK 与渲染

- [网页入口](../web/src/main.ts)挂载 [`App.svelte`](../web/src/App.svelte)。[页面导航](../web/src/core/navigation.svelte.ts)和[动态加载](../web/src/core/viewLoader.ts)负责深链接、分包加载与故障恢复。Vite 开发服务器将 `/api/` 转到本机 Rust 进程。[`vite.config.ts`](../web/vite.config.ts)
- [会话模块](../web/src/core/session.ts)为当前登录提供 SDK 实例、刷新处理、取消信号和 TanStack Query 缓存。项目查询放在 [`core/projects.ts`](../web/src/core/projects.ts)，对话接口放在 [`conversations/api.ts`](../web/src/conversations/api.ts)，其他模块沿用相应的查询封装。组件通过查询层共享服务端状态，编辑草稿独立维护。普通业务 [WebSocket 客户端](../web/src/core/events.ts)处理失效与补拉，对话流在自己的运行数据中合并快照、流式事件和操作回执。
- `@sdk` 指向 [`sdk/generated`](../sdk/generated)。修改接口要核对已有调用与兼容契约。有 SDK 变更时，将导出的规范文件设为 `ASTERING_OPENAPI_INPUT`，按 [SDK 说明](../sdk/)在 `sdk/` 运行 `pnpm generate:api-client`，然后检查生成差异和两端的类型。集成时可用部署端的 `/api/v2/openapi.json` 了解当站可用接口，生成覆盖可选模块的客户端则用离线完整规范。[`openapi-ts` 配置](../sdk/generate.mjs) · [兼容基线快照](../server/contracts/sdk-v81.json) · [完整规范导出](rewrite/SCHEMA-NATIVE.md)
- [看板](../web/src/board/Board.svelte)及普通工作页面由 Svelte 组件渲染。[编辑器](../web/src/editor)使用 Tiptap，与后端富文本转换及净化配合。[地形](../web/src/terrain/engine.ts)在 Web Worker 中计算几何，地形和[星图观测视图](../web/src/compass/StarLens.svelte)含按需加载的 Three.js 渲染路径。它们通过 [WebGL 资源管理模块](../web/src/graphics/webgl.ts)处理渲染器交接、页面隐藏和上下文丢失。涉及图形改动时同时验证可用渲染路径和静态后备界面。
- [Service Worker](../web/worker/sw.ts)按构建清单缓存公开的指纹资源。API、私人下载和业务草稿由各自的会话或业务模块处理。已安装的网页仍依赖服务器提供认证及私人业务数据。[构建与缓存接线](../web/worker/build.ts) · [安装与恢复](rewrite/INSTALLATION.md)

## 笔记协作与星图署名

[笔记模块](../server/crates/app/src/notes/README.md)按单篇文档授权。首页和私有编辑器不加载协作编辑引擎。打开共享笔记时动态加载 CodeMirror，浏览器把 UTF-16 区间变更和基础版本交给 Rust。服务按笔记串行确认权限与版本，将正文、变更摘要和幂等回执放在同一事务提交。WebSocket 仅提示需要刷新，客户端按当前身份重新取增量。在线光标仅存在进程内，离线后过期。

[共享书写指南](shared-writing.md)说明不同位置的修改合并、冲突比较和断线恢复。转录段由实际录入者署名，语音连接、未确认字幕和整理预览仍属于操作账号。星图保留空间与条目的权限交集，由服务写入每次修订的身份、来源和恢复版本。[星图权限](compass-data.md)

## 休养生息的数据流

[日记服务](../server/crates/app/src/wellness.rs)按账号分别存储餐饮、睡眠与复盘。只有餐饮使用逐人分享和单独的分析授权。点评按发起者选择模型。复盘先以同一数据快照计算本期、等长上期、趋势与有限摘录，由用户决定是否加入睡眠统计。提交时核对账号、模型接收方、偏好和统计版本。模型返回后再核对数据，单独保存结构化结果。出站请求期间不持有数据库锁。

[聊天工具](../server/crates/app/src/assistant/catalog/wellness_fields.rs)由独立的休养生息权限控制。交互会话可按需发现工具，自动化和子代理默认不提供这组工具。照片按已发送的附件标识关联校验。餐饮和饮水组合写入同一事务，保存操作编号，不把照片内容放进工具返回文本。

[餐食图库](../server/crates/app/src/wellness/gallery.rs)逐张暂存并在提交时校验归属、版本和完整顺序。保存后，数据库按顺序关联上传者的[网盘文件](../server/crates/app/src/drive/meals.rs)并记录内容摘要。餐食分享仅授权打卡中的读取，网盘文件编号仅对本人可见。每条照片读取请求都复核当前访问权。[分析模块](../server/crates/conversations/src/http/settings/service/wellness/album.rs)按模型窗口、实际编码字节和服务商的明确拒绝信号分组。图片结果只在内存中传给汇总步骤。长请求使用同一编号轮询进度，数据库中的操作记录保护已经发出的调用。重启不会重放可能已计费的调用。

[相机照片](../server/crates/conversations/src/camera.rs)按文件头识别 HEIC，限制像素、尺寸、并行解码和输出大小。网页原生解码可用时优先本地生成预览。兼容转换按请求的最长边返回 JPEG，缺省 4096 像素，转换接口不留存原件。模型、预览及原件下载各有自己的权限检查和体积预算。参见[使用与验收](wellness.md)。

## 个人原件与项目文件

[网盘](../server/crates/app/src/drive/README.md)按账户保存原件、首次来源、置顶、暂存及分类。[项目文件](../server/crates/app/src/drive/project_files.rs)在同一权限快照中按项目和原件聚合任务附件。项目成员使用任务下载接口，复用时在同一事务核对源附件、项目权限和目标任务。原件仍由上传者管理。[引用检查](../server/crates/app/src/drive/references.rs)也覆盖受限条目、聊天和历史保留，回收和清除都要经过服务端核验。参见[网盘说明](drive-library.md)。

## 阿罗娜、语音与存储

**阿罗娜。** 网页提交对话命令后，对话模块按账户和会话管理运行，使用 SSE 向同一会话发送增量事件。页面离开后，服务端运行可继续，用户可在会话中停止。模型协议由运行库适配。发生内置工具调用时，服务端通过应用实现的工具接口进入项目、任务、笔记或星图等业务逻辑。工具目录、运行策略、资源授权和写入审核各自独立校验。受控写入会准备提案并记录执行回执，审核续跑仍核对当前权限和数据版本。外部 MCP 连接及所选工具另行授权。共享模型或语音连接授予调用权，源账户仍持有原密钥，接收者仍使用本人的业务权限。[对话运行](../server/crates/conversations/src/http/runs.rs) · [内置工具实现](../server/crates/app/src/assistant.rs) · [共享连接](../server/crates/conversations/src/http/settings/share.rs) · [运行恢复](rewrite/ARONA-DELIVERY.md)

**语音。** [实时语音路由](../server/crates/app/src/live.rs)为阿罗娜听写和笔记分别挂载 `/api/v2/ai/speech/live` 与 `/api/v2/notes/live`。聊天听写用于当前草稿。笔记录音的最终文字以分段写入，正文和原始转录独立保存，离线补传通过 `client_id` 防重。语音导航由独立入口理解指令，查找当前用户有权打开的站内目标，临时字幕不能发起跳转。所选在线连接决定音频发送的目的地，Android 本机识别只补传文字。[网页语音](../web/src/speech) · [语音导航](../server/crates/app/src/live/navigation.rs) · [笔记分段](../server/crates/app/src/notes/segments.rs) · [语音专项](rewrite/VOICE.md)

**持久数据。** PostgreSQL 保存账户、项目和任务、文件索引与引用、私人及共享笔记、协作记录和转录等记录。配置的文件存储保存附件和网盘原件，网盘支持本机文件系统和显式配置的 S3 兼容存储。私人对话记录沿用文件根目录内的加密布局，历史索引可以重建。网盘原件归属、页面中的引用、任务附件权限分别管理。恢复要把数据库、文件和隐藏目录、远端对象（如配置）以及对应的稳定 `service.secret` 纳入同一个可核对的恢复计划。[网盘和附件](../server/crates/app/src/drive/README.md) · [加密会话目录](../server/crates/conversations/src/storage.rs) · [笔记数据](../server/crates/app/src/notes/README.md) · [归档入口](../server/crates/app/src/archive.rs)

## 同一账号的偏好同步

网页和 Android 共用[偏好同步层](preference-sync.md)。外观及通用设置继续使用账号设置接口。展示偏好由 `frontend_settings.astering_cloud_v1` 按字段合并。模型目录和模板由服务端分别校验版本，密钥不进入展示偏好。已有的 WebSocket 通过 `watch_preferences` 订阅本人设置变化，设备用自己的登录会话重新取值。录音过程保留原始连接。自动开麦、自动播报和临时工具授权只在原设备或会话生效。

## Android 与网站

Android 在 WebView 内打开用户手动确认的 HTTPS 站点。网页在同源顶层且满足标准 `/api/v2` 条件时探测 `AsteringNative`。原生侧只允许已选择的精确来源和主框架调用。桥接通过能力握手提供客户端设置、录音、语音播放和通知入口，并按当前站点、账号、会话和操作代次处理异步回调。[原生桥入口](../android/app/src/main/java/space/tcymc/astering/MainActivity.java) · [Svelte 桥接](../web/src/native/bridge.ts) · [原生会话](../android/app/src/main/java/space/tcymc/astering/NativeSession.java)

- 在线笔记听写由原生前台录音服务连接 `/api/v2/notes/live`。本机识别把待同步文字按站点和账号加密暂存，向 `/api/v2/notes/{id}/segments/import` 补传并等待服务端确认。[录音服务](../android/app/src/main/java/space/tcymc/astering/RecordingService.java) · [文字待同步队列](../android/app/src/main/java/space/tcymc/astering/TranscriptOutbox.java)
- 系统通知通过独立的只读设备授权、后台任务和通知快照工作。到点提醒由系统按已同步的数据处理。[通知同步](../android/app/src/main/java/space/tcymc/astering/NotificationSyncWorker.java) · [服务端设备通知](../server/crates/app/src/client_notifications.rs) · [桥接端点与验证](rewrite/ANDROID.md)
- 服务端和网页当前版本为 3.6.1。配套 [Android 客户端](../android/README.md) 为 `3.6.0-aster.85`，独立版本码为 85。APK 独立发布于 GitHub Release，客户端更新走正式 Release 的校验和系统安装流程。[Android 版本配置](../android/app/build.gradle) · [客户端更新](../android/app/src/main/java/space/tcymc/astering/AndroidUpdater.java) · [设备测试边界](rewrite/ANDROID-DEVICE.md)

## 自托管与升级边界

- 服务使用 PostgreSQL 保存业务数据，可按部署配置启用 Redis 共享限流计数。旧 SQLite、MySQL 和 MariaDB 属于离线迁移源。新安装先配置独立的空 PostgreSQL 库，通过同一版本的 `astering migrate init` 初始化。已有 .81 PostgreSQL 可按文档检查基线和增量迁移状态，再在维护窗口显式迁移。正常 `serve` 启动不会建表或升级。[迁移命令](../server/migrations/README.md) · [旧站迁移](rewrite/MIGRATION.md) · [其他源库转移](rewrite/SOURCE-TRANSFER.md) · [限流配置](../server/crates/app/src/traffic/README.md)
- 站点可由反向代理终止 TLS，也可按条件启用内置 HTTPS。代理应保留公开站点配置、长连接升级与流式传输，正确处理 SSE、WebSocket 及上传时间。运维探测区分 `/health` 和 `/ready`，切换前还需核对运行中任务、调度及外发回执，在同一时间只允许一个版本写入业务库。[反向代理配置](rewrite/REVERSE-PROXY.zh-CN.md) · [独立 HTTPS](rewrite/AUTOTLS.md) · [健康检查实现](../server/crates/app/src/health.rs) · [停机边界](rewrite/SHUTDOWN.md) · [切换与回退](rewrite/ROLLBACK.md)
- [旧站 Compose 扩展](../deploy/compose.astering3.yml)假设已经有经过核对的应用镜像和现有站点配置。新安装可从本机独立验证流程入手，部署时配置自己的持久卷、公开地址、数据库及外部服务。仓库现有运行模型以单应用进程为基准，部分取消和事件状态位于进程内。扩展多副本前需验证跨节点撤销、事件同步及后台作业协调。[隔离容器验证](rewrite/PREVIEW.md) · [旧站容器交接](rewrite/HANDOVER.md) · [后台作业装配](../server/crates/app/src/main.rs)

## 从哪里改、如何验

开始前阅读 [仓库约定](../AGENTS.md)与[长期开发准则](../.agents/docs/development-principles.md)。应用基础检查可在源码根目录执行。

```sh
(cd server && cargo fmt --all --check && cargo clippy --locked --workspace --all-targets -- -D warnings && cargo test --locked --workspace)
(cd web && pnpm install --frozen-lockfile && pnpm typecheck && pnpm test && pnpm build)
```

| 改动 | 优先复验入口 |
| --- | --- |
| 服务启动、接口装配与授权 | [Rust 路由测试](../server/crates/app/src/boot.rs)、[旧接口与规范校验](rewrite/COMPATIBILITY.md)、[身份测试](../server/crates/identity/tests)。覆盖成功、越权、撤权后再次访问及兼容调用。 |
| 路由、数据查询和可见交互 | [路由单元测试](../web/src/core/routes.test.ts)、[浏览器复现](rewrite/ROUTES.md)、[看板与排序复现](rewrite/BOARD-CHECKS.md)。在实际浏览器检查键盘、窄屏、错误恢复及权限变化。 |
| 对话、SSE 与业务状态更新 | [对话流单元测试](../web/src/conversations/live.test.ts)、[浏览器对话场景](../web/tests/arona-flow-lab.mjs)、[工作区同步复现](rewrite/ARONA-WORKSPACE-SYNC.md)。交叉检查首读、流式事件、回执以及保留的表单草稿。 |
| 存储、迁移或服务端集成 | 先构建对应二进制和前端，再按 [隔离实验入口](../tools/rewrite/lab)及[容器验证](rewrite/PREVIEW.md)准备合成数据。[网盘](../server/crates/app/src/drive/interop.py)、[笔记](../server/crates/app/src/notes/interop.py)和[回退演练](../tools/rewrite/rehearsal/rollback.py)均有独立脚本。 |
| Android 或同源桥接 | 阅读[安卓构建说明](android-client.md)并核对预先准备的离线运行资产。在 `android/` 运行 `./gradlew :app:testDebugUnitTest :app:lintDebug`，用[桥接浏览器脚本](../tools/rewrite/native/test.mjs)验证网页接线，系统录音、后台行为及通知按[设备清单](rewrite/ANDROID-DEVICE.md)验证。 |
