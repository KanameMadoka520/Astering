# Astering 3.0 交接

当前阶段为隔离开发。线上继续使用 v2.7.1-aster.81，提交 e85623b711d479b37246e5506ee29a90e5fa9dee。Android 对照版本 2.7.1-aster.78。不得用本分支的开发版本替换站点。

## 2026-12-27　基线

- `python3 tools/rewrite/inventory.py` 核对 [369 个客户端方法](PARITY.csv) 的标识、方法、路径与基线行号，并重建[静态索引](BASELINE.csv)。索引是源码线索，尚须复核动态注册、开关、工具生成、授权、事件与集成测试。SDK 行仅在正常、拒绝、异常和副作用均有证据时才能标为已验证。
- 无第三方配置的 .81 隔离容器给出 355 个 OpenAPI 操作，和 SDK 差的 14 项为 OpenID、Unsplash、Microsoft To Do、Todoist、Trello。完整规范来自 `NewCanonicalAPI`，不得仅用默认配置导出的子集覆盖 SDK。
- 核对基线镜像版本、提交及健康状态。独立内网运行 .81 与 PostgreSQL 18.7。实例以全新库启动，使用合成账户与四组项目，另有空收件箱。已从旧库导入候选库，保留单独认证测试库。尚未进行生产副本演练。
- YHMX 参考基线 bf356537acc4a16eaa1f3c57a5946316db4f0755。在本机从锁文件安装并构建，Chromium 1440、390 和 320 宽体验首页与转盘，320 使用减少动态和禁用 WebGL。此结果只描述参考站。
- 运行环境与验证记录见 [BENCHMARKS.md](BENCHMARKS.md)。接下来接通真实登录、项目鉴权、看板分页、跨栏与任务回读，比较两版布局。同步测试加密会话目录和长会话更新。

## 恢复顺序

先核对 Git 分支和工作区、隔离服务、测试进程和已完成的日志。恢复现有测试库前确认身份，勿覆盖取证数据。执行书和 SDK 原表位于本机私有工作记录目录 `astering-3-brief`。下一阶段需要逐步建立验证过的数据迁移、恢复与上线流程，完整验收前不进行生产切换。

## 2026-12-27　隔离端到端第一组

- 工作分支 `feat-astering-3`。首组提交覆盖身份、加密会话目录与附件、Rust 项目和手动看板的读写、Svelte 登录与换号、工作台、项目目录及两套看板。身份、会话与交互验证分别在 [IDENTITY](IDENTITY.md)、[CONVERSATIONS](CONVERSATIONS.md)、[BOARD](BOARD.md)。前端使用原 .81 SDK 和独立会话查询缓存。当前代码仅用于隔离验证。
- `ASTERING_WEB_ROOT="$PWD/web/dist" tools/rewrite/lab run server/target/debug/astering` 在本机回环启动。执行 `tools/rewrite/lab run python3 tools/rewrite/board_http.py`，验证读写边界、冲突、跨视图、容量、并行创建、授权和大看板翻页。脚本会往候选库增加数据。旧库只供对照。新建干净实验可重新指定独立 Compose 项目和卷，不可覆盖已有试验库。
- 构建 Web 后执行 `cd web` 和 `../tools/rewrite/lab run node tests/journey.mjs`，环境变量 `ENGINE` 可选 chromium、firefox、webkit，`BROWSER_PATH` 可指定该引擎的本机启动器。每个引擎各 4 种组合，分别是 1440 多列、1440 目录、390 多列、320 目录。运行中的测试不会连接正式站点或向任何外部站点发出业务请求。
- Chromium、Firefox 和 WebKit 三引擎 12 组通过。覆盖登录、工作台、项目、建卡、打开详情、浏览器返回、移动菜单、刷新后校对目标栏、标记完成、设备记住、切换到无权限用户、重访原地址拒绝、切回及退出。WebKit 使用工作目录内的运行库与软件 EGL。本组用真实前端构建和 Rust debug 进程，不宣称正式性能或手机真机通过。首次实际联调暴露错误使用 PUT，已改用生成 SDK 的 patchTasksRead 和 patchProjectsRead。移动端远端列未挂载须先选择目标站点再检查。
- 旧栈定向回归 `mage test:e2e "tests/e2e/project/project-view-kanban"` 37 项通过。首次构建被外层进程中止，复用构建后再跑，按实际退出码核对。工作日志在本机 a3 下 e2e-81-b.log、board-http.log、journey-chromium.log、journey-firefox.log、wkdebug、journey 各浏览器截图。早期失败证据不能作为成功结果。
- 当前缺口包括任务/项目完整筛选与写入副作用、旧版 API 和认证提供商、后台事件与日程、实时撤权、Android 等。服务公开信息、错误信封、归档及其他受限分支尚未逐个对照。未覆盖的业务和 24–72 小时验收禁止标记完成。下一步接入三维场景和项目新建、完成及历史。

## 2026-12-27　项目树、历史、协作与会话

- Rust 项目初始化及完成 7fd8155ff、项目移动和整支归档 64cb13a8b。对进入过共享项目的整个分支验证移动前后的访问权，并在单一事务重建闭包表的跨分支路径。拒绝自指、循环、非管理员移动、给归档父项目恢复子项目和归档所有者的默认项目。并发互移只有一个方向提交。项目完成不改变任务和子项目。
- 在本机实验环境下依次执行 `tools/rewrite/lab run python3 -B tools/rewrite/脚本名.py`。脚本名分别用 project_http、tree_http、history_compare。前两组增加合成测试数据。第三组用两个未改动的大项目 ICE、ATLAS 分别比较 .81 和 Rust 的历史与计划 API，跳过主机名相关的 $schema，比较数值、字段、数组及顺序，UTC、上海、纽约、第二页和选定日期共 20 组匹配。补测闰日、重叠区间、全天、不完整和错误区间保留合法截止点。
- Svelte 项目创建、快捷编辑、移动、完成和恢复。项目目录按归档状态分组。实测 320 宽时编号与状态文字重合，已分别占据两个网格位置并检查边界框。构建 Web 后在 web 目录用三个 ENGINE 各执行 `../tools/rewrite/lab run node tests/projects.mjs`。三引擎各 1440、390、320 宽共九组通过，含新建、冲突、空看板、改名、刷新、重开、移动、归档与恢复。时间线与里程碑见 [HISTORY](HISTORY.md)。三维画质及释放见 [TERRAIN](TERRAIN.md)。
- 协作与账户管理 623151027 的 26 个入口和权限证据在 [协作模块](../../server/crates/app/src/collaboration/README.md)。旧进程缓存会话约 30 秒，在线迁移禁止两套进程并行接收真实请求。切换与回滚均需关闭旧监听、清空活跃连接、在新进程验证被撤销的身份失效。
- 阿罗娜目录与长记录 e897edec9 三引擎检查见 [CONVERSATIONS](CONVERSATIONS.md)。尚未完成真实智能体循环、工具授权和完整 Web 体验。项目历史页记录完成与归档，不等同于版本快照和恢复。现阶段仍无发布条件。

## 2026-12-27　项目视图、关联、网盘与公告

- 可复跑的列表、表格、甘特图联调见 [VIEWS](VIEWS.md)，提交 5dc99d9d2、de1d4e490。任务关联 705732d19、98bb53273 已测搜索、跨项目跳转、只读隔离和删除关系，三个引擎各 1440、390、320 宽。隔离库依次运行 tools/rewrite 的 schedule_http.py、relations_http.py、labels_http.py。前端构建后在 web 运行 `../tools/rewrite/lab run node tests/relations.mjs` 和 `../tools/rewrite/lab run node tests/notice.mjs`。均须指定本机实验环境，命令会增加合成测试数据。
- 共享网盘、附件、头像、背景与引用约束见 [网盘复跑](../../server/crates/app/src/drive/README.md)，提交 831267ac9，同时覆盖公告与标签的读写和并发。公告编辑 a2c03ae6e 测双人同版编辑后对照、放弃未保存内容、只读查看、清除重开，构建后曾出现按下粗体紧接输入丢字，已增加同步聚焦和输入断言，需保留回归。
- 会话与执行实现 99331fe74、dc7477557 测本机合成服务商和隔离 PostgreSQL。实际业务工具尚未挂载。个人偏好 7499f5527。完整服务端库测试 `cd server && cargo test --locked --workspace --lib` 日志 test17.log 中 26 通过、5 项需显式使用专库的测试被忽略，不将它们计为通过。
- 下一步为任务详情编辑和互动、.81 与新版互读及文件回滚演练。隔离库和原站不能共用挂载。测试中的未验证项见 CSV。发布门槛未达到。

### 2026-12-27 03:25 CST · 隔离库互读、跨引擎与任务周期

- 45a03c5a9 对合成库执行两次完整逻辑导出与恢复。旧服务写入、Rust 读取与写入、旧版再读取。120 张表和文件校验一致，含 3 个时期的任务、笔记分段、附件和授权隔离。耗时是合成实验数值。详见 MIGRATION.md 和 ROLLBACK.md。生产库备份、容量和切换窗口未验证。
- 笔记和星图的初步持久化接口分别见 6125caf5c、ab184ed06。网盘视图 7de02e9f2；任务附件 b05c5cb4f、解码等待队列 b11e6c3b7。Firefox 实测 multipart 的 Request.body 不可用但 blob() 可读，改为核对实际字节。Chromium、Firefox、WebKit 在 1440/390/320 下均通过成批上传、移除、重用、封面和下载，9 组均无预览 503。构建之后在 web 下设置 ASTERING_LAB_DIR 并执行前缀 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py，后接 node tests/files.mjs。ENGINE 指定引擎，必要时 BROWSER_PATH 指向独立运行环境。结果 files5-*.log/.exit。
- 311ce4c76 接入会话压缩与流式执行审核。a0f0103c9 日历接口对比旧服务的时间窗与权限。f78e52806 重开重复任务、重算提醒、指定返回栏目，带旧值守卫的并发操作仅一次生效。同一 preview 前缀运行 python3 -B tools/rewrite/repeat_http.py，工作目录改仓库根。repeat2-http.log 通过。常规打卡暂拒绝走普通完成逻辑，正在补独立语义。
- 继续任务详情编辑、日历和近期、个人空间与模型授权。PARITY.csv 仍保留未验证项。禁止切换服务。

## 2026-12-27　跨版本写入、协作权限与笔记

- 03:49 CST 在隔离区核对 369 项 SDK，196 项实现中，17 项待验证，156 项未开始。每项仍以实际证据为准。统计不代表整站可用度，另有 v1、WS、CLI、Android、作业与迁移清单。
- 1b1eae837 和 341b39e45 支持按项目撤销分享与个人主页快照。旧版双向读写、角色降级、匿名拒绝、锁冲突等 7 与 5 组通过，见 app/src/shares/README.md 与 showcase/README.md。访客前端、完整授权矩阵与大数据集待测。
- 6957f69dc 新增无需数据库的整站路由组装测试。独立编译不能检测 Axum 的重复路由，实测发现一次重复 PUT 已读注册，已保留单一原实现。使用 server 下的 cargo test --locked -p astering --lib boot:: 回归。
- 0619960dc、5f672d3c4、89e8cffdd 的讨论、表情与分派以临时库运行旧版写入、新版接续、再切旧版复读。执行 tools/rewrite/lab run python3 -B tools/rewrite/discussion_http.py 或 assignees_http.py。结果在隔离工作日志 discussion-44.log 与 assignees-44.log。旧版单条评论不填表情，列表返回表情。旧端同秒创建排序不稳定，分开时间对照。新版增加 ID 作为第二排序键。事件推送、主体差异、格式与并发仍待验证。
- Web 构建后在 web/ 运行 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py node tests/discussion.mjs。Chromium、Firefox、WebKit 各 1440、390、320 宽三种，comments42 三组进程退出码均为零。合成账户登录后在进程内复用各自会话，保持默认限流。未发出草稿、手机控件、只读和第二协作者、编辑删除回读与表情回读已检查。
- 0a30aba92 的 13 个业务工具复用 Rust 领域事务，agent28.log 涵盖私密资料和审批后归档拒绝。426589250 的笔记整理离线协议夹具通过，见 server/target/conversations-org4.log。465ac7ba2 录音与文章的六种尺寸实测见 [笔记记录](NOTES.md)，WS 夹具与设备实测应分开记录。模型配置的后端与浏览器证据见 [会话记录](CONVERSATIONS.md)。
- 继续任务负责人界面、重复打卡、工时、权限接口、星图、录音 WS 与工具覆盖。大型构建和浏览器联测串行降优先级。开放项目恢复和后台执行前先验证并发归属、密文兼容和引用保护。未达上线条件。

## 2026-12-27　周期打卡、语音控制、视图生命周期

- 7851ed6ab、680783a6f 接入打卡、负责人、周期提醒、旧式每日和配额记录。隔离日志 routine4 对照旧新旧三轮写读。web/tests/routine.mjs 在 Chromium、Firefox、WebKit 各 1440、390、320 宽完成分派、周目标、进度、历史、翻月和撤销。routine8 各引擎日志与退出码均成功。属性测试 6 项，含跨期与版本变化。初始定位器将选项文字一起匹配导致超时，已按可访问名称修正。
- 118080aa3 的语音控制意图与个人别名见 [CONVERSATIONS](CONVERSATIONS.md)。5d50e81b1 为 Android 通知令牌与客户端快照，合成互通和待验范围见 server/crates/app/src/client_notifications/README.md。未完成真机测试。
- b3b120ec4 的视图和栏目管理经 tools/rewrite/lab run python3 -B tools/rewrite/layouts_http.py 在临时 PostgreSQL 库对照旧新旧三轮，日志 layouts3-http。合成项目 SEA 共 12 张任务，删除默认栏和完成栏后在留存栏中顺序一致，保护最后一栏。另一视图在表格、看板、列表、看板间切换后不重复建栏。项目写者可删栏，无权删视图。
- 继续界面集成、筛选与排序、任务生命周期，补设备、令牌和副作用验证。未完成的事项不得以通过行数替代验收。现网保持原样。

## 2026-12-27　团队权限、视图、访客与通知

- 8b9de65ea 和 247c64c6b 支持相互重叠的自动栏目、视图管理、删除非末尾栏目后的迁移、手动与筛选模式切换。filter2-http 验证分组与分页，layout6 在 Chromium、Firefox 和 WebKit 的 1440、390、320 宽测试通过。视图更新时间进入查询键，规则切换后不会复用旧计数。空间清理见 [STORAGE](STORAGE.md)，三维星图验收见 [COMPASS](COMPASS.md)，笔记回归见 [NOTES](NOTES.md)。
- 5303fea1a 的 order3-http 对比旧新旧三轮列表、表格和手动栏目的完整排序页，旧版本令牌可跨进程使用。首次误用字符串代替 .81 排序版本中的数值枚举，现已修正并加入回归样本。
- f6e6e8783 及 07aafd8f1 的 life2 验证任务软删除、存留文件、只读与非成员拒绝。life4 的三种浏览器和三个宽度均覆盖草稿拦截、取消、他人更新后拒绝旧删除与重新确认。首次从已卸载的任务组件读取关联时会报错，现提前读取。提醒调度默认关闭，运行方式与撤回见 [迁移说明](../../server/migrations/README.md)。外部通知与旧版清理调度仍需验证。
- 459774404 的 team7-http 在候选库实测两名管理员基于同一初始状态提升第三位成员，只有一个请求能提交，另一个收到 412。旧调用可不带版本。权限验证先于版本校验。
- c46292252 的模型目录、场景模板与诊断均使用本机合成服务，见 [CONVERSATIONS](CONVERSATIONS.md)。page7 之前端基线为 612 项通过、类型检查无错误及警告。动态加载的 Three.js 模块仍会触发构建体积警告。
- 本次清单记录 242 项实现中、17 项待验证、110 项未开始。所有接口仍待完整验收。继续访客隔离测试、批量任务、历史版本和代理运行时。生产未切换。

## 2026-12-27　项目共享、批处理和恢复路径

- 73b4aaf71、5f174b014 的访客入口在 Chromium、Firefox、WebKit 各 1440、390、320 宽通过访客来源、密码拒绝、链接级别、撤权和个人 Cookie 隔离，见 guest3 的日志和退出码。第一次运行用例重复登录触发限流，改用同一浏览器身份状态复测。管理菜单验收见 [共享](SHARING.md)。
- a27626ddb 与 7b8484454 在独立临时库运行 tools/rewrite/bulk_http.py、tools/rewrite/edits_http.py。bulk2、edit2 均为旧版写入、Rust 读写、旧版再读，全部通过。覆盖百项排序、容量失败、双写者逆序更新、转移时的版本约束、附件字节、旧编号跳转及新项目的读取限制。
- 8eb81edb1 的 12 项版本接口和每日备份已接入隔离进程。16 组双向互操作与 4 组定时功能验证见 [项目历史版本](../../server/crates/app/src/versions/README.md)。保留评论、打卡事实与成员权限。当前仍有大项目耗时和内存约束，未开启线上调度。
- dc941654d、a8b67e163、d5efb7179 增加联网证据、独立命令和可选并发只读调查。详情见 [会话](CONVERSATIONS.md)。下一步继续进行任务界面回归、版本工具、公开主页、项目删除和运行时恢复。没有生产发布或用户数据写入。

## 2026-12-27　项目操作、版本回执和账户隔离

- c65d0c542、b391232b4、5db000b4e 引入版本工具、远程 MCP、上下文和回执处理。agent3a 的执行器单测 21 项、应用工具集成测试 2 项、应用 Clippy 均通过。edit2-lib 53 项通过，6 项隔离测试在此命令下跳过。MCP 使用模拟服务和私有配置。版本恢复的人机交互证据见 [版本页](VERSIONS.md)。
- ce7eb7859 的 dup1 依次运行 duplicate_http、edits_http、order_http 和 routine_http。每组都已通过旧版写入、Rust 验证并写入、旧版再读。项目内复制与网盘复用是两种不同的用户操作，前者复制实体并更新附件路径，后者保留网盘引用。0f53b1657 的 remove1-http 验证权限、子项目和任务变化、拒绝无效确认及完整删除。交互入口发送 If-Match，保留旧客户端原有调用。
- 7afcdb070 的系统设置边界见 [运行状态和发信设置](../../server/crates/app/src/system/README.md)。7abb914e8 隔离访客 Cookie 和用户设置。016a8cefa 接入账户和公开页，0f8e47be3 接入批量建卡、复制、移动、任务与评论插图。rev3 整站类型检查零错误零警告。新浏览器用例已改成在最后一次硬导航之后捕获刷新 Cookie，并滚动到图片位置后检查延迟加载。transfer3 的 Chromium 在 1440、390、320 宽通过。
- 继续验证三引擎、自动化与账户恢复。新测试仍只连接本地隔离环境。未进行生产切换。完整差异、外部真实服务、长期压力与发布回滚均未验收。

### 2026-12-27 05:22 CST · 账号注销与项目历史附件

- 18afa8349 对齐 SDK 316–318 和 v1 注销申请、确认、撤销。独立身份库的 5 个单测、16 个 PostgreSQL 测试、4 组 .81 双向互通和仅删除目标账号目录的单测通过。另在临时 schema 运行 [到期清理](../../server/crates/app/src/retirement/README.md) 8 组，含 200 个合成文件、双进程争用、约束注入回滚、不安全路径、重启恢复、仅剩历史附件及其最后引用解除。手动删除版本和日常轮替均在提交后才尝试回收。原版本互通 16 组和日常调度 4 组回归通过。
- `0002_account_cleanup` 的上下行迁移只在临时 schema 完成测试。有未完成的清理记录时拒绝撤回。存量无主数据仅只读统计。真实邮件、授权管理员操作、移动交互、跨主机运行、生产级恢复演练待验。所有清理调度默认关闭，现网未改动。

### 2026-12-27 05:42 CST · 计划、权限和交互

- 145780497、b402dde83 及自动化后端的八个 SDK 接口已完成首轮互操作，测试方法和已知限制见 [自动化](AUTOMATIONS.md)。.81 和隔离新服务使用相同测试格式，账号、资料和数据库与现网分离。
- f14c4fd90 的管理功能验证了 .81 未授权状态、用户和团队投影、会话撤销及权限限制。没有启用或模拟商业许可，仍需有相应许可的环境验证成功路径。见 [管理说明](../../server/crates/app/src/admin/README.md)。
- 21548dc2d 的栏目、视图、排序工具通过 6 组隔离数据库和模拟模型测试，相关前端测试 16 项通过。561606842 接入了背景和默认项目。properties6 的 3 个浏览器引擎各通过 1440、390、320 布局，含取消、进度、优先级、提醒、重复、日期精度。remove1 同样覆盖九组项目删除流程。
- 筛选、推送、身份协议、笔记和星图工具仍在并行迁移。项目级对照、全量授权、跨浏览器验收和长稳验证未完成，发布条件尚未满足。

### 2026-12-27 06:20 CST · 互通、导出与交互回归

- 保存筛选、项目副本、Bark、Webhook、日历协议、OpenID、单项令牌授权和 MCP 入口已经接线。对应测试见 tools/rewrite 下 filters_http、project_copy_http、bark_http、webhooks_http、webhooks_queue、mcp_http 和 tokens/team_interop.py。22 种协作授权通过单独授予和拒绝路径，MCP 目录由隔离 .81 重取后无差异。第三方实际投递、设备到达、真实身份提供商以及所有兼容组合尚未签收。
- 144952087 的项目和笔记导出在 .81 → Rust → .81 三次启动中验证了跨版本读取、下载前重新验证身份、附件字节、评论、录音分段和其他账号的私有笔记隔离。还需导入往返、大账号容量、权限中途撤销和到期清理演练。Bark、Webhook 及清理后台作业仍由隔离开关控制。
- Chromium、WebKit、Firefox 各以 1440、390、320 宽复测了附件、评论、进度及提醒、筛选、复制、删除和自动化等交互。修复 WebKit 提前发起无授权图片读取及筛选改名后使用过期修订号的问题。filter-web2 类型检查无错误和警告，752 项前端测试通过。[看板测试](BOARD.md) 记录了万卡弱网切换和详情延迟仍需复核的部分。
- 369 行台账为 322 项实现中、17 项待验证、30 项未开始。该计数不代表通过。下一步处理导入和剩余协议，补齐真实权限及可恢复性验证。线上没有切换。
