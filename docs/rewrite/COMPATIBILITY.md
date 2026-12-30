# HTTP 接口兼容性

以 e85623b711d479b37246e5506ee29a90e5fa9dee 为对照。独立 Rust 服务包含一份静态结构快照，运行时不需要 Go。只有校验快照时才需要旧项目的工具链。

- `python3 -B tools/rewrite/specification.py` 在固定的 `.81` 源码临时目录使用已缓存的 Go 依赖离线运行 `NewCanonicalAPI`，重建 OpenAPI 并逐字比较。方法和路径必须等于 [369 行 SDK 台账](PARITY.csv)。仅在人工确认基线变化后使用 `--update`。
- `tools/rewrite/lab run python3 -B tools/rewrite/preview.py python3 -B tools/rewrite/contract_http.py` 在回环临时进程检查默认配置的 OPTIONS 和文档。需要 requests、PyYAML、已编译的候选服务和准备好的隔离库。
- `tools/rewrite/lab run python3 -B tools/rewrite/legacy_http.py` 从旧数据开隔离副本，先用旧进程、再用新进程、最后用旧进程读写同一组资源，核对旧客户端的分页头、权限头、任务、标签、栏目、评论、归组、拒绝及响应结构。脚本的运行条件同 [迁移](MIGRATION.md)。

## 2026-12-27 本机记录

- check-specification 复现规范快照。check-contract2 匹配 525 项，含 v2 的 355 项及 v1 的 170 项。默认关闭的 14 项涉及 OpenID、Unsplash、Todoist、Trello 和 Microsoft To Do，另需按提供商验证。
- OpenAPI 3.0.3 与 3.1.0 均逐一比较 JSON 和 YAML。验证子结构链接、离线文档脚本、v1 Swagger 与两条 Atom 地址的未登录响应。
- legacy-http4 通过上述往返测试。v1 资源适配仅允许预先登记的路径和方法，在进程内交给鉴权后的业务路由，保留独立的会话、流式及协议入口。

路由命中只能证明方法已接线。仍须逐项对照实际返回值、权限、错误码、并发与副作用。运行实测前不得把文档快照或 OPTIONS 计为 SDK 验收通过。

## 站点开关

`tools/rewrite/lab run python3 -B tools/rewrite/features_http.py` 分别启动默认和受限的临时服务。features4 通过。公开元数据与 .81 合成站点逐字段比较，单独处理版本、地址、结构链接和关闭注册。关闭评论后不再提供评论路由、评论回应、令牌授权和 MCP 目录项，任务只保留自身回应。手动恢复的阿罗娜操作也须重新检查。关闭配置只影响在线访问，不删除历史评论。管理员变更服务环境后需重启。

浏览器运行 `tools/rewrite/lab run python3 -B -c 'import sys; sys.path.insert(0,"tools/rewrite");from preview import run;sys.exit(run(["node","web/tests/features.mjs"],restricted=True))'`。测试仅使用合成库，验证登录公告显示纯文本、外链协议限制、关闭附件和评论后没有无效请求以及任务回应仍可用。站点元数据缓存随当前登录释放。

## 五类身份读取对照

运行 `tools/rewrite/lab run python3 -B tools/rewrite/read_matrix.py`。脚本从合成参考库恢复一次性副本，分别运行 .81 镜像和候选进程。以所有者、只读成员、编辑者、其他账户和匿名用户读取 134 个 GET 操作。持续事件流和九项默认关闭的第三方来源另测。以每版 670 条结果比较 HTTP 状态码、响应媒体类型、成功响应顶层字段、OpenAPI 新增校验错误及数字错误码。出现 429、5xx、未确认差异或异常时退出非零。私有目录只写入比较字段与结构路径，不存授权头和正文。

read-matrix1 发现 29 个接口有差异。修正单条读取的拒绝响应、任务集合的 7003、标签的 4005、Atom 未授权响应、自动化与模型设置等。read-matrix2 仍有 6 个接口存在差异，其中 5 个来自许可关闭的管理入口，1 个是权限发现目录。两次均无旧版拒绝而新版允许的样本。页面、SDK 的专用往返和写入并发测试仍单独保留。使用缺省偏好和不存在资源的分支不能证明真实记录完整或资源不存在时与无权时的边界完全正确。

候选健康检查现在探测 PostgreSQL，设置两秒截止时间。并发请求共享不超过一秒的最近结果。OpenID 仅检查已缓存的可用性。测试覆盖池已关闭时独立服务与开启 Web 目录的错误响应。


## 默认路由的身份回归

- `matrix16a.log` 对照了 670 次读取，修复隐藏管理页面的媒体类型后，除 SDK-220 权限发现目录外未见新差异。4 个登录身份各自对照 .81 的 179 个权限名。现版保留 162 个。明确移除 5 个公开主页编辑权限和 11 个管理权限，这些操作需要交互身份。另移除 `other.ws`，旧版 WebSocket 在首帧要求用户会话，单独签发该权限不能登录。自动检查逐个比较分组及权限名并保留差异列。新增或变更其他权限一律报告，绝不靠总数放过不同的授权。路径及动词由各业务测试另行验证。
- `tools/rewrite/legacy_grants.py` 在 `lg02.log` 中以 .81 和候选签发四种最小授权，先后在 .81、Rust、.81 进行实际请求。两个版本的头像请求共用权限。成员搜索端点保持两个独立权限。API 令牌注销只清当前客户端 Cookie，不会注销其他浏览器会话。覆盖撤销、无权用户和跨接口拒绝。
- `tools/rewrite/project_keys.py` 在 `project_keys-16.log` 中读回了同一列的手动排序、公告、完成状态、Webhook，独立检查 CSV 导入状态和用户拒绝。专用的排序、Webhook 和五类文件导入脚本同轮通过。`check-contract5.log` 的 525 对已配置路由只验证方法和模板。
- `tools/rewrite/anonymous_http.py` 以 5 批共 220 次不带凭据的空表单、空补丁或删除请求分别访问两版，避免连续凭据请求触及限流。每批核对数据库记录、序列和文件字节。`anon2.log` 首次完整对照有 10 处状态差异，其中一处来自隔离配置不一致。对齐注册策略、修复鉴权与校验先后次序后，`anon-auth4.log` 零状态差异、零数据变更。另以关闭注册为默认条件核验拒绝路径。空请求不能代替有数据的业务写入、跨账户访问、并发与副作用测试。

## 旧 Web 和新 Web 交叉使用

在已装好 Chromium、WebKit 及相应系统库、编译了 web/dist 和 server/target/debug/astering 的实验环境中执行以下命令。使用回环端口 13456，分次运行。缺少系统 WebKit 库时可在实验目录单独提供 Playwright 兼容的 MiniBrowser，并通过 BROWSER_PATH 指定启动器。

```bash
export CROSS_EVIDENCE="$ASTERING_LAB_DIR/compat/desktop"
tools/rewrite/lab run python3 -B tools/rewrite/cross_browser.py
CROSS_EVIDENCE="$ASTERING_LAB_DIR/compat/phone" A3_PAIR_WIDTH=390 tools/rewrite/lab run python3 -B tools/rewrite/cross_browser.py
CROSS_EVIDENCE="$ASTERING_LAB_DIR/compat/narrow" A3_PAIR_ENGINE=webkit A3_PAIR_WIDTH=320 tools/rewrite/lab run python3 -B tools/rewrite/cross_browser.py
```

[后端切换](../../tools/rewrite/cross_browser.py)与[浏览器步骤](../../tools/rewrite/routes/pairing.mjs)使用两个合成数据库、两份独立文件和旧镜像内嵌页面。通过本机反向代理交叉组合页面和实际服务，保留同源 Cookie 和 WebSocket，不模拟登录与项目接口。每次启动全新浏览上下文，关闭 Service Worker，避免一版静态缓存进入另一版。仅收集阶段、接口分组和 HTTP 状态等信息。旧登录页冷启动曾发生提交超时，WebKit 快速离开页面也曾报告尚未完成的请求被中断。基础互通测试以页面空闲后再操作为准，未将中断或超时算作通过，快速切换与弱网取消另测。

| 画面与浏览器 | Vue + Go | Vue + Rust | Svelte + Go | Svelte + Rust |
| --- | --- | --- | --- | --- |
| 1366 × 900 Chromium | 通过 | 通过 | 通过 | 通过 |
| 390 × 844 Chromium 触屏 | 通过 | 通过 | 通过 | 通过 |
| 320 × 640 WebKit 触屏 | 通过 | 通过 | 通过 | 通过 |

三次实验分别记录在 pair7、pair8、pair6。每格均覆盖登录、进入已有看板、读已有卡片、从栏目新建一张卡片、仅发出一次创建请求、刷新后回读、核对表内项目与栏目标识、无权账户无法读取。最后停止两个服务，互换各自数据库和文件，再由另一套服务读取前一版写入的每张卡片。此结果只覆盖该流程，未替代 Android 实机、跨版本 Service Worker 和长时间离线恢复测试。

## 逐接口观测与看板录像

使用隔离目录指定 ASTERING_LAB_DIR，设置 ASTERING_TEST_PROFILE 为已冻结的 Rust 构建目录名。按[会话测试](CONVERSATIONS.md)准备合成数据助手并让本机 Python 能导入 pyotp。保持实验目录私有，勿将截图、录像和观测目录加入仓库。

```sh
tools/rewrite/lab run python3 -B tools/rewrite/observe.py --out witness32
python3 -B tools/rewrite/witness_report.py witness32
tools/rewrite/lab run python3 -B tools/rewrite/walkthrough.py
```

[观测器](../../tools/rewrite/observe.py)跟踪测试进程的 HTTP 交互，限定目标主机和 API 方法。只收集各版响应状态和对应测试名。离线报告从通过的脚本及方法清单重建。生成器要求全部套件存在且脚本、目录指纹符合本轮记录。报告中没有请求实参、实际账户、请求头、响应正文或服务地址。经浏览器断网复核 1366、390、320 像素宽度的搜索、筛选、重置和详情，wi-ui1 通过。

witness32 使用 SHA256 为 `1adc2a0ea9864c36cccada100e02743c4bacd7193ac9efc8e874ba065b7fac6e` 的固定候选，66 组通过。369 项方法中，315 项观察到 Rust 2xx，46 项仅有其他响应，8 项未捕获。间接调用、浏览器和独立测试程序的响应不一定进入此索引。观察到成功不能证明数据、权限和错误分支正确。新实现的验收结论只能在 PARITY.csv 中逐行给出。

[操作录像](../../tools/rewrite/routes/walkthrough.mjs)使用两个真实浏览器上下文和合成项目 SEA。walk2 在 1366×820 和 390×844 触屏模拟下通过工作台进入项目，创建任务、打开详情、返回、移动到第二栏、完成并转至完成栏核对。初次脚本错误假设完成后仍留在第二栏，修正为按项目已配置的完成栏核对。两端都检查了可见的完成状态，最后通过 SQL 联查任务、栏目和视图核实落盘。录像开始于登录完成后，未包含输入凭据。

## 任务与评论清单

运行 `tools/rewrite/lab run python3 -B tools/rewrite/checklist_http.py`。list34b 通过旧版写入、Rust 回读与写入、旧版复读，核对两个层级的清单、标题、步骤标识、勾选、评论、查看权和编辑权。新服务保留 TipTap 节点的清单字段，由编辑器生成交互控件。导入也共用这些字段的校验。每次保存都清除外来表单控件。

list34 初次实验发现并发写入后的旧版 JSON Patch 条件失败返回 422，detail 为 Unable to apply patch，具体信息 testing value /description failed: test failed。新版返回 409，两者都没有覆写最新进度。用例按两套服务的实际响应分别断言，普通 422 格式错误应继续区分。

## 关键词与旧版快捷操作

隔离运行 `tools/rewrite/lab run python3 -B tools/rewrite/task_search_http.py`。qs34c 对照发现 Rust 未按 .81 搜索描述，且拒绝旧快捷操作的 done、relevance 排序。qs35 修正后通过 .81、Rust、.81 三次查询。测试包含首尾空白、正文中的中文、大小写、通配符、文字中的 #编号、按完成状态分组和第二页、看板与列表、不同用户命中同一词时的数据隔离。按普通 PostgreSQL 的规则，对不可计算分数的 relevance 保留参数位置并跳过计分。未验 ParadeDB 的模糊查询和相关性评分。

已记录的一处差异是 .81 单独读取已保存筛选时忽略 s 字段。Rust 保留用户明确设置的关键词限制，范围只会收窄。对照用例要求同一项目旧版 4 条可读数据中，Rust 只显示正文匹配的 1 条。临时搜索仍需满足原先的项目权限。

pair35e、pair35f、pair35g 分别通过 1366 Chromium、390 触屏 Chromium、320 触屏 WebKit。交叉组合 .81 Vue 和新 Svelte 与 .81 Go 和新 Rust，在每组独立创建任务后刷新、打开搜索、输入只在正文出现的关键词、核实命中项目、任务与关闭行为。另用无权身份读取并拒绝，交换服务进程后复查全部四条记录。脚本只在临时库中写入。Chrome 原生搜索框第一次 Esc 可清空输入，第二次才关闭面板，受浏览器差异影响的流程用面板可见性判断。

## 任务列表展开

[层级对照](../../tools/rewrite/subtasks_http.py) sub37 对同一合成库顺序执行 .81 → Rust → .81，验证项目、视图、全局三种入口、只匹配子任务的检索、已授权的跨项目子孙、不可访问的中间节点、空页和无权用户。expand=subtasks 的 total 是过滤后的根任务数，只在当前页返回已授权的后代。同一页多条路径抵达同一个任务时仅返回一次。跨页可重复见到共享的后代。与 .81 有一处有意保留的细节差异，明确按栏目筛选时新版也要求上级符合栏目条件才会隐藏子级，避免上级落在别栏导致子级在目标栏失踪。

[规模对照](../../tools/rewrite/subtasks_scale.py) subscale37 在隔离库生成 1,256 行，包含双上级、深层异常环、已软删除的中间节点。旧版与新版在每页一根的前三页、每页两根的第一页分别返回 1,253、4、1、1,254 条，逐个核对集合、去重、顺序首项和计数。Rust 每次最多装载 512 个任务的详情并保持一份权限快照。该例的环可以从合法根节点到达，不包含独立无根环的修复。

### 并发指派

2026-12-27，witness41 的 assignees 在重复指派处预期 400 得到 500。对应时刻独立 PostgreSQL 日志出现 .81 的任务与项目互锁，涉及旧服务的任务 `FOR UPDATE` 和更新项目时间。独立顺序压力样本 dup-assign41 在每版各重做 60 次均返回 400、4021，其中旧版的后台更新另发生两次死锁。保留首次异常及数据库记录，未修改旧源代码或授权判定，不自动重试写入。

在 Rust 中按项目、任务的顺序取得写锁。用 `tools/rewrite/lab run python3 -Bu tools/rewrite/assignee_contention.py` 在新数据库上验证。contention1 的 12 项任务分别由两个账号同时进行共 8 次相同指派。共 12 个 201，另外 84 个请求均返回 400、4021。数据库每项任务各有一条指派、一条对应订阅和一条属于本人的通知。停止 Rust，.81 逐项回读确认，三项数量不变。

### HTTP/1 提前返回

在隔离环境使用 `tools/rewrite/lab run python3 -Bu tools/rewrite/persistence_http.py`。原有候选服务在拒绝访问时可能未读完当前请求的正文，客户端收到缺少关闭标记的响应后继续发送，下一条请求偶发断开。在头与正文之间留出时间可稳定重现。现在 HTTP/1.0、1.1 对仍未读完的请求显式返回 Connection: close，不主动等待或缓存上传，不自动重放写入。WebSocket 升级与 HTTP/2 保持原状。fragment2 用四条路由分别验证定长与分块传输的八次提前返回和 EOF，并在单连接依次完成登录、读取用户、匿名拒绝与公开信息查询。

### 2026-12-27　复查 HTTP 连接与服务商

witness42 固定二进制 `d25959b4b9de811a364b715d2b550c5def72b20fb7476c16eab142d927291e19`。71 组断言运行成功，369 个方法中 320 个观察到 2xx，44 个观察到其他响应，5 个未观察到。匿名分段请求与重复指派均通过。报告在 Chromium 1366、390、320 离线复测过滤、展开与横向布局。此轮取证不包含后续加入的三组私有接入脚本。

peers2 在另一份固定构建上独立观察了 OIDC 跨版本、临时 TLS 发行方和企业 MCP 三组。SDK-063 在 .81 为 200，在新端记录 200、400 和 412。SDK-343 记录 200、403、409 和 502。复现命令为 `tools/rewrite/lab run python3 -B tools/rewrite/observe.py --out peers2 oidc_tls oidc_legacy private_mcp_tls`。依赖本机临时证书工具及预置的实验容器，禁止在外网重放测试。

`tools/rewrite/lab run python3 -Bu tools/rewrite/provider_http.py` 的 prov40 在独立 PostgreSQL 18.7 上通过八项应用路由测试。含四种来源授权和导入、图片来源、上传、语音控制、连接分享、笔记整理。Planka 首轮使用纯文本冒充 PNG，被图像校验正确拒绝。改用合法合成图片后，检查了原始数据里的自定义字段、封面、分页评论、归档卡和其他用户不可见。语音控制按 WAV 头与采样率检查，验证真实鉴权边界，语音服务使用离线应答。此类测试没有外部服务商实测，不累计到普通 HTTP 观测总数。

witness43 使用 gate39，二进制 `2c5f24a19a43fafdbf02d25efdb32e3a7f16545cfdf4b7d3026f7034de2535e9`。74 组脚本全部通过，322 个 SDK 方法观察到 2xx，43 个仅有其他响应。新增真实回环 TLS、旧身份映射和受限 MCP 的三组测试，成功调用新增 SDK-063、SDK-343。剩余 4 项 SDK-065、066、067、167 属于 Unsplash。在独立的进程内模拟服务测试有正向结果，未计入 HTTP 数字。wi-ui43 在离线 Chromium 1366、390、320 验证报告总计、仅看无记录、搜索、展开和页面宽度。一次 2xx 不足以签收一个方法。

### 2026-12-27　复查跨版本回归

witness44 在 75 组中通过 72 组。单独复查时保留三处原始失败和原有接口超时，不以补测覆盖原始记录。

- app_showcase 的时间精度差异已复现并更正，参见 [公开主页](SHOWCASE.md)。
- duplicate 在 .81 中写入评论后再次指派报 500。同一时段测试库记录任务行与项目行发生死锁。重复测试可成功。新端在 comment43、sc2 和 verify45 使用 [评论与指派](../../tools/rewrite/comment_contention.py) 保证每组 24 次串行、24 次并行，逐项核对评论、订阅、通知和指派，交还 .81 读回。
- subtasks_scale 在 .81 首次展开超出 10 秒，verify44 通过，verify45 再次超时。subscale45 的首次展开为 3.642 秒，另一次相近规模的请求为 0.324 秒。隔离库从备份恢复后批量写入 1,256 行，现在显式收集 tasks 和 task_relations 的规划统计，减少自动分析启动时机带来的波动。sub45b1 至 sub45b3 的三次独立恢复全部通过，两端共 24 个分页结果集一致。旧端首次展开 0.319 至 0.417 秒，新端调试构建 0.586 至 0.688 秒。以上数据没有排除主机竞争，也没有证明统计信息是唯一原因。上线演练仍应包含未预热的数据恢复与请求。

### 2026-12-27　固定构建及共享记录验收

witness48 在 gate48（二进制 SHA-256 `b0002a184e2da191a4343e104befe4678f4fc8a7b2031c3229b5f3ecfecd9608`，当时有尚未提交的工作）通过 79/79 组。329 个 SDK 方法有成功样本，36 个只有其他状态，4 个没有样本。与 witness45 相比有 5 个方法首次观察到成功。已在离线 Chromium 1366、390、320 像素宽度下验证报告筛选、重置、搜索、展开和页面宽度。

`ASTERING_LAB_DIR=$L python3 -B tools/rewrite/verify_records.py witness48` 将 32 个方法映射到 10 组具体测试。219 条方法、服务、套件与状态码组合全部满足。脚本要求校验原始测试源码摘要和当时的台账，不能用任意来源的成功请求代替指定测试。台账的前五列与当前源码必须一致。实验目录保留原始状态，后续更新台账不会把新结论写进旧证据。全套报告还要求当前全部套件均已通过，增加新套件后需要重新执行。

- 单独评审了 214–217、352–356、366 的正常读写、事件目录、匿名和跨用户拒绝、缺少或损坏地址、分页、凭据隐藏与移除后的记录。补充 [投递验证](INTEGRATIONS.md) 后将这十个 API 标记已验证。这个结论限默认配置下的 HTTP 行为，不能据此签署公网投递、生产代理和完整升级。
- 标签、公告、评论、反应等 22 项转入待验证。gate50 的机器人、撤权与跨版本回读通过。仍有富文本转换、其他主体与通知副作用等项目需继续查验。首次使用多种 PATCH 内容类型测得 gate50 对普通合并操作报 422，.81 返回 200。

### 部分更新与条件写入

用 `tools/rewrite/lab run python3 -B tools/rewrite/patch_formats.py` 在恢复的同一个临时库中按 .81、新版、.81 运行。formats1 和 formats3 复现 gate50 没有解析合并补丁与简写的问题。formats4 在 gate51 通过，partial51 另有目录中 12 组回归全部通过，覆盖标签、讨论、共享记录、重复、看板、时间、打卡、筛选器、视图、封面、检查列表和团队版本。

- 合并对象、JSON Patch 和花括号内的普通简写在原有事务逻辑中处理。保留现有客户端使用 application/json 发送数组的兼容入口。先核对读写主体，只允许修改指定字段。个人密钥、项目归属、其他人的评论和额外元数据均不能借助一般字段合并改写。时间、视图、任务和星图等复杂对象继续受各自的业务限制。
- 标签用例同时检查无变化 304 且不更新修改时间、删除颜色、从允许字段复制、多操作中最后一步失败的原子回滚、拒绝未知属性、禁止修改他人记录和错误内容类型。新端既有乐观锁冲突返回 409，旧 Huma JSON Patch test 失败返回 422，两侧均回读确认未修改。
- 目前简写只支持扁平字段或合法 JSON 对象，复杂的嵌套简写、通配和下标表达式尚未全部对齐。普通任务、项目等写入接口还须逐字段比对同值写、移除和跨字段操作。以上不能替代所有 PATCH 方法的完整验收。

### 嵌套简写编辑

2026-12-27。2026 基线的 Huma 自动 PATCH 支持点路径、分组、数组赋值及插入等简写。Rust 的 astering-partial 将普通字段归为合并文档，将带下标的编辑转成受已有策略约束的 JSON Patch。即使输入下标很大也不按该下标分配空间。普通 JSON 合并、JSON Patch 与简写继续使用目标字段的权限和类型检查。

执行 `tools/rewrite/lab run python3 -Bu tools/rewrite/nested_patch.py`。nested1 在候选上暴露数组写入缺失。nested2 验证八种语法。额外验证删除对象成员时，nested3 和 nested4 实测旧端会把嵌套标记之外的整个 frontend_settings 也清空。nested5 候选把嵌套 undefined 存成了字面量。修正后，gate55 的 nested6 依次旧写、新写、旧读均通过。新版只移除指定成员，保留其余偏好以及带引号的字面量。脚本在旧端复现后重建那两个合成偏好用于跨版复读。

简写限制为 64 个键或数组项、32 层。文件导入、通配、交换、负下标和同一父键下混合赋值与下标操作不在本实现中。仍需对照其余非典型调用，不能按全部第三方简写语法签收。

### 关联变更与增量同步

gate53 的 events-before 证实添加标签后任务及项目更新时间均未推进。单独变更任务标签和负责人现会在已有写锁内更新任务，以及 CalDAV 使用的项目时间。任务更新由现有触发器在事务内派发。仅更新时间时暂时抑制单独的项目编辑事件并恢复本事务的捕获设置。完整任务更新自带任务事件，不再重复调用该路径。

gate55 的 events-after 在临时 PostgreSQL 上用 `tools/rewrite/lab run python3 -Bu tools/rewrite/related_events.py` 通过。逐次断言两处时钟、队列长度、事件名称和顺序、发起人和目标任务。覆盖标签增删及批量替换、负责人加减及重复移除、公告与过期修订、评论增改删。重复、被拒及冲突请求不产生额外事件。未启用投递器。link55 的九组 HTTP 复查同时通过，第三方最终投递仍需单独验证。

### 独立的服务商协议回归

通过 `tools/rewrite/lab run python3 -Bu tools/rewrite/provider_http.py` 构建并运行应用的测试目标。程序建立临时 PostgreSQL，从 .81 管理的空库复制两个独立测试库，以测试专用路由层读取框架匹配的静态模板、方法和状态码。采集器从不记录请求体、查询串、真实文件标识和认证头。执行结果与常规二进制的 SDK 观察表分别存储。不能把不同程序、签发环境或时间下的结果直接相加当作验收进度。

2026-12-27，prov53 暴露地址变更拒绝码误判（应按 422 检查），修正后 prov54、prov55 各 10 项通过。以下 16 个 SDK 调用均有独立的成功路径断言和状态观测。其余故障场景以各组测试为准。

| 方法 | 本机替身与核验 |
|---|---|
| 023、062 | 音频、整理、共享连接，验证原文、整理文字、撤权和 409 |
| 046、061 | 文字模型目录和模拟工具调用。改地址沿用原密钥拒绝，另验证上游限流、跨账号、违规参数和未结束的工具循环 |
| 065–067、167 | 背景图库查找、全图、缩略图、版本引用、条件命中、撤权与失效 |
| 115、117、122、125 | Microsoft To Do、Planka、Todoist、Trello 的本地导入协议与持久化 |
| 138–141 | 分段整理、控制、回读、确认、过期版本和跨账号 |

真实供应商的可用性、准确率、计费和部署网络仍需另行验收。关闭应用测试时不编译 HTTP 观测层。

## 共享数据、角色和跨进程复验

2026-12-27。合成环境沿用上文的运行方式，增加真实换码工具与本机合成语音环境后运行观测。所有脚本通过后再核对实际返回值和副作用。

```bash
export ASTERING_TEST_PROFILE=gate56 ASTERING_LAB_DIR="$L"
export PYTHONPATH="$L/totp-bin/usr/lib/python3/dist-packages"
export ASTERING_SYNTHETIC_VOICE=/opt/astering/worklogs/navigation-v76
tools/rewrite/lab run python3 -B tools/rewrite/observe.py --out witness56
python3 -B tools/rewrite/verify_records.py witness56 --extended
python3 -B tools/rewrite/witness_report.py witness56
```

- witness55 的 88 组通过，witness56 的 93 组通过。后者为开发中的 gate56，SHA-256 `2b4ca0964ebe09939de278b1e4f903b9d4611079d6c3588ed74cb041e86ca91b`。冻结时工作区有修改。329 个 SDK 方法有成功样本，40 个仅有其他响应。离线报告在 Chromium 1366、390、320 通过筛选、重置、详情展开和不超宽检查。不得用最近的工作树或后来的构建冒充这一轮。
- [专项检查](../../tools/rewrite/verify_records.py)的 --extended 模式核验 15 套测试中的 400 项具体条件。包含 32 个方法，原有 webhook 范围和 22 个协作方法。新增受限分享、机器人、标签关联事件与更新时钟、补丁媒体类型、无变化、权限冲突与 Unicode 边界。SDK-257 对已注销分享的响应原版为 401，新版为 400，均不能读取。
- [富文本输入与回读](../../tools/rewrite/record_formats.py)在 .81、Rust、.81 间核对公告、标签、评论、表格合并单元格、粗体、链接、首尾空白和 20 个 Unicode 字符的回应。原版保留标签描述和评论里的部分不安全标记。新写入清除这些标记，旧有内容读取时不批量重写。JSON Patch 对超长、无效或空字段的拒绝另验。此脚本覆盖 HTML。Markdown 请求、带格式头的 PATCH 和提及重建需要专门验收。
- [双进程实验](../../tools/rewrite/record_contention.py)对 16 个任务分别安排标签挂接或批量替换与删除、评论回应与删除、同一用户两次添加同一种任务回应。48 组竞争后直接检查数据库行及死锁数，再用 .81 从不同用户读回并再次核验。未出现失去标签或评论的关联行、重复回应、死锁。SDK-367 至 369 另核对单用户只能撤销自己的回应，任务及评论目标、令牌、机器人、访客授权、撤权及超长字符串各自独立验证。
- 账号接口双向检查见 [身份复验](IDENTITY-CHECKS.md)，脚本 167618b2d。普通集成中的成功响应不能证明多进程限额、异常恢复与不同登录状态适配全部完成。

### 2026-12-27　共享内容专项签核

在 e46e32408 的程序与测试代码上执行 witness66，候选可执行文件 SHA-256 为 `457eb19070c7de5229e29a6ef53fff8169dbc37d064fba4447c4534fb4c417b0`。103 套独立脚本全部通过，按 369 个 SDK 调用名统计，329 个观察到至少一次候选成功响应，40 个只观察到其他响应。签核仅覆盖已核实的场景。临时库使用合成内容，第三方最终送达、生产迁移及正式候选仍有独立验收项。

```sh
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate66
export ASTERING_SYNTHETIC_VOICE=/opt/astering/worklogs/navigation-v76
export PYTHONPATH="$L/totp-bin/usr/lib/python3/dist-packages"
tools/rewrite/lab run python3 -B tools/rewrite/observe.py --out witness66
python3 -B tools/rewrite/verify_records.py witness66 --extended --identity --records
python3 -B tools/rewrite/witness_report.py witness66
```

[观测校验](../../tools/rewrite/verify_records.py)对 23 套具名测试验证 916 项组合条件，包括此前 10 个 Webhook 和 17 个身份接口。以下 22 个接口另经逐项核对业务结果、持久化及差异。读取原始结果时保留同轮冻结的清单与脚本指纹，独立复跑应使用新目录。

- SDK-101～106 与 264～267 涵盖标签本体和任务关联。标签删除按所有者控制，跨项目清理关联时不授予额外读取权限。批量失败、重复挂载与权限失效不应产生多余事件或部分写入。检查见 [删除副作用](RECORD-EFFECTS.md)、[事务事件](../../tools/rewrite/related_events.py)与本页的双进程实验。
- SDK-162～164 与 257～262 覆盖公告及评论的创建、编辑、补丁、读取与可用的删除入口。已核对修订冲突、链接作者边界、账户与机器人、搜索、历史读回、禁用后不可用。[格式对照](MARKDOWN.md)补充了此前未验的 Markdown 请求、提及、格式头与有损转换案例。新写入清除危险标记，标题补丁保留未编辑正文。[附件竞争](EXPORT-CHECK.md)另测同项目并发。
- SDK-367～369 包括任务及评论回应。区分角色、实体类型、变更作者、既有重复记录清理，验证 WebSocket 正向对照、无多余通知和业务更新、两个版本的旧客户端响应。[回应对照](RECORD-EFFECTS.md)记录重复请求结果。
- [开关和异常](RECORD-OPTIONS.md)逐一记录错误媒体类型、空字段、非数字编号、未注册实体及 HEAD、OPTIONS 状态差异。关闭评论后连同已有评论的回应一并停用。分享关闭时各类旧令牌都失效。以上差异保留在兼容说明中。

## 2026-12-27　项目权限、偏好与凭据

在隔离环境设置合成语音样本目录 ASTERING_SYNTHETIC_VOICE，并使用前述实验室环境运行下列命令。witness70 冻结了提交 6594e13a9 上仍有未提交修改的实验目录，实际二进制 SHA-256 为 `ec2f61b523356e31c7c9735b171dbc85a65b73e456e1a9acefa4acf86346965e`。109 组通过，329 项曾返回成功状态，40 项尚无常规二进制成功响应。报告按当时的冻结目录生成，包含运行前的验收状态。状态更新写在独立的 [清单](PARITY.csv) 中。

```bash
tools/rewrite/lab run python3 -B tools/rewrite/observe.py --out witness70
python3 -B tools/rewrite/verify_records.py witness70 --extended --identity --records --access
python3 -B tools/rewrite/witness_report.py witness70
```

[证据检查](../../tools/rewrite/verify_records.py)核对 31 套指定脚本、双方服务与方法状态共 1171 项组合。经核对数据变化和已知差异，本轮新增 29 项，累计 78 项 SDK 通过该层验收。后续脚本集合扩大时，生成整份离线报告需用新目录重跑全套。

- [团队与项目共享](TEAMS-CHECKS.md)覆盖 178–186、281–289。删除故障在数据库触发器中注入，验证九表回滚并重读权限和文件。授权变化交叉核对下级项目、一个人可多路访问时的保留条件及最后授权清理。
- [账号偏好](SETTINGS-CHECKS.md)覆盖 338、339、362。部分修改、完整替换、两进程并发合并、旧时区拼写及数据库转换能力分别实测。时区目录差异按名称记录。
- [个人凭据](TOKENS.md)覆盖 297–301 和 344–346。两端互换签发与撤销方，区分会话、分享令牌、个人密钥、设备密钥、日历密码。审计记录在成功提交后发出。提交失败时，原授权保持有效且没有成功事件。

## 2026-12-27　通知、个人目录、机器人和头像

- witness74 实际执行 113 组，全部通过。二进制 gate74 的 SHA-256 为 `7a776e09498980312f1d1dcd421797ab9dfec4a83e853fd23287ba5f9284747c`，当时工作区有修改。报告在无网络的 Chromium 中分别以 1366、390、320 下复读，成功响应覆盖为 329，另外 40 个方法仍需其他验证。
- `python3 -B tools/rewrite/verify_records.py witness74 --extended --identity --records --access --profiles` 在 39 套脚本中对 97 个 SDK 方法核对 1360 项组合。这里包括前一轮验收 78 个方法、19 个新增待审方法，编号 331 与较早的身份检查重合，只计一次。
- [头像](AVATAR-CHECKS.md)、[用户目录](DIRECTORY-CHECKS.md)、[通知](NOTIFICATION-CHECKS.md)、[机器人](BOTS-CHECKS.md)分别提供正反例、旧版差异与保留范围。新增签收 18 项，累计 96。SDK-310 的普通删除和失效标签检查通过，追加交接用例仍能复现误删，先保留实现中。
- 在同一台主机上另用 gate75 对照验证推送重试时的权限。这里没有发出真实推送。后续构建须把这份专项复验加入新一轮观测，不能据旧二进制推断新实现通过。

## 账号交接、找回与个人数据导出

- 2026-12-27，witness79 使用有本地修改的 f4f5c5a3d 与 gate79 二进制（SHA-256 为 b06712f33ebd93e4b3c25e58f1987bc5fc4d611348047442a7e0f13069837af3）。119 组全部通过，329 项有正常响应，40 项尚未观测到常规成功。离线报告在 1366、390、320 宽复测通过。
- `python3 -B tools/rewrite/verify_records.py witness79 --extended --identity --records --access --profiles --lifecycle` 检查 42 个专项的 1,440 条约束，覆盖 105 个方法。结合[机器人交接](BOTS-CHECKS.md)、[找回邮件](RECOVERY-CHECKS.md)和[导出文件](EXPORT-CHECKS.md)的数据库、权限、邮件、重启与原件证据，新增签收 310、315、319–321、323、324、335、336。重发确认邮件的旧版成功路径未在这轮复现，已区分旧端冷却与 Rust 的并发观察。
- 共计 105 项已验证，264 项仍在实现或逐项核对。以上状态不等于新版本已可发布，账号注销、空间清理回执的最新修改在独立后续构建上另测。

## 账号注销及接任失败的处理

witness82 使用有本地修改的 15632e84d 和 gate82 二进制（SHA-256 为 a01c5da57ecd7892e356bce26c6541afe93421d11423314ae6261cad42c70c3a）。121 组通过，329 项有正常响应，40 项尚未观测到常规成功。结合[注销记录](RETIREMENT-CHECKS.md)验证 316–318 的跨端回读、撤销、账号权限、无效证明、实际接任、私人和团队资源分离。共计 108 项已验证，261 项待验。使用 `python3 -B tools/rewrite/verify_records.py witness82 --extended --identity --records --access --profiles --lifecycle --retirement`，45 组内 1,471 条约束通过。此记录与发布验收分开。

## 文档、文件与登录复核

- 2026-12-27，witness89 固定 gate89 二进制，SHA-256 为 c2a796650838a3f1e2b69b1c74f1101692d6fecac54d08f3da4b372b12d524cd。工作树基于 e26c096f0eb4fe7f99c82d7ccbc654b6cbf358cf，有未提交修改。这次运行 128/129 组通过。身份、筛选器、星图、个人空间、网盘、订阅与推送相关的记录可按独立组复验。
- `python3 -B tools/rewrite/verify_records.py witness89 --extended --identity --records --access --profiles --lifecycle --retirement --files --notifications --handshake --filters --compass` 对照独立快照和每组源码摘要，60 组内 1,981 个指定请求条件均满足。结合权限、两端回读和副作用检查，共确认 153 项。仍有 216 项未逐项验收。
- 未计入本次确认的 SDK-098 和 099。public_contract 的 24 次健康请求均返回 200，SQL 计数断言未通过。独立复跑四组成功。另用临时 PostgreSQL 18.7 对同一个预编译查询重置统计再执行，复现统计展示从参数占位符变为字面量。原观测未保存出错时的查询文本，不能断定唯一原因。新脚本保留启动探测和已准备语句的统计，前后按当前测试数据库取调用差。public92probe 的差值为 1，停库后 24 次 500 且公开配置可读。完整验证另行记录。

## 系统设置、分享与空页码

- gate94 上的 repair94 独立通过 app_shares、app_collaboration、system_contract、app_system。此前 witness92 有 133/134 组通过，app_shares 对负数权限预期 422、对 hash 预期拒绝，与实际 .81 返回的 400 / 9001 及生成新标识的行为不符。更正断言后检查客户端伪造值不会生效，服务端生成的链接仍独立。权限大于 2、错误类型和超长口令继续拒绝。空页码与空页长按默认值处理，对照 16 个列表，零值仍拒绝。项目分享按真实名称统计筛选总数，修复旧版只返回条目却计零的问题。
- system_contract 在只含合成账号的临时库中关闭发信。分别由 .81 和 Rust 设置邮件凭据，核对加密文件、目标主机和用户名变化、显式清除、角色限制、两进程竞争及 .81 回读。空表单字段沿用旧版类型默认值，空修订号按初次保存的 0 比对，不能跳过冲突检测。旧版非管理员提交无效结构可能先收到 422。Rust 先验角色，非管理员均为 403。状态接口仍对登录用户展示，邮件管理授权独立，未向外部 SMTP 投递。

## 2026-12-28　笔记、自动化、公开主页、项目分享、系统与服务探针

- witness95 固定 gate95（SHA-256 为 8b73afd36de077d6cdc64fb4fe8cc6443d2583e4e8f767fa4c4b36d730d92c8c，提交 71454d663 上有工作区差异）。135 组通过。333 个 SDK 方法取得过成功响应，36 个只有其他状态。回归结果不等于每个方法已验收。
- `python3 -B tools/rewrite/verify_records.py witness95 --extended --identity --records --access --profiles --lifecycle --retirement --files --notifications --handshake --filters --compass --public --group content` 对独立保留的目录、脚本摘要与状态条件交叉核对。69 组中的 2,367 项要求满足，结合副作用和授权复核签收 191 项，余 178 项。SDK-218 是访客公开页，匿名读取已发布地址为 200，未知或已撤下地址为 404。管理发布的五个接口对匿名用户仍是 401。
- 新增的 38 项包括 [自动化](AUTOMATION-CHECKS.md) 8 项、[笔记和转录](NOTE-CHECKS.md) 14 项、[公开日程](SHOWCASE.md) 6 项、项目分享 4 项、系统 4 项及公开健康和配置 2 项。离线报告使用运行开始时的目录，后续人工结论和例外保存在 PARITY.csv 中。报告的 1366、390、320 像素检查均通过。

## 2026-12-28　工作区权限及跨版本变更

- witness99 的 140 组对照中有 1 组失败。看板脚本把存在但属于另一项目的视图与不存在的视图视作同一种结果。单独在 .81 上复测，前者为 403，后者为 404 和业务码 3014。798a7b468 分别断言两条路径，未放宽访问控制。
- witness103 记录了固定候选 gate103，SHA-256 为 `f06937ec9663f1c0424c3a808b42aa447c13a7ef1229cadda705d3930cd8b0ca`。启动时 Git 为 4fcba4b07，工作区有修改。140 组全过，333 个方法有成功响应，36 个只有其他状态。离线报告用 Chromium 在 1366、390、320 像素宽度下检查断网打开、按状态筛选、重置和按 SDK 序号检索。
- `python3 -B tools/rewrite/verify_records.py witness103 --extended --identity --records --access --profiles --lifecycle --retirement --files --notifications --handshake --filters --compass --public --group content --group workspace` 校验 75 组中 2,905 条必需观测，连同独立核查的权限与业务副作用，累计确认 240 项。其余 129 项仍在验证。核验时保留该轮的实验目录和合成语音环境变量。
- 新增 [MCP 5 项](MCP-CHECKS.md)、[账号及用量 7 项](ACCOUNTS-CHECKS.md)、[版本 12 项](VERSIONS-CHECKS.md)、[看板 16 项](BOARD-CHECKS.md) 和[例行打卡与重复任务 9 项](ROUTINE-CHECKS.md)。计划开关的有效 PATCH 在 .81 返回 422，Rust 支持条件更新，生成的数据可以由 .81 读回。个别旧端拒绝码、权限收紧和文件锁要求已在对应行列出。该轮没有验证之后的修改。

## 2026-12-28　会话与语音、任务与附件、导入

- witness106 的 148 组中 146 组通过。周期清除的空数组和默认数组含义在 ff8a4f6b7 区分。旧端的附件和评论写入会异步更新任务，旧版保存快照时以另一种次序取锁，顺序测试也可能发生死锁。d427e1324 等到旧端监听器完成再开始下一步，专门的并发测试仍保留争用、撤权和失败回滚检查。
- witness108 在 242d5ba22 工作树运行，当时另有未提交的页面和日历改动。固定 Rust 二进制 gate108 的 SHA-256 为 `c0016f8baae104d5c98d1194948b8d134e16576891b606beb4ca92ab0f663bea`。152 组全过，333 个方法记录过成功响应，36 个只有其他状态。复核 89 组的 3,891 条必要观察，逐项检查权限、副作用、异常与差异后新增 93 行，合计 333/369。
- [项目](PROJECTS-CHECKS.md)、[登录与分享](ENTRY-CHECKS.md)、[任务](TASKS-CHECKS.md)、[指派和关联](TASK-LINKS-CHECKS.md)、[附件](TASK-ATTACHMENTS.md)及[文件引用](ATTACHMENT-REFERENCES.md)共 40 项。[会话、语音与配置](CHAT-CHECKS.md)共 36 项，包括仅使用本地拒绝应答核对的调用、合成语音和带图的运行中插话。再加[导入](IMPORT-CHECKS.md) 17 项，包括仅请求授权链接及非法回执处理的情形。
- 另外 12 项在 prov108 的 Rust 测试进程及协议替身中有成功结果。SDK-023、046、061、062、065 至 067、115、117、122、125、167 仍单列，不能据此推断线上供应商可用。其余 24 项为[商业授权控制](FEATURE-GATES-CHECKS.md)，已检查未获许可时的拒绝与页面行为。保留正向验证缺口。

复跑时用新的输出名，预先设置隔离环境、固定候选文件和合成语音库路径。下列命令引用当时的目录。

```sh
tools/rewrite/lab run python3 -B tools/rewrite/observe.py --out witness108
python3 -B tools/rewrite/verify_records.py witness108 --extended --identity --records --access --profiles --lifecycle --retirement --files --notifications --handshake --filters --compass --public --group content --group workspace --group assistant --group work-items --group imports
python3 -B tools/rewrite/witness_report.py witness108
```

## 2026-12-28　站点模块的原生验收

详见 [witness116](MODULE-CHECKS.md)。在同一合成环境中补齐站点管理、邀请、工时的独立开关和正向操作。此前 witness108 的 24 项未开启对照保留为历史记录，当前 [SDK 表](PARITY.csv) 已复核 357 项。其余 12 项仍单独核查成功、失权、配置错误和持久化。

## 2026-12-28 · 旧 SDK 的 369 项 HTTP 操作

[witness124 实测范围与命令](PROVIDER-NATIVE.md) 已接续前述 357 项结果。158 组综合测试通过，在 97 组中逐项核对 4,154 条必须成立的请求、响应与角色条件。标准程序中 362 项有成功请求，另 7 项在单独链接常规 Rust 应用库、本机替代固定域名的第三方服务时有成功请求。两个进程各自的结果、哈希和缺口分列。原始标准程序结果不会因为独立进程的成功而增加。

[PARITY.csv](PARITY.csv) 的“已验证”限于各行标明的 HTTP 兼容、权限及副作用，不表示旧版全部页面、后台进程、客户端或供应商已经验收。比如 SDK 请求格式全部通过之后，真实助手多步测试仍找到排序工具将定位字段当成请求正文的问题，另见 [工具复测](CONVERSATIONS.md)。

## 2026-12-28 · gate127 复验

`witness126` 的 158 组运行都通过，独立核对发现 SDK-135 缺少必测状态。已补充[旧笔记版本的确定性删除冲突](NOTE-CHECKS.md)，没有放宽判定或移除竞争测试。

`witness127` 以独立落盘的同一组可执行文件重跑全部 158 组，零失败。普通 Rust 可执行文件 SHA-256 为 `6dcb4dbb82e826667e542cedf04a2b06447927ce318115152a0e069d354f9925`。仅供联测、使用同一应用库的宿主程序为 `54edfc95704f3d4e2c79c5cba7896d6ee2b13cdfa7613bf1d4faa81dc41745f1`。运行目录各项状态文件和测试时的 CSV 副本保留。工作区同时有前端开发，源码归属以单独程序摘要和各组脚本摘要为准。

```sh
python3 -B tools/rewrite/verify_records.py witness127 --extended --identity --records --access \
  --profiles --lifecycle --retirement --files --notifications --handshake --filters --compass \
  --public --group content --group workspace --group assistant --group work-items \
  --group imports --group modules --group models --group planka --group providers
python3 -B tools/rewrite/witness_report.py witness127 --reviewed
```

- 独立检查通过 97 组、4,154 条必测结果和 369 项方法。注意区分 362 项常规服务成功与 7 项[单独链接应用库和模拟对端](PROVIDER-NATIVE.md)成功。额外的 12 项助手业务场景和 16 项上游协议验证也通过，记录为 `domain127a` 与 `fixtures127a`。
- 离线报告 `reviewed.html` SHA-256 为 `0ff4b3051ae8bfc3eb647021bf63f9d08dc861efa463a223f6d1e9eea969c00a`。浏览器离线使用 1366、390、320 像素宽度复验目录、查找、过滤与计数，退出 0。HTTP 清单不涵盖所有浏览器交互、实体设备、付费平台或生产环境。

## 2026-12-28　日历批量读取后的整库回归

`c920bb7b0` 增加可选的日历读取提示头和只读响应字段。在同一隔离工程使用 `gate138` 重跑上一节全量验证命令，记录目录名改为 `witness138`。服务程序 SHA-256 为 `42356f2cc451d36b762ee623ee9c0cabf7d004880c44e6bb7b7c356d14842e40`，本地提供商联测试验程序为 `07dea65186585a25b08c55ced2140de49691ab55ef697f6c76973024655a2df6`。

- 158 组退出 0。独立校验 97 组必测记录，共 4,154 项结果。369 个方法中，362 个正向调用来自常规服务，7 个来自单独链接应用库的本地提供商实验。新接口响应经[连续页对照](CALENDAR-CHECKS.md)检查。
- `reviewed.html` SHA-256 为 `083aa07302cd6dbeafbf4c6c79c55e97433d3409ae896a1c768d278db474170d`。报告的 1366、390 和 320 宽离线检索与展开均通过。此记录与发布产物、Android 真机和真实三方授权分别验收。

## 2026-12-29　收藏视图与就绪检查后的全量复验

`gate177` 包含 `8edfb2f6d` 的收藏项目看板只读验证，以及 `77d799506` 的容器就绪探测。常规程序 SHA-256 为 `de366f6a7d7e598458840ba57f56b77ab00b8076f3070717b40cbeea5e5ebca0`，单独链接宿主为 `d020adfefea89b7d63e0ea7b9abefcb28418b20b41d7d7c71053cd2e521d7701`。

- 按前述全量命令执行 `witness177`，含合成语音语料。158 组退出 0。另以 `verify_records.py` 独立检查 97 组必测记录，共 4,154 项。常规服务中 362 个方法有正向调用，另 7 个提供商方法的正向结果使用独立应用宿主和本机对端。
- 生成报告时也需设置同一 `ASTERING_SYNTHETIC_VOICE`。首次生成时未设置这个路径，工具按预期拒绝了比当时环境多 1 组语音记录的清单。恢复与执行时相同的环境后，重新核对记录与测试代码指纹，未修改原始证据。`observe-witness177/reviewed.html` SHA-256 为 `c863de85ab4cfb2e2d52c250df4f36e1f37d0d33ba57977189aa50e49281c580`。离线 Chromium 1366、390 和 320 宽复核计数、查找、过滤与详情全部通过。
- 上述计数仅指 HTTP 证据。界面逐条见 [UI-PARITY](UI-PARITY.md)，真实外部账号、实体 Android 设备及最后一次切换均独立验收。

## 2026-12-29　实时语音受限路由及撤权信号调整后的全量复验

`gate187` 常规程序 SHA-256 `5685985aefe24dd6ebbbae04fd530a02ba9e067bbc4fbcad005834f7a656936e`，独立契约入口 `61ea2763b0939abff157ecbec30c57ed97d6710d2c5fb1a1ee2d3bbb297ce389`。对应 Rust 变更 `1ee79e5ec` 和 `fbdc305a9`。

- `witness187` 按同一命令、合成语音和隔离服务运行，158/158 组退出 0。`verify-witness187` 另核 97 组必测记录，369 项操作的 4,154 条结果齐全。362 项普通程序 HTTP 成功，7 项使用链接同一应用库并指向本地对端的入口。没有用商业服务或生产用户数据测这些操作。
- `reviewed.html` SHA-256 `9e7b335728396d5e0d69fef2067d1d4a29ad82afb247c8f203b3ebec5167660e`，生成后的报告在 1366、390、320 宽离线打开、筛选和展开，均通过。新版代理的实际 WSS 行为单列于[出站边界](EGRESS.md)及[录音验证](VOICE.md)，不计入原 SDK 结果。

## 周期进度、推送条件与压缩诊断 · gate196

12 月 29 日 05:20，隔离后端 SHA-256 `33f1c897725f1ab831de6cc36a788ec9090893b7f277818f45c47e0ae1bce1aa`，独立联调宿主 `84175dccbcaf2dac8e73b778fd6490e6a9b328f8e5e57c58bb1599609a51551e`。首次执行 `witness196` 四处新旧能力字段比对未通过。核实 `/info` 为原生周期进度条件写入增加了特性位，随后保留闭合集合核对并单独断言 `routine_progress_guards === true`，旧版字段形状仍逐项核对。

- 同一组执行文件重新运行 `witness196r`，158/158 组均通过。`verify-witness196r` 为 369 项、4,154 条必需观察、97 组核查，退出码均为 0。362 项在独立 HTTP 服务上记录了成功，另 7 项由独立链接的应用库和受控提供方联调。外部生产商的实际账号未参与。
- `review-sdk196r` 对审阅版 1366、390、320 宽离线页面逐一通过，`reviewed.html` SHA-256 `94b5e84aafe9649659f776b4eef10b6c71a01e690a09d33bc1ad2b9cfbeecd76`。工作树观察起点为 `b5b846299` 加当时的工作区变更，编译和采证锁定的是上述两个二进制，页面验收与部署包另记。
