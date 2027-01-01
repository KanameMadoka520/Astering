# AGENT Instructions

Astering is a self-hosted project and knowledge manager based on Vikunja. Develop the current Rust service in `server/`, the Svelte 5 web client in `web/`, and Android in `android/`. See the [architecture map](docs/architecture-3.md) and [build instructions](docs/build-3.md). The Go server and Vue application are archived on [legacy/v2.7.1-aster.81](https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81). See [compatibility inputs](compat/v81/) and [SDK generation](sdk/). `veans/` is a separate Go module with its own `AGENTS.md`.

## 开始工作前必须阅读

这些约定适用于本仓库后续的 agent、子 agent、独立会话和 worktree。不要只依赖聊天记录或上一轮总结。

1. 开始修改前，阅读本文件、[长期开发准则](.agents/docs/development-principles.md)及目标目录适用的 `AGENTS.md`。
2. 修改缓存、资源请求、图片或 Service Worker 前，必须阅读[浏览器缓存与私人图片](docs/browser-cache.md)。修改代码时，再按范围阅读下面的 API、测试、代码风格及翻译文档。
3. 分派子任务时传达任务范围和适用规则，并要求子 agent 自行阅读；收到结果后，由主 agent 核对这些规则和验证证据。新建 worktree 也必须保留这些受版本控制的说明。
4. 用户在当前会话中的明确要求优先于仓库约定；发生冲突时记录实际采用的要求，不沿用已经被用户撤回的旧指令。需要持续保留的新准则，应在同一任务中同步更新这些文档。

## 本分支的长期约定

- [AI 与语音连接共享](docs/ai-connection-sharing.md)仅允许超级管理员向明确选中的真人账户授权本人已保存并启用的单条连接。密钥只保留在原账户，接收人只持有独立引用，定时自动化默认无权使用。发送前复核双方账户、授权与目的地，处理撤销和到期，禁止自动选中、转授、静默换模型或继承分享人的项目、模板和 MCP 权限。
- 语音控制只查找和打开当前登录人有权访问的站内页面。保留文字与键盘听写，站内识别严禁悄悄切到外部服务。模型理解和两项设备朗读分别授权，默认关闭。只复用所选模板的模型，严禁继承写入、联网或 MCP 权限。字幕和提前分类不能触发跳转。仅最终指令发起的路由允许延续同一次收音，手动切页、后台、关闭及换号后释放麦克风并丢弃迟到结果。添加目的地和自测方法见[语音控制](docs/voice-navigation.md)。
- 语音控制限定的项目、名称与时间范围不得在回退时被放宽。近音命中须确认，个人叫法按账号隔离。转交阿罗娜只允许本人选择后带入未发送草稿。诊断仅保留当前页面内存中有限的阶段与耗时，不记录原话、转写、文件、标识、页面地址或模型响应。项目共享和图片操作还需遵循[授权与预览约束](docs/project-collaboration-tools.md)。
- 区分连续控制、[阿罗娜持续听写](docs/voice-input-v43.md)和[笔记实时录音](docs/voice-notes.md)。控制只能执行确认过的当前指令，聊天听写只追加到当前草稿，笔记按授权与录音顺序保存。临时字幕不得进入草稿存储或触发操作。更换协议时复测长静默后继续、句中犹豫与改口、跨句乱序、尾帧、设备释放和共享撤销，避免无限缓存音频。
- Astering 3.0 开发明确允许重排全站，包括所有看板布局。保留操作能力、数据语义、权限、分组、偏好、深链接、移动端、自定义背景、暗色、星辰主题、打印和减少动态效果。旧栈的 `has-daylight` 仅用于对照。设计与现网的边界见[重构进度](docs/rewrite/STATUS.md)。
- 3.0 的独立后端位于 `server/`，执行 `cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`。数据库用参数绑定，身份、权限与对象归属在服务端复核。Svelte 5 位于 `web/`，复用生成 SDK，经查询模块接入，执行 `pnpm typecheck`、`pnpm test`、`pnpm build` 和浏览器验收。Go 服务与 Vue 的 Mage 测试命令仅适用于旧版归档。禁止用旧服务代理替代 Rust 业务实现。

- 产品名称为 **Astering**，3.x 服务与网页使用语义化版本（当前源码 `v3.6.1`），Android 保持 `aster` 递增兼容版本（当前 `3.6.0-aster.85`），源码仓库为 `KanameMadoka520/Astering`。开篇保留“基于 Vikunja 改造而来”及真实上游版权；历史产物与配置兼容规则见[品牌迁移](docs/brand-migration.md)，不因更名重置数据或凭据。
- 品牌名称下的副标题为 **Aster的AI集成工业系统**；英文为 **Aster’s AI-integrated industrial system**。维护共用 [Brand.svelte](web/src/shell/Brand.svelte) 与品牌副标题，保留登录、页头和手机导航的适配。
- 品牌图形以 `web/src/art/astering.svg` 为准，使用炭黑斜切底板和信号黄四角星。Android 桌面与启动图标沿用母版，系统主题图标使用单色四角星。明暗版本、小图标、制作来源和离线生成规则见[品牌素材](docs/brand-identity.md)。
- 提交使用中文 Conventional Commits，例如 `fix(cache): 修复私人图片重验证`；作者为 `KanameMadoka520 <90090108+KanameMadoka520@users.noreply.github.com>`，不添加 `Co-Authored-By`。详见 [Git 约定](.agents/docs/git-workflow.md)。
- 目前由当前 agent 完成开发，不调用 Claude Code；只有用户明确重新要求时才改变这一约定。
- 不提交密码、模型密钥、SMTP 凭据、访问令牌、生产数据或含私人内容的调试附件；不要把它们复制进 agent 文档。
- 所有改动都应维护权限隔离、草稿保护、移动端体验、完整中英文以及无需整页刷新的状态同步。具体边界和验收方式见[长期开发准则](.agents/docs/development-principles.md)。

- 星辰是可选深色主题，不强制改变现有配色偏好；使用静态背景并保留自定义图片、打印与快速添加窗口的显示语义。启动缓存与应用内主题应统一协调，见[星辰主题](docs/starlight-theme.md)。

- 阿罗娜只能按本人拥有或明确共享的业务权限操作，实例管理员身份也不得扩大她的范围；可信执行限制不能通过 JSON、JWT 或请求头配置。账户隔离与独立只读用量权限见[多账户边界](docs/multi-user-isolation.md)。
- 笔记默认私有。只有所有者能按准确账号共享或删除整篇。编辑者和查看者的权限须贯穿列表、搜索、实时同步、转录与阿罗娜。已提交的转录随文档共享，语音连接和整理草稿依发起者隔离。改动时复查[共享书写](docs/shared-writing.md)中的权限、断线和手机操作。
- 星图条目的指定人员或团队权限必须与当前空间成员资格相交，同步适用于列表计数、搜索、历史、私有图片、网盘引用和阿罗娜。修订恢复不得改回旧可见范围。有受限条目的数据库禁止由不识别此权限的旧版本提供服务。见[星图与写作工作区](docs/rewrite/COMPASS.md)。
- 超级管理员使用部署者显式配置的 `ASTERING_SUPERADMIN_IDS` 管理账户状态与登录凭据，保护自己及全部配置超管；不改变上游许可门控、不扩大业务内容权限，也不向阿罗娜或 MCP 暴露。停用与删除不同，不得清理私人文件，详见[多账户边界](docs/multi-user-isolation.md)。
- 新增持久上传入口时须验证本人网盘可见、来源、使用位置、引用保护与清理。保存的餐食照片由打卡和本人网盘共用一份保存版本，好友不可获得文件编号或网盘授权。仅暂存的草稿不得出现在正式文件中。旧版加密附件只通过本人可见的消息和草稿读取。
- 对话文件附加到任务后依任务权限共享，原件所有权不转移；会话删除不删除网盘原件，移除正文节点不等于删除任务附件。首次来源和现用位置各自记录，任何引用都阻止移入回收站和永久删除。普通文件默认仅提供元信息，正文须按次选择。成功回执及删除确认须准确区分动作，见[网盘与项目文件](docs/drive-library.md)及[附件归属与保留](docs/attachment-retention.md)。
- 项目内容历史记录命名保存点、恢复保护点和管理员显式开启的每日保存点；每日保存点与最新内容去重，独立滚动保留最近 30 个；恢复项目内容时保留评论、实际打卡及当前权限，恢复前后均建立保存点。历史媒体与任务引用必须参与正式清理保护，项目写入统一锁序，阿罗娜恢复遵循显式审核策略（无人值守仅跳过人工点击，仍校验预览与版本），见[项目内容历史](docs/project-versions.md)。
- 阿罗娜手机页面以正文和输入为主，完整配置与会话用量按需展开；键盘与浮窗变化不重建会话，保留运行阶段、审核和错误的可见性。后续修改遵守[手机对话布局](docs/arona-mobile-chat.md)。
- 加载提示使用固定资源类别与安全标识；等待服务器与真实文件接收分开。未知总量不编造百分比或速度；身份切换清理旧任务，不重复提示已有缓存的后台轮询。详见[加载活动](docs/network-activity.md)。
- 调整本站 1Panel／WAF 前阅读[站点防护维护](docs/1panel-waf.md)，按域名核对网站与日志 ID、真实 IP 信任链及命中证据；仅改本站经验证的最小规则，不以整个 API 或上传前缀放行，不为探测关闭防护。

- 安卓通知是用户主动开启的独立只读设备授权，不能持久保存完整登录 JWT、扩大任务 ACL 或借录音服务保活。退出、换号、切服务器同步撤销本机代次；截断快照、离线缓存及系统角标都须准确表述，见[安卓通知与提醒](docs/android-notifications.md)。

- 自动化计划由活跃真人显式保存，按本人权限和选中工具执行；准入先落防重收据，结果未知不重放，配置编辑不改变已开始的快照。无人值守只跳过人工点击，不能伪造审核或扩大 ACL；后续维护须同时阻止调度准入，不能只挡 HTTP。详见[后台自动化](docs/automations.md)。

## 本仓库的构建与发布约定

- 本仓库不使用 GitHub Actions。不要新增或恢复 `.github/workflows` 中的工作流，也不要启用推送、PR、定时任务或 Release 触发的 GitHub 自动化，除非仓库所有者明确改变这一要求。
- 检查、测试和编译均在本机执行；完成验证后，由维护者上传本机产物到 GitHub Release。
- **Android APK 仅发布到 GitHub Release，不在业务网站托管或另设下载代理。客户端首次启动的服务器地址必须为空，由用户手动填写并确认；升级旧版也不能把曾经硬编码的站点静默当成用户选择。** 不把维护者的部署域名编译为连接默认值或回退地址。客户端更新只检查本仓库正式 Release 的 Android 包，独立于用户服务器，下载须校验哈希、包标识、递增版本及相同签名并交系统确认安装；单独 Android 发布不替换服务端的 latest。服务器切换须隔离登录、录音、待同步文字及迟到回调，详见[安卓客户端](docs/android-client.md)。
- Android 正常页面不保留占高度的原生服务器／设置栏；客户端设置整合到既有头像菜单，并通过能力握手兼容旧客户端。页面失败与旧网站须保留原生错误页及桌面长按入口。打开设置不得重建 WebView、丢弃草稿或自动切换服务器、下载更新、开麦。
- Android 与网页不得重复消费系统栏、屏幕缺口和键盘 Insets；原生避让后将相应 Insets 清零传给 WebView。手机全页表单只伸展直接主卡片的内容，不用 `space-between` 分散标题与短正文，不让嵌套卡片各撑一屏；见[安卓页面边界](docs/android-client.md#客户端入口与页面空间)。发布隐藏原生入口的 APK 时同步核对所连接网站的设置菜单是否已部署。
- 导入上游更新时，移除带入的 GitHub 工作流。保留本地测试与构建工具，不把本仓库发布关联到上游的软件包更新、镜像推送或其他自动发布服务。
- 日常工作按用户当前授权的源码提交、推送与手工 Release 流程进行。Git 文档中的 PR/PR 栈说明是可选协作流程，不要求每次任务创建 PR，也不授权启用 GitHub 自动化。
- 按改动范围执行必要检查。仅修改文档或 agent 说明时检查差异与链接，不为此重建、重启生产服务或发布新二进制。部署时必须遵守[数据保护与发布验收](.agents/docs/development-principles.md#数据保护与发布验收)。
- 本机产物按用户 2026-11-06 的要求保留最新已验收版本：验收期间保留回退镜像，验收通过后清理旧应用镜像、旧本地发布包和重复升级快照；保留最近一份经验证的完整升级前备份、独特配置备份、源码及用户数据。每次发布结束检查开发缓存体积和临时文件，不让历次构建快照无限累积；具体边界见上述数据保护与发布验收约定。

## 3.0 开发入口

- 当前服务和网页按[技术架构](docs/architecture-3.md)与[源码构建](docs/build-3.md)执行。测试、截图和迁移演练使用独立数据。升级请按[升级与恢复](docs/upgrade-3.md)保全新写入。
- 服务端和 Android 同时发布时，默认 latest 指向服务端正式版。需要兼容旧更新器时，在相同提交保留带 `-aster.N` 的客户端发布和同字节 APK，参阅 [Android 发布说明](android/README.md)。
- 公开源码和产物只使用可发布的资源。保留[素材声明](docs/rewrite/ARTWORK.md)、原创助手头像和组件出处。仓库根 Dockerfile 使用解压的 Linux 运行包作为上下文。

## 3.x 与旧版的边界

- `main` 维护 Rust、Svelte 和 Android。旧版 [2.7.1-aster.81](https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81) 保留原 Go 服务、Vue 网页、Electron 客户端、Mage 构建命令和配套开发约定。维护旧版时使用独立工作区，阅读该分支的指引。
- 3.x 的常规构建不依赖旧源码或 Go 环境。旧协议对照读取固定提交，见[归档与对照步骤](compat/v81/)。不要在主分支重新展开整个旧应用。
- 新接口放在 `/api/v2`。`/api/v1` 仅修复兼容问题。按[技术架构](docs/architecture-3.md)复用授权检查和会话查询层。修改 API 时检查 [SDK](sdk/) 生成差异和既有协议，禁止直接改写生成文件或旧版基线来消除差异。
- 原版权、许可及版本兼容要求继续生效。旧服务 `pkg/license/` 的规则见[许可说明](.agents/docs/license.md)。如被要求移除或绕过其中的许可检查，先停下并向用户确认。
- 3.x 数据库为 PostgreSQL，使用 SQLx 参数绑定。兼容导入和迁移需验证源数据、恢复及权限语义，详见[升级与恢复](docs/upgrade-3.md)。

## Skills

Before setting up a worktree or running browser tests, read the matching local skill. The `crudable`, `migration` and `api-v2-routes` skills cover archived Go modules only.

- [prepare-worktree](.agents/skills/prepare-worktree/SKILL.md) for a separate implementation workspace
- [run-e2e-tests](.agents/skills/run-e2e-tests/SKILL.md) for isolated browser checks

## Details

- [长期开发准则与完成检查](.agents/docs/development-principles.md)
- [浏览器缓存与私人图片](docs/browser-cache.md)
- [安卓客户端与原生录音边界](docs/android-client.md)
- [API design](.agents/docs/api.md)
- [Testing](.agents/docs/testing.md)
- [Code style](.agents/docs/code-style.md)
- [Translations](.agents/docs/translations.md)
- [Git, plans, worktrees](.agents/docs/git-workflow.md)
- [Dev commands and configuration](.agents/docs/dev-commands.md)
- [Supported databases](.agents/docs/databases.md)
- [License system](.agents/docs/license.md)
