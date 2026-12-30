# 阿罗娜私人会话

以 `e85623b711d479b37246e5506ee29a90e5fa9dee` 的 2.7.1-aster.81 为兼容基线。Rust 库在 [server/crates/conversations](../../server/crates/conversations)。测试使用一次性文件夹、合成记录和独立 PostgreSQL 测试 schema。没有读取用户记录、连接模型服务或修改生产目录。

## 已接入的边界

应用创建一个共享的 `Directory::new(files_base_path, service_secret, max_items_per_page)`。根目录与旧配置 `files.basepath` 一致。开启 `http` 后把 `directory.router(identity)` 合并到 `/api/v2`。只允许真人会话，账户取自服务端校验过的 SID。管理员不能越过对象归属。长耗时工作返回前再次校验会话，写入时在用户和 SID 行共享锁的保护下提交文件。禁止通过 MCP 或模型工具访问私人会话。

| 原接口相对路径 | 范围 |
|---|---|
| GET /ai/conversations | 分页、置顶、归档、搜索、未读状态 |
| POST /ai/conversations | 创建空会话，保留原版 100 条创建上限 |
| GET /ai/conversations/{id} | 持久化详情、附件占用、进程退出后的中断状态 |
| POST /ai/conversations/{id}/read | 对最新可见回复版本确认，旧回执不能覆盖重试后的新结果 |
| POST /ai/conversations/{id}/title | 改名，保留活动时间和未知字段 |
| POST /ai/conversations/{id}/organization | 置顶或归档，二者互斥 |
| POST /ai/conversations/{id}/fork | 按轮次复制上下文，继承必要的文件引用，去除待批动作和运行状态 |
| DELETE /ai/conversations/{id} | 解除该会话的引用，保留网盘原件。旧独立附件仅在确认没有其他引用后回收 |

## 附件和导出

| 原接口相对路径 | 范围 |
|---|---|
| POST /ai/conversations/{id}/attachments | 构造一次个人网盘原件并附加到草稿，重复提交相同内容时复用现有引用 |
| POST /ai/conversations/{id}/attachments/from-drive | 复用本账户活跃网盘文件，拒绝其他账户、回收站和清理中的文件 |
| GET /ai/conversations/{id}/attachments/{file} | 仅接受本会话可见引用，支持历史加密文件和个人网盘文件 |
| DELETE /ai/conversations/{id}/attachments/{file} | 只移除未发送草稿引用，不改动消息或网盘原件 |
| GET /ai/conversations/{id}/export | JSON、Markdown 和 ZIP，按原位置保留附件与缺失提示，时间使用 GMT+8 |

上传按字节识别类型，PNG、JPEG、GIF 和 WebP 需解码。限制单文件 32 MiB、草稿 16 个文件、图片 5000 万像素。顺序为分配 ID、独占创建并同步本地文件、事务写入网盘与引用、最后替换会话。已进入数据库提交阶段后不能仅凭连接错误删除原件，异常退出可能留下待核实的冗余文件。上传逻辑依赖 PostgreSQL 的 files.id 归属序列。未覆盖远程对象存储、任意文件类型的逐字节 MIME 等价性或中断注入。导出使用公开字段和安全的相对地址，ZIP 内含 conversation.json、conversation.md 及实际附件，附件原件合计最多 256 MiB。导出目前使用内存缓冲，需继续在弱网及内存受限环境评估。旧版 PDF 属于浏览器渲染范围。

下载始终重新校验引用和身份，检查字节数与内容哈希。图片使用 private, no-cache、ETag 和鉴权 Vary，确认权限与内容后才能返回 304。其他下载、状态、错误及导出均为 no-store。移除聊天或草稿不删除个人网盘原件。上传到任务的业务流程、永久删除预览、账户级清理和跨模块联测仍待完整网盘与 Agent 接入。

## 持久化与兼容

旧加密格式由 ring 按原有派生、随机数、标签和账户绑定读取。源文件仍为 `.tcymc-ai/conversations/<uid>/<id>.enc`，上限 256 MiB。写入先在同一目录生成 0600 加密临时文件，刷盘后复核身份与原件版本，原子替换并同步目录。拒绝跟随符号链接和多链接文件。落盘结果不明确时报告未知状态并使缓存失效，不能自动重放。磁盘损坏、授权失效或无法核对剩余引用时优先保留文件。分支先在 PostgreSQL 固定网盘引用再发布密文。删除先同步密文所在目录再释放固定引用。跨存储故障可能留下冗余引用，需要迁移和清理程序重新核对。

详情输出基线公开字段和已核对的可选扩展，保留可见的模型执行步骤和应用配置。输入、检查点、隐藏消息、服务商原生数据及新增未审核字段不公开。公开投影由 [project.py](../../server/crates/conversations/tests/legacy/project.py) 提取旧源码并与 OpenAPI 核对，Rust 编译和服务运行均不需要 Go。管理操作保留未识别的私有上下文与精确数值。读取不隐式标记已读。

## 目录和搜索

每个账户按置顶、更新时间及 UUID 排序。热目录读取不打开会话文件。每个账户第一次载入可由迁移脚本预先调用 `Directory::reconcile(owner)`，重启时逐项核对文件标识和时间戳。只有新增或变化项需要重新解密。派生文件 `.directory-v1` 采用独立用途和用户绑定的认证加密。删除会话时先丢弃磁盘快照。派生文件损坏则从源重建，源损坏则停止返回该账户的旧目录并保留原件。磁盘快照无法写入时源仍可读取，重建指标标记 `cache_write_failed`。

按账户保存小型三字节片段过滤器，仅用于排除不可能匹配的记录。正候选必须读取并核对正文。只匹配标题、用户输入、追加指令和最终回复，不匹配私有上下文或错误诊断。短词和常见词可能仍需遍历全量候选。搜索快照不锁住其他会话的写操作，发生并发变化时返回 409 让调用方重新读取。冷载入合并同账户的并发请求。索引、磁盘作业和写作业都限制并发，过载可返回 429。按会话加写锁，创建、分支及移除引用另有账户级保护。

**运行约束** 当前同一文件根目录只能由单个 Rust 进程的共享实例写入。离线导入或恢复后必须重新核对，不能让 Go 和 Rust 同时写同一目录。Agent 共用同一把会话写锁和索引。活动会话禁止删除、分支及编辑附件。自动化与账户删除仍需联调。当前只验证 Linux 本地文件和 PostgreSQL。尚未完成真实迁移、客户端、远端对象存储及全量兼容验收。

## 同机对照

第 3 次 release 测试，旧 Go `SearchConversations` 与 Rust 在同一台开发机同一份合成密文上运行。Go 先返回完整匹配结果，Rust 返回首 50 项与总数，测试比对首、次、末及越界页。7 次取中位数，单位为微秒。只含库内调用，不含 HTTP、数据库鉴权、页面和网络时间。10,000 条是离线构造的压力数据，未改变原创建上限。系统有其他并发编译负载，单次数据不作为生产承诺。

| 10,000 条样本 | 命中 | Go | Rust | Rust 打开正文数 | 密文字节 |
|---|---:|---:|---:|---:|---:|
| 普通目录 | 10,000 | 415,284 | 4 | 0 | 0 |
| 已归档内搜索双语 | 200 | 318,515 | 2,151 | 200 | 650,768 |
| 活动内搜索常见追加指令 | 9,000 | 324,889 | 87,706 | 9,000 | 29,293,496 |
| 仅在系统提示中出现的词 | 0 | 348,492 | 4,633 | 0 | 0 |

首次构建耗时 190,678 微秒，读取密文 32,547,367 字节。模拟进程重启后重新验证耗时 66,316 微秒，解密后的目录快照 9,161,505 字节，复用 10,000 条，读取正文 0 字节。另有 80 条常规样本、改名归档和已读后由 Go 重新读取验证。测量中不把 OS 页缓存区分为实际物理介质读写。普通目录与高命中率全文搜索的工作量不同，需要分别观察。

另用 .81 实际 GetConversation 与 Rust 读取同一份 3,575,673 字节的 1,000 回合合成密文，含追加指令、中断动作等。两端公开 JSON 逐回合和整体比对一致。7 次 release 中位数分别为 19,012 和 12,648 微秒。比较范围为读文件、解密、详情投影和占用统计，不含 HTTP、序列化或模型调用。日志在 server/target/conversations-detail-release.log。

## 复跑

从仓库根目录在本机隔离开发环境执行。`oracle.py` 在临时目录用固定的 `.81` Go 模块和已缓存的 Go 依赖离线编译对照程序，默认产物为 `server/target/conversations-oracle`。PostgreSQL 测试要求测试库名为 conversations，主机必须匹配隔离环境的 LAB_PG，仅对新建的随机 schema 做写入并在结束时清理。

```bash
cd server/crates/conversations
source /root/.cargo/env
source /opt/astering/tools/env.sh
export CARGO_BUILD_JOBS=2
set -eo pipefail
nice -n 10 cargo fmt -p astering-conversations --check
nice -n 10 cargo clippy -p astering-conversations --all-features --all-targets --no-deps -- -D warnings
nice -n 10 cargo test -p astering-conversations --all-features 2>&1 | tee ../../target/conversations-test-http.log
nice -n 10 python3 -B tests/legacy/oracle.py
export ASTERING_TEST_ORACLE="$PWD/../../target/conversations-oracle"
nice -n 10 cargo test --release -p astering-conversations --test differential -- --ignored --nocapture --test-threads=1 2>&1 | tee ../../target/conversations-bench.log
nice -n 10 cargo test --release --all-features -p astering-conversations --lib thousand_turns -- --ignored --nocapture 2>&1 | tee ../../target/conversations-detail-release.log
source /opt/astering/worklogs/a3/env
export ASTERING_TEST_PG="${DATABASE_URL%/*}/conversations"
nice -n 10 cargo test -p astering-conversations --all-features --lib owner_routes -- --ignored 2>&1 | tee ../../target/conversations-pg.log
```

合成 HTTP 测试覆盖真实登录、管理员跨账户访问拒绝、会话注销后拒绝、隐私字段、分支、网盘所有权和文件保留。单元测试覆盖跨账户密文绑定、链接拒绝、目录修复、索引撤销、旧回执、并发改名与已读、取消和授权失败。详细基准输出位于本机 `server/target/conversations-*.log`。不记录用户密钥和真实会话。

第二批验证日志为 server/target/conversations-pg-final.log、conversations-clippy-final.log 和 conversations-test-http.log。隔离 HTTP 用例在写盘前持有数据库用户行锁，等临时密文写成后撤销会话，确认未替换原件。另外覆盖上传去重、四类图片、错误内容、草稿上限、回收站、清理竞争、条件下载及导出包解压比对。

## Svelte 对话记录

入口 [Conversations.svelte](../../web/src/conversations/Conversations.svelte) 使用会话专属的 SDK 和内存查询缓存。目录分页、输入法组合完成后搜索、置顶、归档、改名、创建、分支、删除和刷新失败重试复用同一路由。手机目录从侧边展开，保留主导航入口。聊天正文按实际高度虚拟化，支持首轮、末轮和指定轮次定位。仅在当前回复末尾可见并且未被弹窗覆盖 800 毫秒后才提交对应版本的回执。对话变化、关闭页面或登录失效时放弃旧的界面更新。渲染 Markdown 前拒绝远程图片和原始 HTML，再应用 DOMPurify 白名单。外链在独立标签页打开。

图片和通用文件按需读取。上传可批量选择转 WebP 或保留原件，显示文件序号和传输体积。下方运行界面已改用网盘选择器。JSON、Markdown、ZIP 使用服务端导出。用户可直接下载 PDF，也可单独调用浏览器的打印和保存功能。两者排版所有轮次，在附件原位置放置图片或不可用说明。PDF 下载边界及权限复验见 [阿罗娜直接下载 PDF](ARONA-PDF.md)。系统打印对话框需要设备复验。此批检查覆盖已保存的聊天、分支及附件。运行界面的联测独立记录，真机、软键盘和长时间运行待验。

使用 Go 生成的 1,000 轮密文和带图片的两轮记录，由实际 Rust 进程登录后查看。每次测试建立新的 PostgreSQL schema、文件目录、随机测试密码，API 只绑定回环地址的随机端口，Vite 独占 127.0.0.1:13786。Chromium、Firefox、WebKit 各通过中文 1440×885、390×800 和英文 320×800、430×800 四种视口，含深色。在这批固定样本首屏均只挂载 4 个 article，无横向溢出，最后一轮底部偏差 0 至 1 px。手机正文可用高度 668 px。每个引擎验证搜索、页面切换、首末定位与恶意媒体不加载，桌面场景另测未读回执、跳第 501 轮、前进后退、附件预览、打印前原图与缺图位置、JSON 下载、草稿上传移除、重命名和分支后删除。未模拟模型回复。日志保存在 `server/target/conversations-browser-{chromium2,firefox2,webkit5}.log`，截图在 `server/target/conversations-browser/<引擎>/`，其他检查见 `server/target/conversations-{svelte-final,vite-unit,clippy-ui}.log`。

沿用上文的隔离数据库和 Go 对照程序环境，依次运行以下命令。

```bash
nice -n 10 cargo build -p astering
(
    cd ../../../web
    nice -n 10 pnpm typecheck
    nice -n 10 pnpm exec vitest run src/conversations
)
L=/opt/astering/worklogs/a3
source "$L/pw-env"
for ENGINE in chromium firefox webkit; do
    export ENGINE
    unset BROWSER_PATH
    if [ "$ENGINE" = webkit ]; then export BROWSER_PATH="$L/wk-browser"; fi
    nice -n 10 cargo test --all-features -p astering-conversations --lib browser_journey -- --ignored --nocapture
done
```

## 运行阿罗娜和共享连接

独立库 [agent-runtime](../../server/crates/agent-runtime) 持有请求适配器、流式解码、工具发现、预算和运行状态机。会话服务 [runs](../../server/crates/conversations/src/http/runs) 负责授权、持久化、进程内运行和事件订阅。默认没有业务写工具。接入方使用 `Directory::router_with_tools(identity, Arc<dyn Tools>)` 并实现 [Tools](../../server/crates/conversations/src/http/tools.rs)。

1. `catalog` 按真人身份与可见范围列出潜在工具。运行时再取当前权限、模式、工具模块与删除许可的交集。非核心工具经 `find_tools` 发现后才向模型发送定义。工具未加载时返回结构化下一步。
2. `prepare` 在业务域内核验权限，返回服务端取得的受影响项目、实际工作量、版本和变更前后数据。作用于多个项目的写入检查全部项目。批准的操作如果预览变化必须重新提交用户审核。
3. `execute` 负责在短事务中重验主体、业务权限、项目与版本，按操作 ID 去重后应用确切的变更。模型、SSE 及客户端不得充当授权源。结果不确定时必须返回 `ToolError::Unknown`，不得自动重放。运行时在交付执行前将收据写盘，进程中断时将未完成收据展示为未知。

### 一次会话请求的状态变化

下图展示交互会话。圆括号内文字是页面可读状态，持久化时使用 `turn.status`、`result.stage`、`result.pause` 和每个操作的 `status`，详见 [执行器](../../server/crates/conversations/src/http/runs/worker.rs)、[模型循环](../../server/crates/agent-runtime/src/engine.rs) 与[恢复校验](../../server/crates/conversations/src/http/runs/recovery.rs)。

```mermaid
flowchart TD
    Start(收到新指令) --> Admission{身份、配置和请求编号}
    Admission -->|相同请求| Replay(返回已有回执)
    Admission -->|过期、越权或同编号不同内容| Refused(拒绝)
    Admission -->|新回合持久化完成| Queue(运行中)
    Queue --> Boundary{停止、插话、预算与权限}
    Boundary -->|尚有待处理工具| Check
    Boundary -->|已收到补充指令| Plan(替换尚未执行的计划)
    Plan --> Boundary
    Boundary -->|需要压缩| Compact(保留原文与已完成回执)
    Compact -->|摘要成功| Model
    Boundary -->|可以请求| Model(请求模型)
    Model -->|最终答复| Done(完成)
    Model -->|发现、读取或变更| Check{校验工具、范围与参数}
    Check -->|发现或只读结果| Queue
    Check -->|需要追问| Question(等候答复)
    Question -->|本人回答| Queue
    Check -->|需要审批| Preview(等候审批)
    Preview -->|修改参数或重新审核| Check
    Preview -->|拒绝| Queue
    Preview -->|批准| Revalidate{重验权限、版本与预览}
    Revalidate -->|范围变化| Check
    Revalidate -->|一致| Intent(保存待执行凭据)
    Check -->|策略允许直接执行| Intent
    Intent --> Commit(执行并核实结果)
    Commit -->|明确结果| Queue
    Commit -->|结果不明| Uncertain(只读核对，禁止重试)
    Boundary -->|预算暂停| Paused(等候继续)
    Paused -->|本人继续| Queue
    Boundary -->|主动取消| Stop(停止)
    Model -->|连接失败| Failed(失败)
    Compact -->|摘要失败| Failed
    Queue -. 服务重启 .-> Interrupted(中断)
    Interrupted --> Resume{已有回执与模型状态完整}
    Failed --> Resume
    Resume -->|未确认写入| Uncertain
    Resume -->|安全边界且本人点击重试| Queue
```

一次授权只适用于当前操作和已核验的内容。完成写入前提交的停止或补充请求，会在工作线程取得确定结果后再处理。如果停止请求或时限与未确认的写入同时发生，保留 `WRITE_UNCERTAIN`，禁止直接重试。旧记录只有操作标记 `unknown` 也按未确认展示。用户应先检查对应项目、附件或其他资源，再决定是否发起新请求。

| 迁移编号 | 当前范围 |
|---|---|
| SDK-035 | 手动按批生成摘要、展示进度和停止，复用最近完成的摘要 |
| SDK-036、039、042、043、044 | 独立聊天并发、后台运行、插话、显式停止、审核、预算续段、部分服务商错误重试、SSE 全量和 delta-v1 差量帧 |
| SDK-053、054 | 加密偏好读取和按 revision 保存，保留其他配置和密钥 |
| SDK-057、059 | 读取个人连接和共享能力，按 expected_id 切换共享角色 |

共享配置校验受信任的 `ASTERING_SUPERADMIN_IDS`、有效账户、接受人、来源绑定和有效期。服务端从发送者加密配置载入实际连接，不将密钥、私有路径、工作空间或其他连接返回给使用者。发送中每隔两秒复查，模型响应及工具交付前再确认。单个模型请求开始后，撤权无法收回已发出的内容。当前每账户允许四次并行执行，整个实例最多 32 次。插话和本轮检查点使用同一个队列锁，避免插话刚保存就被后续快照覆盖。模型调用不持有数据库事务或会话写锁。用户停止时，已交付的变更等待确定的执行结果。用户关闭浏览器只中断观察。聊天记录中仅持久化图片引用，继续审核前重新验证归属并从附件读取。

在上文隔离数据库环境下验证。具体脚本见 [agent.rs](../../server/crates/conversations/src/tests/routes/agent.rs) 和 [网络协议夹具](../../server/crates/agent-runtime/src/transport/tests.rs)。运行日志 `server/target/conversations-agent-runtime.log` 记录了连续三次 private_profiles、一次 owner_routes、两个 crate 的常规测试及 Clippy。测试发现读取详情与模型进度写盘偶尔冲突。当前按乐观快照优先，遇到版本冲突时仅锁定该会话再取一次。测试验证共享被撤销、绑定漂移、过期、跨用户访问拒绝、配置过期冲突、幂等请求、独立聊天停止、插话、审批后图片重载、收据防重放、无人审核时跨项目拒绝和不返回测试密钥。协议夹具只使用回环 HTTP，涵盖 OpenAI Chat、Responses、Anthropic、Gemini，逐字节分帧、拒绝、重定向与断流。

```bash
for i in 1 2 3; do
    nice -n 10 cargo test --all-features -p astering-conversations --lib private_profiles -- --ignored --nocapture
done
nice -n 10 cargo test --all-features -p astering-conversations --lib owner_routes -- --ignored
nice -n 10 cargo test --all-features -p astering-agent-runtime -p astering-conversations
nice -n 10 cargo clippy -p astering-agent-runtime -p astering-conversations --all-features --all-targets --no-deps -- -D warnings
```

这批仍处于实现中。旧版检查点只供读取，不能直接继续执行。新请求沿用旧版单会话 200 轮上限，1,000 轮夹具只测历史阅读。尚未完成旧版上下文全部字段的无损复用、自动摘要、真实领域工具、子代理、MCP、联网、在线模型、语音、自动化、端到端长期负载和所有旧响应状态逐项比对。显式要求尚未支持的搜索、MCP 或子代理时拒绝运行。非图片附件只传文件名、大小和编号。正式切换前需要逐项复验。

## 增量响应、压缩及浏览器交互

事件发布和消费遵循 .81 版本序列。建立连接先发快照，稳定文本只发新增后缀，路径异常或过于复杂时退回快照。浏览器按基准版本号校验、按路径复制，丢帧或畸形数据时重新获取当前记录。用户主动停止才会请求 stop，页面卸载只中断读取。流式回复仅在读者接近末尾时跟随滚动。采用 SDK 访问模型配置，显示个人和共享的聊天连接、模板用途与权限约束。草稿使用统一的 DrivePicker，多选附加文件，不再要求手工输入文件编号。桌面 Enter 发送，移动端回车换行。工作中能插话、停止，审核时查看变更前后和修改参数，新的预览必须再次确认。

“压缩对话上下文”在模板与模型面板内。按 .81 实际实现，手动摘要覆盖当前全部轮次，历史摘要只取最近成功的一份。按 UTF-8 字节划分新历史，发送公开文字、文件元数据、操作结果预览和执行收据，不发密钥、原图或私有状态。摘要调用没有工具。空响应和明确的输出截断允许缩短目标再试一次。只在全部批次成功后写入新摘要，原始记录、附件及已读版本保留。中途停止、服务商拒绝和超时均不会覆盖旧摘要。此处未涵盖运行中的自动压缩。

`server/target/conversations-agent-{final,compact-clippy,delta}.log` 包含 Clippy、常规和专门的 PostgreSQL 测试。验证另一会话在压缩过程中仍能运行，重复压缩同一范围被拒绝，失败和停止后前一份摘要仍可使用。差量测试在含 40 KiB 不变文本的样本上验证包含三项改动的帧小于 350 字节。前端 `conversations-agent-{svelte-final,vite-unit}.log` 为 0 类型错误、0 警告、6 项测试通过，含拆分 UTF-8 字符、重连、错误版本和非法路径保护。

浏览器运行使用上文相同的隔离数据库和登录夹具，启用 `export ASTERING_TEST_MODEL=local` 后再执行上文三引擎循环。测试脚本自己构建到 `server/target/conversations-browser/build` 并用 Vite preview 提供静态文件。独立回环 Axum 服务挂载真实会话 API，使用同一隔离登录、单独文件目录、模拟 Gateway 和无副作用的测试工具。未向任何外部模型发请求。Chromium、Firefox、WebKit 在中文 1440、390 和英文 320、430 均实测会话发送、事件观察、插话、停止、切换模板、修改预览和确认执行。桌面另验已上传原件从网盘附加。1,000 轮夹具只挂载 4 个 article，末轮底部偏差 0 至 1 px，正文可用高度桌面 694 px、手机 658 px，滚动区域无横向溢出。日志 `server/target/conversations-browser-{chromium,firefox,webkit}-runtime5.log`，其中 WebKit 还测试手动摘要及结果查看。

## 自有与共享模型设置

SDK-024 至 SDK-026、SDK-057 至 SDK-060 的服务端配置与管理交互已迁入。配置 POST 沿用 .81 全量可写连接集合，服务器另行合并现有偏好、语音别名和未触及的私有字段。浏览器按一个连接保存，不会一并覆盖其他页面的未提交草稿。新客户端回传 `x-astering-settings-version`，避免同一账户在几个页面同时修改造成静默覆盖，版本冲突为 409。旧客户端仍可不带该请求头提交。明文密钥不进入任何响应，安全复制仅接受已保存的同账户、同地址、同协议聊天连接，不能复制共享连接的授权。更换地址以及敏感语音参数时必须重新填写密钥。

接收方只得到该人的共享 ID、公开能力和服务商主机名。可用性检查绑定部署超级管理员名单、双方当前账户状态、限期、加密来源和授权 UUID。授权只涉及模型使用，不授权笔记、会话、任务或工具。管理员选择人时仅返回用户名和显示名等必要字段，不搜索邮箱。批量授权必须全部有效，未到期授权不能重复覆盖，重新授权会产生新的 ID。撤销必须匹配旧授权本身。主机、模型、协议、能力配置、停用或删除会让旧的共享绑定失效。改名和更新凭据保留绑定。临时绑定先写入加密文件，数据库事务失败时它不会授予任何使用权限。脱离绑定后数据库中即使残留失效行也不会重新激活。语音预设由本仓库 .81 的 `pkg/modules/tcyai/speech_providers.go` 函数直接导出，含 7 个提供商与 13 个模型，预设读写通过不代表已完成各家录音通道验收。

按上文隔离 PostgreSQL 环境，在 server/crates/conversations 下使用以下命令复跑。

```sh
nice -n 10 cargo test --all-features -p astering-conversations --lib
nice -n 10 cargo test --all-features -p astering-conversations --lib ::agent:: -- --ignored --nocapture
```

`server/target/conversations-settings-{final,suite,clippy,svelte}.log` 和 `conversations-201-{agent,routes}.log` 记录了 10 项常规测试、部署超级管理员与普通管理员隔离、错误收件人、所有预设可写、重授权、并发保存、权限撤销、旧版 201 返回与停止响应复验。前端生产构建的 Chromium、Firefox、WebKit 在中文 1440、390 和英文 320、430 分别测试复制模型、长期共享、确认撤销、删除、语音预设、指定默认语音及删除后自动清空。三引擎均测试手动摘要。本批日志 `server/target/conversations-browser-{chromium,firefox,webkit}-settings2.log`，本地测试输出含短暂的目录版本冲突 409，客户端重查后断言通过，仍需降低高频更新和目录检索并发时的冲突率。未接触生产或真实服务商。待验收跨设备实时授权变化、原 Go 客户端的完整往返、自动化及浏览器与笔记的草稿交接。

## 语音识别、长时听写与整理

[语音协议](../../server/crates/agent-runtime/src/speech.rs) 负责文件转写、供应商套接字及字幕合并。[模型服务](../../server/crates/conversations/src/http/settings/service/audio.rs) 从账户原有的加密配置取得连接。私有与共享连接在开始、每两秒、结束及最终写入前核验账号、会话和配置。变更期间拒绝继续，避免录音的接收方悄悄切换。共享连接向接收者只返回共享编号作为端点。网络适配器检查目标、固定已核验的 DNS 结果并禁止重定向。测试使用内存中的双向套接字或回环模拟器，未调用外部模型。

- SDK-023、062 的上传识别和文字整理遵循旧版 HTTP 200。指定文字整理连接与实际配置冲突时返回 409。整理失败时保留原始转写。
- SDK-133 与 `/notes/live` 使用同一连接筛选，支持 DashScope、Qwen Realtime、OpenAI 的实时模型。单个套接字最长传入八分钟音频。就绪消息通知客户端提前轮转，并根据登录到期时间再预留 45 秒。时钟、导入、正文追加和计数走笔记公共事务。只有已确认的段落写入数据库，原始音频和临时字幕不落盘。诊断只含请求编号、时间、累计字节和事件计数。
- `/ai/speech/live` 仅回传短口述，支持临时听写和明确提交每条指令。客户端意外断开不会提交指令。站内 X-ASR 经部署者指定的 Unix 套接字通信，不会回退到云端。此部署选项依赖原有识别进程，未在正式服务器使用。
- OpenAI 实时笔记以 20 毫秒窗口测量交流信号，按实际噪声、有效语音、停顿、句尾和中英文连接语动态分段，保留 300 毫秒起音缓冲。最多八次提交等待确认。上游逆序完成时按提交顺序发布，丢失确认或收到冲突终稿即报错。阿里云服务端 VAD 模式下只发结束指令，避免重复提交。
- SDK-138 至 141 支持整理原始转录或文章、按可用上下文拆分、分层归并、取消、断点重试和放弃。整理调用没有工具权限。每次模型请求前后复核账号与连接。后台任务仅在短事务中更新进度，检查文章版本再应用，避免静默覆盖新编辑。登录失效、转录变化、异步代次和重启后中断各自处理。

在 server 目录按上文隔离环境执行下列命令。72 是测试 schema 中新建的合成管理员，仅对最后一个测试命令生效。

```sh
export CARGO_BUILD_JOBS=2
nice -n 15 cargo test --locked -p astering-agent-runtime
nice -n 15 cargo test --locked -p astering --lib live::socket::progress
ASTERING_SUPERADMIN_IDS=72 nice -n 15 cargo test --locked -p astering --lib live::tests -- --ignored --nocapture
```

`server/target/conversations-speech-tests2.log` 记录 11 项通过，覆盖七种 HTTP 请求格式和六种套接字协议、命令半途断开、静音分段及乱序确认、受限目的地和压缩帧上限。`server/target/conversations-org4.log` 记录合成文章与转录的整理、取消、应用和冲突检验。尚需实测各供应商线上账号、实际设备长录音、弱网轮转及 X-ASR 解码性能。这些测试不表示完成了全部旧版故障提示和在线服务验收。

`server/target/conversations-live3.log` 记录 3 项隔离集成通过。使用合成账户和真实 PostgreSQL 表结构，通过回环 HTTP 与 WebSocket 实测连接列表、文件转写、文字整理、配置版本冲突、字幕至正式段落、自动追加正文、再次连接偏移、跨用户拒绝、重复录音、错误帧、令牌失效不保存及共享语音撤权。合成语音源仅在测试构建可用。站内 X-ASR 的套接字路径在该测试构建中固定禁用。

## 语音控制服务

SDK-047 至 052 通过 [导航服务](../../server/crates/app/src/live/navigation.rs) 和 [账户模型选择](../../server/crates/conversations/src/http/settings/service/voice.rs) 暴露能力、个人别名、模板选项、短音频转写与意图识别。别名采用 NFKC、大小写及空白规范化后去重。修改基于私有加密配置的当前版本，使用与其他设置相同的写锁。别名指向的项目、任务、笔记或空间仍需按登录者当前权限查询。模板 id 与预期连接必须一致，每次调用只传当前命令、可选的四条近期命令和页面种类，不向模型提供标题列表、笔记正文、工具或路由写入能力。模型回复严格限制为命名页面和受支持的只读交互。拒绝额外属性、重复键、越界引用、跨页面控件及原话中不存在的资源名称。站内离线服务不可用时不自动向第三方发送命令。

沿用上节的隔离数据库和环境，运行以下测试。

```sh
nice -n 15 cargo test --locked -p astering --lib live::
ASTERING_SUPERADMIN_IDS=72 nice -n 15 cargo test --locked -p astering --lib live::tests -- --ignored --nocapture
```

`server/target/conversations-navigation1.log` 记录 4 项隔离测试通过，包含别名规范化与冲突、个人与他人模板隔离、错误连接、返回未提及目标时拒绝自动打开。`server/target/conversations-navigation3.log` 记录 4 项常规测试通过，覆盖本地模拟 Unix 套接字操作码、请求长度、响应上限、拒绝软链接、意图白名单和录音进度。语音导航正常转写仍需使用实际解码器与硬件验收。

## 语音控制与阿罗娜听写

[悬浮面板](../../web/src/speech/Panel.svelte) 首次点击才加载。用户必须再次选择开始录音，明确看到当前接收方。没有适用录音设备时可改为输入指令。模型理解默认关闭，选择模板后仅在未直接识别的指令上使用。语音和对话独立选模板。选择和播报开关只保留在当前登录会话的内存中；权限撤销、连接消失和模型变化时需要重新确认。历史只有本面板最近四个成功操作，不含候选列表及正文。选用外部模板时，这些短口令和当前的页面种类可发送给所选服务。

导航沿用 .81 的候选消歧、日期、同音和语音节奏逻辑。模型无法生成地址或 DOM 点击。所有候选地址来自固定路由，页面切换经 Navigation.go 检查未保存内容。选中项由 SDK 按当前账户读取。项目和栏目、任务、笔记和转录位置、网盘、日历、星图等依赖各自挂载的视图。尚未挂载的页面返回不可用。修改与提醒类指令不进入意图推断，允许用户明确点击后新建阿罗娜草稿，草稿限当前会话对象一次性取用，不经 URL 传递，也不会自动发送消息。聊天麦克风的文字只进入当前输入框。

录音按 100 ms 的 PCM 帧进入 AudioWorklet 与语音活动检测器。屏幕上的音量柱来自真实帧。流式连接在检测到说话后才开始传输，文件协议在该句结束后才上传。连续输入为每句话重新建立独立的连接，识别期间队列最多容纳 5 秒，超出时主动中断并提示。中途不切换到另一个识别服务，不对无法确认结果的请求重发。关闭、切换账户、页面进入后台、中断或更换输入面板会清理录音。此处与笔记长录音的后台选项是独立的。

```sh
cd web
nice -n 15 pnpm exec vitest run src/speech --maxWorkers=1
```

9 个测试文件共 494 个用例通过，包括中文与英文命令、日期解析、拒绝修改、模糊候选、音频帧、噪声和短句。浏览器按上文运行 browser_journey。浏览器测试脚本中的语音服务与看板使用合成响应，Chromium 还采用本机振荡器模拟麦克风，验证实际 AudioWorklet 输出经套接字进入草稿和导航。此测试不能替代硬件、在线模型或回声环境验收。首次验证还在 320px 看板复现了标题栏账户被挤出屏幕，修改后已增加离线、公告与语音并存时的页面宽度及账户右边缘断言。

## 场景模板、模型目录与连接诊断

SDK-053 至 055 对应加密偏好、按版本提交的场景模板与系统提示词预览。对话模型选择器可进入“场景与偏好”，也支持 `/ai?panel=preferences`。一次性应用和保存默认分开处理。个人模板可另存、修改、设为默认或二次确认删除，最多 20 个。模板复制保留高级参数，不能越过账户权限、全局只读限制或项目白名单。预览根据当前账户、模块和工作模式返回工具说明，实际可见工具仍按需加载。新对话的运行上下文、工具审批结果与项目权限在运行时重新读取。

SDK-046 按供应商协议拉取和分页合并模型列表，支持 OpenAI 兼容、Anthropic、Gemini 及 DeepSeek Anthropic 的模型目录。获取在用户点击后触发，改写服务地址、协议或密钥会取消旧请求，服务端拒绝将保存的凭据用于变更后的目标。未提供目录的语音协议使用预设或手工 ID。目录请求限定同源并固定解析目标，禁用重定向，最多 10 页和 10,000 条。页面每次只渲染 30 项，可按名称或 ID 搜索。选取模型仅回填 ID，不修改用户的上下文及输出设置。

SDK-061 对已保存的个人连接提供文字与语音诊断。文字测试只提供一个合成的只读工具，不读取用户项目。直接文字回复与经过工具回传的结果分开标注。语音测试可选最大 16 MiB 的音频，阿里云两种实时协议支持无音频握手检测。测试时明示外发及可能的费用，仅在用户确认后发送。共享连接的凭据及主机不能通过此处探查。

沿用上文的独立 conversations 合成库、已构建的独立 app、回环测试服务与浏览器夹具。下列 Cargo 命令在 server 内执行，使用 CARGO_BUILD_JOBS=1，浏览器按引擎串行。

```sh
nice -n 15 cargo test --locked -p astering-agent-runtime --lib
nice -n 15 cargo test --locked --all-features -p astering-conversations --lib private_profiles -- --ignored --nocapture
nice -n 15 cargo clippy --locked -p astering-agent-runtime -p astering-conversations --no-deps --all-targets --all-features -- -D warnings
ASTERING_TEST_MODEL=local ENGINE=chromium nice -n 15 cargo test --locked --all-features -p astering-conversations --lib browser_journey -- --ignored --nocapture
cd ../web
nice -n 15 pnpm exec vitest run src/conversations/preferences.test.ts --maxWorkers=1
nice -n 15 pnpm typecheck
```

本批回环单测 13 项、偏好单测 4 项、隔离 PostgreSQL 集成用例和两个 crate 的 Clippy 全部通过，Svelte 类型检查无错误及警告。Chromium 在 1440、390、320、430px 四种尺寸通过模板增改、设为默认、查看提示词、应用、删除、模型目录筛选回填、文字诊断及复制共享流程。浏览器内模型列表由 Playwright 提供合成响应，网络分页和重复游标由 Rust 本机回环服务测试。测试未连接真实模型。证据保存在 server/target 下的 conversations-model-runtime.log、conversations-diagnostics1.log、conversations-diagnostics-clippy.log、conversations-profile-unit.log、conversations-diag-types1.log 和 conversations-browser-chromium-diagnostics1.log。真实供应商、共享撤销途中断网、Android WebView 及联网搜索仍需单独验证。

## 原生联网搜索

SDK-039 的单轮搜索和 SDK-061 的搜索诊断共用 [搜索连接](../../server/crates/agent-runtime/src/transport/search.rs) 与 [证据解析](../../server/crates/agent-runtime/src/transport/search/evidence.rs)。支持 DeepSeek 独立搜索、OpenAI Chat、OpenAI Responses、Anthropic 和 Gemini。可测试个人保存连接或尚未保存的编辑草稿。更改目标后不得带出已保存的密钥，搜索服务必须与主连接同源。共享连接只能由获准用户随会话调用，诊断端点禁止探测共享配置。共享执行记录显示共享引用。

模板和单次发送都能选关闭、自动或必须先搜索。会话运行时，关闭模式不下发搜索工具，并在收到未授权调用时拒绝执行。必须先搜索时，首轮只提供搜索定义，任何非搜索动作、服务商拒绝、缺少协议证据的回复都会终止该轮。普通网页链接或模型自述不能作为联网成功的依据。搜索工具不能执行系统内的业务操作。服务商只收到搜索所需的独立请求，查询词限制 128 个字符，主动拒绝明显凭据和邮箱。该过滤不能识别所有私人信息，敏感场景应关闭搜索。

搜索记录保留耗时、来源、协议、令牌及实际响应，回送模型的摘要和引用列表受限，超过时标记截断。引用默认折叠，外链另开标签页，标题和摘要只按文本显示。Gemini 的原始搜索入口字段按兼容约定保留，不直接渲染 HTML，归因呈现仍待验收。

按上一节命令复跑。回环模型测试 15 项与 PostgreSQL 隔离会话测试通过，覆盖五种协议、模拟 SSE、重复来源、伪造链接、强制搜索时缺少证据、关闭后强行调用、跨账户搜索配置和共享目标隐藏。Svelte 类型检查无错误及警告，使用 `nice -n 15 pnpm exec vitest run src/conversations --maxWorkers=1` 运行 web 中 10 个对话单测通过。证据保存在 server/target 下的 conversations-search2.log、conversations-searchpg1.log、conversations-search-webunit1.log 和 conversations-search-types1.log。模型和搜索均用本地测试替身，未测试真实对外联网。

## 单次 Agent 请求与重放

SDK-056 的 `POST /ai/run` 复用会话执行器、当前账户的模型授权、工具目录、审核与执行边界。独立请求不创建聊天文件，最多提供 12 条用户或助手文本历史。拒绝伪造系统指令、工具结果及不属于会话的附件。需要人工确认时返回待审核结果，调用者应使用有会话 ID 的接口进行后续交互。接收请求后任务独立于 HTTP 连接，已经递交给业务层的写入会等待真实回执。

### 如何重试独立请求

每次新操作使用独立的请求号，建议生成随机 UUID。丢失 HTTP 应答时，保留原登录、原请求号和完整请求体。服务端重新鉴权，再核对登录会话、响应架构地址、请求体指纹、所选 MCP 连接修订以及实际模型连接、协议、目的地与模型标识。共享连接写入回执前只取真实目的地的摘要，对外仍使用授权编号。与 .81 不同，显式连接 ID 会按发起者权限选择。已失效的连接返回 400，防止错误操作其他默认服务。

| 返回 | 含义 |
| --- | --- |
| 200 | 返回第一次保存的公开结果。需要配置、等待审批、连接失败和已记录的写入结果不明均需看正文。看到 `WRITE_UNCERTAIN` 或操作状态 `unknown` 时先对账 |
| 409 | 同进程同一请求正在执行，或该编号对应的请求、登录或模型选择已有变化 |
| 429 | 另一个独立命令正在执行、另一个进程持有该账户的独立命令锁，或本次准入所需的容量已用尽 |
| 503 和 `conversation_outcome_unknown` | 只有准入凭据、应答过大未能保存，或已知的回执丢失、损坏、无法确认。不能据此认定没有写入，也不能换编号自动重试 |

[防重凭据](../../server/crates/conversations/src/storage/commands.rs) 位于 `.tcymc-ai/conversations/<uid>/.run-receipts/`。文件名为请求号的 SHA-256。内容按账户和文件名绑定认证加密，独立于会话目录索引、搜索和导出。执行器在第一次模型调用前原子发布并刷盘，取得结果后再原子替换。落盘内容为指纹、过期时间和可选的公开应答。目录与文件分别按 0700 和 0600 创建。配置缺失的提示也会保存，补选模型后重试旧编号不会启动执行。

- 每个账户的独立命令共用一把非阻塞文件锁，从准入持有到最终回执落盘。其他会话、自动化与其他账户仍有各自的执行槽。模型执行期间不持有数据库事务或账户目录写锁。销户沿用 `cleanup_retired`，核实销户标记及账号不存在，等待本进程执行槽退出，清理该账户的整个会话子目录。
- 单进程最多保留 256 条内存防重记录，只保存账户、摘要、状态和期限。每账户磁盘最多保留 256 条、合计 32 MiB 的已发布密文。新请求没有预留空间时拒绝准入。结果体积超过剩余容量时，第一次应答仍可返回，后续只保留防重复执行的标记。
- 应答保留 10 分钟。未收到结果时从准入起保留 13 分钟，覆盖最多 3 分钟的模型调度和随后 10 分钟的重试窗口。执行器会等待正在提交的写入，文件锁在此期间继续生效。超出保留期，同一编号可能发起新执行。遇到强制退出、写入结果未知或回执期已过时，应先核查业务数据。只在同一受信任的 Linux 文件根、密钥和正常系统时钟下验证了这段时间内的防重。丢失文件根、跨版本回滚和全服务多副本部署不在保证范围内。
- [后台清理](../../server/crates/conversations/src/http/runs/replays.rs) 在启动后分批读取账户目录，一批至多 256 项，此后每日补扫。每个账户只排最早的清理时间，进程最多排 1,024 个账户。清理时先获取同一把文件锁，用密文内认证过的期限判断是否删除。锁繁忙时延后重试，队列遗漏可由新请求或下次扫描补上。无法确认的文件保留待核查。过期的回执即使尚未删除也不会被当成有效应答。

按上文准备隔离 PostgreSQL、合成用户和 Go 互通夹具。在仓库根执行以下命令，普通二进制须提前构建。若用固定的验收构建，可将 `ASTERING_TEST_PROFILE` 设为该二进制在 `server/target` 下的目录名。

```sh
set -eo pipefail
nice -n15 tools/rewrite/lab run python3 -Bu server/crates/conversations/tests/legacy/standalone.py
cd server
nice -n18 cargo test --locked --offline --all-features -p astering-conversations -j1 --lib -- --include-ignored --test-threads=1 standalone storage::commands runs::replays owner_routes_and_references storage::purge
```

[普通二进制演练](../../server/crates/conversations/tests/legacy/standalone.py) 仅使用一次性 PostgreSQL 副本、临时文件夹和没有监听服务的回环端口。两个合成账号保留原登录，实测重启前后三份加密回执字节相同，没有新增会话文件，任务、评论和项目计数不变。换登录、改文、补选模型均拒绝复用旧编号。Gate57 结果见 `server/target/conversations-durable2-binary.log`。Gate58 和 Gate59 又核对了请求号摘要与文件权限，并在同一个连接 ID 下替换本机端口。端口变化时返回 409，改回原端口可取回原回执。两次都通过，日志为 `server/target/conversations-durable4-binary.log` 和 `server/target/conversations-durable5-binary.log`。

[强制中断演练](../../server/crates/conversations/src/tests/routes/agent/standalone/interruption.rs) 从测试二进制启动独立子进程，用真实登录与模拟网关抵达工具写入点。父进程用另一套路由验证文件锁已占用，随后只对该子进程发送 SIGKILL。父进程和新路由重试原请求都收到 503，改文返回 409，工具只执行一次。主动断开 HTTP 连接另测，原工作线程可以写完已知的 `WRITE_UNCERTAIN`，重放只取回原结果。首次 8 项回归见 `server/target/conversations-durable2-test.log`。

补充执行 `owner_routes_and_references` 时，历史合成记录缺少恢复所需的身份、请求和消息起点，原断言却期望可重试。现先核对残缺记录标记为 `incompatible`，再补齐 .81 检查点，核对原有可重试断言和 `recheck`。首次结果见 `server/target/conversations-durable3-test.log`。按上文的本机环境执行下列命令，51 项通过，排除需要独立浏览器环境的 `browser_journey`。同一请求的上游变化、销户期间的在途写入、过期回收、锁忙时重新排队和跨批扫描均通过。与固定 .81 日志对比，10 种工具的 23 个运行时检查点全部匹配。

```sh
# server 下沿用隔离库和 ASTERING_TEST_ORACLE
set -eo pipefail
ASTERING_AGENT_WITNESS=1 nice -n18 cargo test --offline --locked --all-features -p astering-conversations -j1 --lib -- --include-ignored --test-threads=1 --skip browser_journey --nocapture 2>&1 | tee target/conversations-durable4-test.log
python3 -B crates/conversations/tests/legacy/compare_agent.py target/conversations-go-imgagent1.log target/conversations-durable4-test.log | tee target/conversations-durable4-compare.log
```

上一节的 WebKit 串行回归在四种宽度下均通过，包含联网搜索回执、来源折叠、安全外链、测试草稿和单次搜索后恢复策略，见 `server/target/conversations-browser-webkit-search1.log`。

## 并行调查

实验性子代理默认关闭。可以在场景里保存，或在发送前只为本轮勾选。启用后主模型可在一次调用中发起一到四项独立调查。每个子任务有自身的输入、工具发现状态、取消令牌和只读权限，只接收目标与显式补充上下文。子任务不得递归委派、使用外接 MCP、执行写入、扩大模块权限或接收完整父会话和图片。主模型明确提供的上下文仍可能含有私人内容。网络搜索遵循该轮策略。

父执行器持有所有调查，等待全部完成后向模型回送限长报告、失败状态和核实提示。停止或超时会终止在途子任务。每项调查使用剩余操作、轮次及令牌预算的份额，实际报告的用量计入父级。令牌预算仍为软限制，未上报的消耗无法计量。附件和历史继续由父会话管理，子任务不会出现在会话列表里。

```sh
cd server
export CARGO_BUILD_JOBS=1
flock /opt/astering/worklogs/a3/heavy.lock nice -n15 cargo test --locked -p astering-agent-runtime --lib
flock /opt/astering/worklogs/a3/heavy.lock nice -n15 cargo test --locked --all-features -p astering-conversations --lib private_profiles -- --ignored --nocapture
cd ../web
flock /opt/astering/worklogs/a3/heavy.lock nice -n15 pnpm exec vitest run src/conversations --maxWorkers=1
flock /opt/astering/worklogs/a3/heavy.lock nice -n15 pnpm typecheck
```

合成服务设置同步屏障，两个调查必须确实并发才能完成。禁用时伪造委派被拒，开启后只给一个任务提供的上下文不会传给另一个任务。强制请求写入仍被拒绝，业务层写计数保持不变。断言父级汇总用量与停止状态。运行时单测 15 项、隔离 PostgreSQL 集成、前端单测 10 项通过，Svelte 类型检查无错误及警告。见 server/target/conversations-delegate1.log。浏览器测试设置 ASTERING_CONVERSATIONS_SMOKE=1 可只跑 1440 及 320 两档。

## 自动压缩、项目回执与外部 MCP

在会话执行器中，累计计费用量和当前上下文占用分开计算。服务商报告输入用量后，只估算其后的增量。每张图片按 4,096 token 估算。触发值遵循连接的停用开关、显式阈值、上下文窗口与输出预留，无窗口声明时沿用 128,000。明确的上下文溢出允许额外尝试一次压缩，其他 4xx、断流和普通网络故障仍按对应失败处理。等待批准和工具批次执行中不会启动压缩。

摘要沿用手工压缩的分片器和模型授权复核。摘要成功且确实缩短才替换推理上下文，系统约束、当前用户原话、插话、刚附上的图片及本轮执行回执仍保留。历史图片只携带引用。重新开始后要重新发现工具。原会话正文、附件、操作流水不受替换影响。前端可以查看处理阶段和用量。服务端仅对两个本地项目版本工具的明确确认结果置 verified，回执内任务 ID 供浏览器刷新，模型默认只收到变更数量和版本信息。

出站 MCP 的 SDK-340 至 343 沿用 .81 各账户的加密文件、附加认证数据和接口。设置页可以建立、查看、测试、禁用和删除服务器，发起对话前单独挑选当前轮允许使用的连接，默认全关。子代理不继承外部能力。更新比较版本，对脱敏后的公开文档执行 JSON Patch，并限制密钥、目的地址及补丁的来源路径。改地址必须重新提供密钥。服务端与测试响应均不回传密钥。

传输提供 Streamable HTTP 和旧式 SSE。当前仅允许公网 HTTPS，无重定向、系统代理、自动重放或部署方私网例外。地址和 DNS 在建立会话时校验并固定，每次协议请求前重查身份与所选连接修订。工具发现限制页数、总量及字节数。离线 JSON Schema 验证拒绝外部引用、循环、过深组合和超出上限的计算，使用有界正则。发现工具生成本次上下文有效的调用凭据，审核和执行重新取目录与核验契约。外部操作和项目写入范围分开，未知动作按危险操作控制。外部可见的结果始终作为不可信数据。测试期间使用独立 PostgreSQL、回环协议模拟器及内存网关，没有向真实 MCP 或模型提供商发送数据。

复跑前按本文的隔离测试环境设置 ASTERING_TEST_PG、ASTERING_TEST_ORACLE、浏览器依赖及 ASTERING_TEST_MODEL=local，插件生产密钥不可用于测试。

```sh
cd server
export CARGO_BUILD_JOBS=1
flock /opt/astering/worklogs/a3/heavy.lock nice -n15 cargo test --locked -p astering-agent-runtime --lib
flock /opt/astering/worklogs/a3/heavy.lock nice -n15 cargo test --locked --all-features -p astering-conversations --lib private_profiles -- --ignored --nocapture
ASTERING_CONVERSATIONS_SMOKE=1 ENGINE=chromium flock /opt/astering/worklogs/a3/heavy.lock nice -n15 cargo test --locked --all-features -p astering-conversations --lib browser_journey -- --ignored --nocapture
cd ../web
flock /opt/astering/worklogs/a3/heavy.lock nice -n15 pnpm exec vitest run src/conversations --maxWorkers=1
flock /opt/astering/worklogs/a3/heavy.lock nice -n15 pnpm typecheck
```

本批验证见工作区 server/target/conversations-mcp1.log 与隔离构建目录 agent3a.log。运行时单测 21 项、应用工具集成 2 项、合成账户与回环 MCP 服务、Chromium 1440 及 320 两档、会话界面单测 12 项均通过，浏览器覆盖改地址要求重新输入密钥、测试工具目录、保存、删除及密钥不回显。该轮整站类型检查只在并行开发的 Avatar.svelte 报出两个图片事件类型问题，会话模块无异常。尚未验收真实第三方连接、整站迁移或线上部署。

## 会话内追问、导入图片与工具验收台账

`tests/legacy/tools.csv` 位于 `server/crates/conversations` 下。Go 的 `AllTools("write",true)` 实测导出 90 个工具，包含原清点遗漏的 7 个基础定义。另列 `invoke_tool` 调用包装器，逐项注明 Rust 路径、验证范围以及待办。运行时与应用统计分别为 9 项、24 项，未验证的声明不计为已通过。新增工具后应重新运行下方比对并补填实际验证结果。

会话能在需要补充信息时停在 `awaiting_input`，保存选项、用户回答和后续工具记录。已发附件在当前会话范围内按内容摘要读取，排除草稿。只在已授权并支持图像的请求中重新提供图像，文件明文不会留在恢复点。模型可以按 `result_ref` 分段查看当前对话的结果，读取前复查可用工具。连续八次相同调用停止并报告 `NO_PROGRESS`。目录遇到原子替换的旧文件描述符时按并发修改重读，仍拒绝硬链接。

任务描述的插图、替换与移除使用服务端布局、版本及图片摘要定位。仅接受当前会话已发送、归本人所有且可用的图片，写入时锁定任务并复查范围、附件及版本。移除正文节点保留文件和原附件。读写授权、任务附件关联和描述保存落在同一笔事务。旧版布局节点序列化与 Rust 源码片段的字节摘要可能不同，跨版本操作要刷新布局，旧审核无法确认时应重新预览。

```sh
# 在 server/crates/conversations 运行，仅使用独立 PostgreSQL 测试库
mkdir -p ../../target
python3 -B tests/legacy/oracle.py
../../target/conversations-oracle tools > ../../target/conversations-catalog.json
python3 tests/legacy/tools.py ../../target/conversations-catalog.json
cargo test --locked -p astering-agent-runtime --lib
cargo test --locked --all-features -p astering-conversations --lib replacing_a_snapshot
cargo test --locked --all-features -p astering-conversations --lib private_profiles -- --ignored --nocapture
cargo test --locked -p astering --lib assistant::images::tests
cd ../../../web
pnpm exec vitest run src/conversations --maxWorkers=1
pnpm typecheck
```

`server/target/conversations-interactive{1,2}.log` 记录了 23 个运行时单测、原子替换和硬链接回归、会话与 PostgreSQL 测试、两项图片定位及参数校验单测、14 个前端单测与全站零错误零警告。首轮轮询与原子替换竞争时遇到了 503，修复后复测通过。会话授权测试使用合成模型与替代领域实现，尚需真实隔离任务领域的端到端写入和多人协作复查。

## 项目图片与会话到任务的隔离联测

新增 `list_project_background_images`、`get_project_background`、`set_project_background`、`clear_project_background` 和 `save_chat_image_to_drive`。模型只能提交会话已有的来源摘要。来源包括用户已发送图片、已成功保存的本人原件、用户给出的公开图片直链和已验证搜索证据。关闭联网后仅使用已保存文件。候选列表不下载图片，不泄露完整链接，纯模型回复不会成为下载授权。公开图片下载限制 HTTPS、域名和格式，拒绝身份信息、查询串、跳转、私网目标和超过 8 MiB 的响应。请求沿用 DNS 校验与地址固定，绝不携带用户会话或模型认证头。

审核预览展示真实缩略图，审核绑定原始内容摘要、原背景、来源、项目、用户和网盘修订。重新批准仍需重新校验。执行阶段复用本次校验的字节，避免在不可取消的事务阶段重复下载。`request_review=true` 始终要求明确审核。清空背景保留文件，项目只读成员看不到上传者的私人网盘 ID 和文件名。独立保存到网盘时拒绝带有项目写入白名单的请求。上传图片会复用网盘原件或导入经服务端校验的图片。

```sh
# 仅用于指定的隔离 PostgreSQL conversations 数据库和临时文件夹
cargo test --locked --all-features -p astering-conversations --lib only_owned_files
cargo test --locked -p astering --lib assistant::tests::domain::real_image_actions -- --ignored --nocapture --test-threads=1
```

`server/target/conversations-background2.log` 的来源单测与真实事务串联测试均通过。应用测试创建单独的 PostgreSQL schema，复制表结构并单独创建序列，使用真实登录、路由、服务端权限和持久化，只有提供商与图片下载由本地 Rust 对象模拟。覆盖草稿排除、读写隔离、错误的项目范围、强制审核、共享项目的背景隐私、图片插入与编辑移除、过期布局拒绝、联网关闭、只下载一次、已有网盘文件复用，以及删除对话后任务附件仍然存在。上批浏览器补验见 `server/target/conversations-browser-chromium-interactive.log`，1440 与 320 均通过。新增项目背景的界面联测及线上模型调试仍待完成。

### 看板、项目视图与日历工具

`assistant/lanes` 将工具读取接到网页的权限、视图筛选和排序版本上。只看栏目时只算数量，指定栏目后按页加载其任务。创建、更新、移动、重复任务返回栏、默认与完成栏、手排顺序和删除均复用人工操作的事务函数。删除栏目会预览目标和受影响任务数量，指纹还绑定当前成员范围内的任务集合。审核后服务端重新鉴权、检查指纹和容量，文案不能充当审核或成功凭证。日历按指定时区和半开日期区间过滤。前端仅从服务端核验过且成功的内建操作失效相关缓存，忽略第三方工具和失败记录。

在上述合成库、私有文件夹和模拟提供商上，从 `server` 运行 `cargo test --locked -p astering --lib assistant:: -- --include-ignored --skip lab_domain_actions --skip lab_snapshot_actions --test-threads=1`。`server/target/conversations-lanes1.log` 记录 6 项通过，覆盖真实登录、发现与聊天调用、访客与只读权限、编辑者和管理员范围、栏目上限、单栏翻页、截止日期、审核中变更、手排顺序冲突与删除后两个任务保留。在 `web` 运行 `pnpm exec vitest run src/conversations --maxWorkers=1`，16 项通过。负 ID 保存筛选器、真实模型与多浏览器审核重放仍待联调。

### 笔记、星图、协作及跨项目批量工具

Rust 的应用目录已声明 81 项工具。另有 9 项位于运行时，合计覆盖 .81 合成目录里的 90 个直接名称。相同名称不保证请求、响应与业务副作用完全等价。清单按实际验证范围记录，仍需按旧版样本做副作用、错误和边界差分。

- 在模板的工具模块中分别控制笔记、星图、项目和任务。站内账号及项目授权仍是上限，关闭某个模块后它的工具不会出现在发现结果中。写入时取服务端实际数据生成预览，等待审核期间不持有数据库锁。批准后重新鉴权并核对版本。只有运行时白名单内的本机写操作及服务端成功回执能更新界面缓存。
- 笔记正文按字符而非字节分页。后续页和修改均绑定版本，删除预览还核对原始分句状态。星图复用空间权限、团队角色、HTML 清洗、历史修订和回收站规则。重新授权前不能凭一份旧预览继续编辑。
- 项目新建、完成、公告、时间线、历程、任务标签、评论、打卡、负责人、关联与直接用户共享调用人工操作的读写逻辑。共享审核显示账号、直接权限变化、实际权限和下级项目数。移除直接共享后，继承和团队授权仍可能有效。非管理员、账号名称与编号不符、跨越受限项目和失效账号不能新增授权。
- 批量修改只接受 1 至 25 个不同的任务。按序锁定源和目标项目、视图及任务行，校验当前任务所属范围、版本和目标栏容量。任一项失败会回滚整批修改。跨项目移动沿用任务编号别名与默认栏目规则，审核中列出移动目标和任务字段差异。删除需要明确允许删除任务，并沿用人工软删除逻辑。前端按服务端核实的项目与任务编号刷新相关缓存，不把模型回复或外部 MCP 数据当作授权。

使用此前的 .81 合成工具目录以及隔离 PG 连接 `ASTERING_TEST_PG`，并设置 `ASTERING_SUPERADMIN_IDS=72`。数据库必须为独立的 `conversations` 测试库。各领域用例在随机 schema 复用表定义，临时分配用户，不读取现网行，也不连接真实模型。下列命令分别在 `server` 和 `web` 执行。

```sh
cargo test --locked -p astering --lib -- assistant:: notes:: compass:: tasks::routine:: --skip lab_domain_actions --skip lab_snapshot_actions --include-ignored --test-threads=1
cargo test --locked -p astering-agent-runtime --lib -- policy:: engine:: --test-threads=1
pnpm exec vitest run src/conversations --maxWorkers=1
pnpm typecheck
```

`server/target/conversations-notes4.log` 的应用测试 22 项通过，覆盖一批跨项目更改中的回滚、再次授权、成员访问、评论与关联、录音分句、版本冲突、剧本化的工具发现和审核。以上使用合成账号和本机模拟模型。另有 19 项对话前端单测在 `server/target/conversations-notes2.log` 通过。完整浏览器联测、旧版副作用差分及父级隔离测试库的用例仍需另跑。

### 固定工具声明与模型协议

保留 90 个直接名称，另有 .81 的 `invoke_tool` 包装器。运行时用稳定的函数入口发送请求。调用 `find_tools` 后把授权范围内的参数结构写入工具结果。按全名命中时只提供该项，关键词一次最多五项，后续请求的工具声明不随发现列表增长。已加载工具可在当前轮次内复用，自动压缩后按需重新发现。跨对话不会继承其他人的授权。兼容直接工具调用，未加载的非核心调用仍需发现。交互入口不能把 `invoke_tool` 再嵌套成另一个入口，也不能经由它调用联网搜索、委派或 MCP。

执行队列按实际工具名称验权、审核和计费。原请求保留模型给出的调用编号与函数名，审核时编辑的参数回填原包装。Gemini 请求使用 `parametersJsonSchema`，按上游返回的真实编号配对；缺少编号时仅在本地追踪，临时编号不回送。上游签名只在当前请求或加密暂停记录内保留，恢复后用于同一模型的协议配对。公开消息、工具回执、完成记录和摘要不带签名。思考文本不写入上述记录。

`server/target/conversations-prefix1.log` 中运行时 27 项和隔离服务 `private_profiles` 联测通过。包括 60 个工具逐个发现后声明未变、上限校验、禁止跨入口、审核编辑、切换权限、Gemini 暂停恢复、共享连接及附件读取。仍需在线协议互通和长时间负载验证。没有在本轮使用真实服务商密钥。

```sh
cargo test --locked -p astering-agent-runtime --lib -- --test-threads=1
cargo test --locked --all-features -p astering-conversations --lib private_profiles -- --ignored --nocapture
```

### 工具权限、连续听写与多模态证据的补充回归

从 .81 的 `ScopedTools` 和 `NeedsReview` 生成 324 组策略组合，核对项目任务、笔记、星图、模式、批准和删除权限。增加动作关键词区分，避免“移动”和“移除”、“分配”和“取消分配”误命中。用途是核对工具可见性与审核判断，不能替代业务变更的逐项副作用验收。于 `server/crates/conversations` 下执行下列命令，合成库、Go 环境与前文一致。

```sh
python3 -B tests/legacy/oracle.py
../../target/conversations-oracle matrix > ../../target/conversations-policy.json
../../target/conversations-oracle tools > ../../target/conversations-catalog.json
cargo test --locked -p astering --lib -- assistant::tests::discovery assistant::tests::legacy_tool_contracts --include-ignored --nocapture --test-threads=1
cargo test --locked -p astering-agent-runtime --lib -- engine::discovery policy:: --test-threads=1
cargo test --locked -p astering --lib -- live:: assistant::tests::domain:: --include-ignored --nocapture --test-threads=1
cargo test --locked --all-features -p astering-conversations --lib
cargo clippy --locked -p astering-conversations -p astering-agent-runtime --all-features --lib --tests --no-deps -- -D warnings
```

- `server/target/conversations-authority-1.log` 应用 3 项和运行时 5 项均通过。`conversations-speech-review-1.log` 的 19 项通过，覆盖合成 PostgreSQL、授权撤销、模拟上游 WebSocket、不重复执行和多域工具。
- 语音流只对已定稿结果执行操作。分句顺序取自首次出现位置，忽略迟到的草稿和重复定稿，相互矛盾的定稿中止本轮。接收结束时再次核验会话与共享权限。录音时不因共享目录刷新切换提供商。连续听写可直接向未发送的草稿分句追加，保留用户手工修改。语音、原生前端用例共 509 项通过，结果见 `conversations-speech-tests-2.log`。Chromium 合成麦克风覆盖桌面与 320 像素视口、离线和公告共存，见 `conversations-browser-chromium-speech-review2.log`。尚未用真实设备、麦克风或线上供应商测量速度和准确率。
- 发送时只在当前账户的当前会话内解析授权附件。当前轮优先，再由近及远补充历史，保留每条消息内的附件顺序。相同文件只送一次。使用网盘所有者、大小与内容指纹核对文件，模型只能看到文件名、类型、大小及工具可用的附件 ID。图片允许读取像素，GIF 只传第一帧 PNG。UTF-8 文本按 64,000 字节边界截取，二进制文档只附元数据。读入和图像编码总量各限制 64 MiB，预览及元数据合计 1 MiB。历史附件放不下时保留查询线索，当前附件失败直接报告。
- 附件正文和图像字节在运行时内存中临时装配，不直接写入工具回执、持久消息或检查点。审批恢复时按原始轮次和附件 ID 重新获取。模型对内容的引用仍可能出现在回复中。`server/target/conversations-media2.log` 记录四种协议的本机模拟、跨会话拒绝、审批恢复、重复附件和预览边界。运行时 28 项、会话库 22 项及独立的 `private_profiles` 联测通过。另 6 项显式隔离测试不随普通单元测试执行，包含已单跑的 `private_profiles`，详见前文。两个库的 clippy 检查通过。

## 连续语音控制与阿罗娜浮窗

`server/target/conversations-browser-chromium-commands2.log` 的 1440 和 320 两次验证都在一条控制连接上接收两次指令，忽略相同定稿，未执行写操作。`conversations-speech-tests-4.log` 前端 515 项通过。真实麦克风和上游识别准确率未在此模拟中测量。

浮窗沿用本仓库 `frontend/src/assets/arona/arona.png` 和 `frontend/src/composables/useFloatingAronaGeometry.ts` 的布局规则。只把坐标与大小写入原布局键。草稿、未发送的权限选择、模型和 MCP 选择仅留在当前登录内存。当前标签页按登录隔离，`sessionStorage` 只记录选中的会话 UUID 以及至多 32 个执行游标，退出即清理。禁用浏览器存储时仍能在站内切换。最小化或切页不终止后台执行，同一轮共用一个 SSE 观察器。后台只在收到可信的本地写入回执时失效相关数据，同时发出同登录标签页的刷新信号。外链、URL 查询内容和文档正文不会作为浮窗的页面提示传给模型，禁用项目工具时也不携带项目和任务提示。

按本文的隔离数据库、模型模拟器和浏览器环境设置复跑。`web` 内执行 `pnpm exec vitest run src/conversations --maxWorkers=1`、`pnpm typecheck`。`server/crates/conversations` 内按上文运行浏览器循环，针对浮窗增加 `ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_DOCK_ONLY=1 ASTERING_TEST_MODEL=local`。`server/target/conversations-dock-unit5.log` 中 27 项通过，`conversations-dock-types5.log` 无错误和警告。`conversations-browser-chromium-dock3.log` 完整主流程通过，期间 320px 出现一次暂时的 429 后恢复。`conversations-browser-{chromium,webkit}-dock4.log` 使用修订后的配置记忆逻辑，中文桌面和英文 320px 全部通过。覆盖鼠标与键盘调整、取消与复位、模拟缩小可用高度、切页不销毁编辑器、恢复草稿与模板、转完整页、后台执行至未读、同一轮只发一次事件请求、聊天内容不写入浏览器存储。此组不含真机输入法和系统后台冻结。

### 断流恢复、任务窗口与指令诊断

观察者按会话合并请求，遇到空流、意外结束或临时网络错误会读取已保存的回合，再按有上限的退避重连。恢复观察不会重新发送原请求。已经同步过的动作不会因再次收到快照重复执行前端刷新。浮窗和语音面板在原生任务对话框打开时进入该对话框的可操作层，关掉后回到原处。录音和草稿由原组件延续。

语音控制设置中的“指令诊断”只在当前标签页的本次登录内保留最近 12 条记录。首字、停顿、转写收尾、意图识别、查找和跳转分开计时，跳转值表示路由调用所用时间，不包含下页所有资源的加载。用户可以复制 `astering-voice-1` 报告或一键清空。退出登录即清空。报告不含录音、转录文字、模型名称、连接地址、资源标识或个人信息。

- `server/target/conversations-browser-{chromium-dock6,firefox-dock5}.log` 对应桌面和窄屏测试。Chromium 故意中断一次 SSE，浮窗最小化后仍能恢复结果。第一次抵达确认弹窗的回执与确认后的新回执分开处理。
- `server/target/conversations-browser-chromium-traces4.log` 中 1440px 中文和 320px 英文均通过，包括任务详情弹层、语音控制、诊断复制与清空、听写时保留人工编辑、连续转写去重和结束后的未读提示。用本机音频信号和模拟 ASR 事件。只测界面和控制协议，未测真实上游响应时间与字错率。
- 在 `web` 下执行 `pnpm exec vitest run src/speech src/conversations src/native --maxWorkers=1`。本次 `conversations-speech-tests-traces1.log` 记录 548 项通过。浏览器测试按上文隔离配置运行 `browser_journey`，启用 `ASTERING_CONVERSATIONS_SMOKE=1` 和 `ASTERING_TEST_MODEL=local`，取消 `ASTERING_DOCK_ONLY`。

## 加密文件跨版本读写与回退

[verify_roundtrip.py](../../server/crates/conversations/tests/legacy/verify_roundtrip.py) 仅在隔离实验网络的临时数据库和文件树内运行。复用 [restore.py](../../tools/rewrite/restore.py) 检查内部网络、复制合成基线并回收临时库。脚本给本次副本中用户名与 ID 一致的合成用户 mapper 授权，其他测试默认不开启该授权。为控制请求频率，文件与共享验证各自启动服务，按 .81、Rust、.81 的顺序读写同一份数据。合成的四个账号各用独立会话。已有的 Go 样本构造器预置一个完结回合，其余会话、文件、设置与授权都通过 HTTP 创建和修改。

本机已准备实验库且已编译 `astering` 调试版时，从仓库根目录执行以下命令。不要传入生产数据、真实登录凭据或上游令牌。

```sh
source /opt/astering/tools/env.sh
source /opt/astering/worklogs/a3/env
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export DATABASE_URL="${DATABASE_URL%/*}/identity"
nice -n15 python3 -B server/crates/conversations/tests/legacy/oracle.py
nice -n15 tools/rewrite/lab run python3 -Bu server/crates/conversations/tests/legacy/verify_roundtrip.py
```

实验库入口只用于运行隔离脚本。库名由进程生成并注册，只有已登记副本能启动测试服务。脚本不会改动 identity、reference 或候选环境。

| SDK | 本次核对 |
|---|---|
| 024–026、059 | 管理员为阅读者授予长期文字连接和一天语音连接，核对授权版本、成员姓名、协作权限边界和接收方默认选择。两个服务都能读取并撤销彼此写入的授权。重复撤销、失效选项及其他用户均不能替代原授权。 |
| 027–034、037–038、040–041、044–045 | 建立、查询、重命名、置顶、归档、分支、确认已读、空闲停止、删除。重复上传和从网盘重新附加保持文件 ID，校验下载字节与正文导出，三个其他账号不能读取、移除或复用私有附件。 |
| 036 | 模拟客户端分别接收 activity 和 delta-v1 的首个 snapshot，校验最新回执与缓存头。持续流和断线另有浏览器与回环模拟测试。 |
| 047–049、051、053–055、057–058、060、340–342 | 校验别名归一化、模型与语音选项、提示词和工具结构、模板必填权限、并发版本、模型配置保留密钥，以及 MCP 整体写入与单项补丁。检测响应和私有文件不包含合成密钥明文。 |
| 035、039、042、043 | 本次只验证另一个用户访问被拒绝。即使没有可用模型，只查询本账户目录，优先返回 404。落盘前仍在写锁内校验实际记录和当前身份。正向模型执行由独立模拟服务验证。 |

`server/target/conversations-exchange-6.log` 记录三阶段真实服务测试通过。这里不需要验证码。023、046、050、052、056、061、062、343 的模型或外部服务调用不包含在此次读写演练内。没有向真实模型、语音服务或外部 MCP 发送任何请求。

## 进入阿罗娜直接起草

`/ai` 和悬浮窗共用新消息输入区。点示例只填入草稿，仍需用户手动发送。需要写入的示例显示“逐项审核”，保留当前模型、作用域、模块和预算，切到逐项审核并禁用删除。没有配置或未选默认模型时直接给出相应入口。只有明确发送、确定上传、从网盘选入文件、主动新建或接收其他页面交接的草稿才会创建会话。草稿和待重试键只保留在当前登录的内存中。

保留深链的正整数 project 参数，避免把其他查询参数、临时草稿和 URL 片段带给模型。初次发送在会话已创建后失败时，保留原文字、请求键和已选范围，复用同一会话重试。仅发送附件时按界面语言附上明确的文件阅读提示。

`server/target/conversations-speech-tests-welcome.log` 记录 552 条单测通过，`conversations-speech-types-welcome.log` 记录类型检查无错误与警告。在本节前的浏览器隔离命令中设置 `ASTERING_CONVERSATIONS_SMOKE=1`、`ASTERING_TEST_MODEL=local`、`ENGINE=chromium` 可复跑。加 `ASTERING_WELCOME_ONLY=1` 只跑起草交互。完整回归 `conversations-browser-chromium-welcome5.log` 通过 1440 中文与 320 英文两组。包括起草、示例、取消上传、纯附件发送、未配置模型，以及主动模拟首次请求被拒绝后重试，随后继续验证历史列表和千轮记录、语音、权限审核与悬浮窗恢复。日志中的每组一次 400 由脚本注入。

## 兼容 .81 的工具回执

原版 `pkg/modules/tcyai/runtime.go` 将操作编号写入动作的 `result_ref`，Rust 写工具沿用这一关联，未生成操作的只读调用继续生成独立引用。任务插图、手动顺序、协作权限与项目背景卡片均匹配唯一回执编号、工具名、精确参数、成功状态、服务端验证结果和项目范围。缺少任一要素、来源是外接 MCP、重复编号、返回失败或结果不确定时均不生成快捷链接。旧版插图保存返回的 HTML 只做类型检查，不参与渲染。项目权限区分直接与实际权限，打开手动顺序时自动指向对应看板栏目或以位置升序展示的列表。

`tests/legacy/main.go` 专为浏览器 70 行目录准备一条 .81 加密记录。用 `tests/legacy/oracle.py` 从固定的 .81 归档重新构建 `conversations-oracle` 后按上节起草交互复跑，可验证五条有效回执、一条错配动作及正文中的外部图片地址。浏览器测试切换整页前等候最终会话存储占用查询完成，避免中途打断触发 WebKit 网络错误。记录见 `server/target/conversations-browser-chromium-receipts1.log` 和 `conversations-browser-webkit-receipts4.log`，1440 中文和 320 英文均通过。运行时单测 28/28，Web 会话、语音与原生联动单测 557/557，类型检查零错误和警告。

## 语音草稿和识别后整理

阿罗娜麦克风面板的设置入口可选录音文件、手动整理全文、开启停止后整理。最后一项只在当前草稿里主动启用，记录期间输入的非音频内容不会提交给整理模型。连续说话的多段结果只在停止后整理一次。手工修改已识别的内容会跳过自动整理。若整理结果返回前用户又编辑过，原草稿优先保留，显示可供复制的建议。保留手动撤回、取消、直接发送和离开即终止的能力。请求携带当前整理连接的 expected_id，连接变更不会静默替换模型。

复用现有语音请求和 WAV 编码，转写文件不自动发送到聊天，也不加入网盘。流式协议先转换至对应 16 或 24 kHz 单声道，本机短语音不超过 15 秒，在线原始与转换后各不超过 16 MiB，另外遵守不同协议上限。提交时将原文件名替换为通用名称。选择文件期间若连接变动需重新确认。

用浏览器隔离命令设 `ASTERING_TIDY_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local ENGINE=chromium` 运行。脚本合成音频，在浏览器替代模型、WebSocket 和转写响应，不访问真实麦克风。证据 `server/target/conversations-browser-chromium-tidy2.log`，1440 中文和 320 英文均通过，包括共享连接、逐段编辑、撤销、延迟响应保留手工修改、8 → 24 kHz 帧转换及无自动发送。Web 单测 562/562，类型检查零错误与警告。

## 触摸长按听写

阿罗娜输入区支持触控和手写笔按住 350 毫秒说话，松开将最终结果放进草稿，向上或横向移动 72 像素可取消。最左端的麦克风也能向上取消。短按和桌面点击仅打开面板。录音权限尚未就绪、出现第二触点、指针捕获丢失、切换到后台和页面卸载时会放弃当前手势。录音提前达到时限时，先保留结果，松开确认后再写入。

复用上节的浏览器隔离命令，`server/target/conversations-browser-chromium-hold2.log` 记录桌面鼠标长按不自动录音，320 像素移动端通过浏览器调试协议派发触摸，实际验证加载中松开、按住、松开、上滑取消和轻点。使用本地合成音频，不涉及物理设备授权弹窗。语音、对话和原生联动单测合计 564 条通过。

## .81 工具预览与私人筛选看板

用 .81 与 Rust 分别启动全新隔离实例，比对 SDK-055 的工具预览。工具名、入参、必填项、类型、枚举、字符串长度和数字上下界递归检查。四组权限下工具名分别为 90、35、19、9 项，两端完全相同。首轮旧版 90 项对新版 87 项，新版漏列网页搜索、子代理及两项 MCP，且把内部调用封装列作独立工具。现在预览仅列通用协议，实际请求仍按单次开关、可用连接和角色决定模型能看见及能调用的工具。找不到已授权的连接、强制搜索未完成、子代理再次委派及跨账户读取都不能通过封装调用绕开。MCP 更改和撤销后的旧审核结果不得执行。

逐项比较中恢复了日常打卡周期结束提醒、时间范围、批量任务字段长度等约束。保留并逐项校验 64 处参数差异，包括哈希长度、整数精度、安全颜色、日期类型、标签标题及必要的非空校验。新任务没有已有附件，封面 ID 只能留空或填 0，关联附件后用更新工具指定。新建任务的可选初始栏目与完成状态属于扩展项。约束差异清单由 `verify_catalog.py` 中的 `reviewed` 显式校验。此检查覆盖调用契约，不代表每个现实服务商或操作副作用已经实机验收。

9 项栏目管理工具可以使用本人的负编号筛选看板。读取按当前可访问项目和筛选表达式交集计算，个人筛选不自动赋予任何任务权限。移动和设置重复任务归位时先锁实际项目与任务，随后锁个人筛选和视图，再次核验成员、列、容量及权限。明确限定写入项目的请求不能改跨项目的个人筛选板。API 令牌只可通过获授对应看板操作的入口操作所属人的筛选。分享链接和日历凭据不能借用此权限。未命中筛选的任务与撤权后的旧记录不能写入或展示。

`.81` 在隔离数据上移动命中筛选的任务也曾返回 HTTP 409 / 20250，要求另一个项目锁。Rust 服务同一用例正常移动，账户本人及精确授权的本人令牌返回 200，未命中任务返回 403，操作作用域不足返回 401，其他用户与他们的令牌均为 403。前端筛选界面单独验收。

本机复测使用专用实验库和临时结构，不调用外部模型。先按上文准备 Go 目录契约、授权矩阵与隔离环境。

```bash
tools/rewrite/lab run python3 -Bu server/crates/conversations/tests/legacy/verify_catalog.py
tools/rewrite/lab run python3 -Bu server/crates/conversations/tests/legacy/verify_saved.py
cd server
cargo test --locked -p astering-agent-runtime --lib
cargo test --locked -p astering-conversations --all-features --lib private_profiles -- --ignored
cargo test --locked -p astering --lib -- assistant:: --skip lab_domain_actions --skip lab_snapshot_actions --include-ignored --test-threads=1
```

对应本机证据位于 `server/target/conversations-{legacy-runtime-2,legacy-contract1,contract-4,filter-profile-5}.log`。运行时 29 项、会话 23 项及私有模型与共享连接联测通过。应用域含临时 PostgreSQL 的 18 项通过。负项目的令牌支持随后使用相同测试库的完整 .81 与 Rust HTTP 进程交叉验证。

### 草稿批量上传与失败恢复

- 在阿罗娜输入区域粘贴、拖放或选择本机文件，按会话剩余名额预检 16 项上限，每项最多 32 MiB。一批只选一次原件或 WebP。逐个提交带登录验证的同源 SDK 请求，显示表单实传字节、速度与进度。取消仅中止未完成传输，成功项保留，可单独重试失败项。首次明确确认后才创建空会话，重试不新增会话，不自动发送消息。重载页面不会恢复本机 File 对象。
- 复跑本页 `browser_journey` 时额外设置 `ASTERING_TRANSFER_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local`。Chromium、WebKit、Firefox 均通过 1440 中文与 320 英文，包括粘贴超额、取消、拖入两张图片、模拟第二个请求返回 503、单项补传、追加文本附件及不发送。Chromium 与 Firefox 可额外核对重传文件名。WebKit 拦截器未提供 multipart 原始包，按真实服务返回的草稿数量与文件名断言。手工复查 320px 时发现第 3 张附件曾横向折行至视区外，已改为单列纵向滚动，增加横向溢出检查。隔离日志为 `server/target/conversations-browser-{chromium,webkit}-upload3.log`、`server/target/conversations-browser-firefox-upload4.log`，`conversations-speech-tests-transfer1.log` 566 项通过，`alerts65-types.log` 0 错误 0 警告。

### 可见过程与服务商能力提示

对照 .81 的 `useAronaDisplayPreferences.ts` 与 `TcyAISettingsForm.vue`，全屏和悬浮窗按登录用户复用设备内三项回复偏好，跨标签页同步。显示中间公开回复、工具执行情况、每轮用量和耗时。历史偏好 `expandReasoning` 只控制展开请求统计。没有展示原始推理字段。默认展示最近 6 个步骤，可展开更早的记录。遇到重复轮号时保留原始执行日志，不推断调用和轮次的对应关系。

模型列表返回的输入类型与额度经校验后可按需填入当前草稿，选择模型本身不会覆盖既有参数。更换地址、协议或密钥后原有建议失效。验收时按上文重新编译 Go 合成夹具，设置 `ASTERING_DISPLAY_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local` 运行 `browser_journey`。Chromium 与 WebKit 各通过 1440 中文、320 英文的初始偏好、修改、刷新保留、重置、模型手动应用、密钥修改失效、测试连接、共享和撤销等操作。使用隔离服务和模拟目录响应。证据为 `server/target/conversations-browser-{chromium-display1,webkit-display2}.log`、`server/target/conversations-speech-{tests,types}-display1.log`，570 项通过，类型检查零错误和警告。

### 可复核诊断和缓存计量

在“执行记录”中按需查看该回合由应用保存的系统提示词、每轮用量和工具定义大小。执行及压缩诊断在浏览器按字段白名单生成，可预览、复制、下载相同 JSON。仅含状态、阶段、协议类别、时间、计量、追踪 UUID 等，不包含提示词、录音、文本、地址、模型名、工具名、参数、结果或原始错误文本。每份报告最多保留最后 48 轮模型请求、64 条动作、64 条操作和 8 项自动压缩细节，其余保留总数，未上报的值显示为未知。总用量与主模型缓存样本分开，命中率按有读数的各轮缓存令牌总量除以这些轮的输入总量计算，另列写入总数和各自有样本的轮数。压缩、子代理或缺报轮次不会被错误当作缓存未命中。

沿用 `ASTERING_DISPLAY_ONLY=1` 的隔离命令，Chromium 1440 中文及 320 英文通过提示词本地折叠查看、哨兵文本隔离、真实下载文件与预览逐字对比。证据为 `server/target/conversations-browser-chromium-report1.log`、`server/target/conversations-speech-{tests,types}-report1.log`，574 项通过，类型检查零错误和警告。

Rust 将服务商明确给出的创建缓存令牌数放在可选 `usage.cache_created`，缺报省略，显式零保持为零。按 [Anthropic 缓存计量](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) 和[流式累计值](https://platform.claude.com/docs/en/build-with-claude/streaming) 分别计普通输入、读取和创建，多个消息帧覆盖已知累计值。按 [OpenAI Responses 缓存计量](https://developers.openai.com/api/docs/guides/prompt-caching) 读取 `input_tokens_details.cache_write_tokens`，不把读写量再次加进输入，也不重复相加各存活期细项。旧记录缺字段的往返测试、累计帧和混合缺报测试在 `server/target/conversations-measurement1.log`，运行时 31 项、会话 24 项、隔离 PostgreSQL `private_profiles`、两包 clippy 均通过。本次未向外部服务发送模型请求。

### 从 .81 继续未完成的回合

对应 SDK-030、036、042、043、044。切换前仍需停止入口并排空原服务，同一个文件目录不能让新旧服务并发写入。读取不会恢复执行，也不会改写旧记录。仅在会话所有者明确选择继续后，Rust 才重新核验授权并保存本地状态。旧提示中的权限由当前执行上下文替换，旧回合后续每项写操作都须确认。

| .81 最后一轮 | 可以进行的操作 |
|---|---|
| 服务商响应中断、模型阶段中断、主动停止后仍有待处理的插话 | 确认所有已执行操作均有匹配回执后，继续原请求与最后未处理的插话。仅有已保存上下文的早期记录须有完整配置、请求与工具结果。 |
| 等待用户回答、达到分段上限 | 允许回答、继续或停止。服务端先检查身份、授权、模型和工具调用序列。 |
| 待审核且状态一致 | 先重新检查并生成新预览。原批准请求只触发复核，新预览带有不同操作编号。再次确认新预览后才可写入。 |
| 有未确认的写入结果、保存失败、状态相互矛盾、残留已批准的提案、调用链不完整 | 显示只读原因，服务端拒绝重放。仍处于暂停状态的回合可显式结束并保留已有记录。 |
| 旧 MCP 票据、选用了旧外部连接，或无法核验原审批边界 | 仅保留记录。请核对实际执行情况，按需重新授权后再开新回合。 |
| 换号、共享撤销或模型变化 | 其他用户读取与执行均不可用。原用户仍可读取，原共享丢失或模型、协议、端点不一致时禁止继续。 |

可选字段 `resume_policy` 仅返回复核或只读原因，服务端从本地密文重建，任何客户端回传的同名字段都不会成为授权依据。只保留与 Gemini 函数名和调用编号同时匹配的必要签名，不导入任意服务商私有内容。真实服务商恢复、并发切换与实机验证仍需在受控发布演练中分别核验。

沿用上文独立数据库与本地浏览器环境，在 `server/crates/conversations` 复跑。

```bash
export CARGO_BUILD_JOBS=1
nice -n 15 python3 -B tests/legacy/oracle.py
export ASTERING_TEST_ORACLE="$PWD/../../target/conversations-oracle"
nice -n 15 cargo test --locked --all-features -p astering-conversations --lib -- --ignored --test-threads=1 resume_v81 private_profiles
export ASTERING_RECOVERY_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local
ENGINE=chromium nice -n 15 cargo test --locked --all-features -p astering-conversations --lib browser_journey -- --ignored --nocapture
```

本机证据位于 `server/target`。运行时 32 项、会话 24 项单测通过。首次扩展联测尝试读取当前授权目录外的旧工具回执，服务拒绝读取。加入获授权和无授权两组断言后，`conversations-recovery3.log` 记录 PostgreSQL 两项联测通过，含 .81 部分已执行、重复并发审批只写一次、重用原图、回执与权限匹配、异号及共享撤销。单测日志为 `conversations-recovery2.log`。Chromium 与 WebKit 分别在 1440 中文和 320 英文完成旧回合续作、旧预览重建、再次确认与不明结果禁用，见 `conversations-browser-{chromium-recover2,webkit-recover4}.log`。WebKit 全页跳转前需等最新详情复查完成，否则会取消进行中的请求。浏览器测试都使用模拟模型。

### 任务、项目和日程的模型可见信息

对照 .81 的 `pkg/modules/tcyai/prefix_cache.go`。列表只传概要和详情工具名，项目保留完成时间、收藏和色码，任务保留标签、负责人摘要与打卡状态。调用 `get_task` 可见当前账号有权读取的关联项、提醒、正文和任务附件资料，相关任务只返回定位和进度字段，禁止携带其他任务的正文、附件或网盘来源。日程补充所属项目名称、更新时间和色码。权限仍由项目及任务查询在事务中逐项约束。

`server/target/conversations-projection1.log` 记录 19 项通过。复用了同工作区的 `gate29-test.log` 测试二进制，使用隔离 conversations 库的独立合成 schema。新增 `real_read_visibility` 覆盖跨项目父子关系的未授权、授权与撤权，26 项过滤结果的两页无重复，上海时区跨零点日期及访客隔离。另三项在真实读写后检查附件、标签、负责人和打卡摘要。复跑前将 `ASTERING_TEST_PG` 指向隔离 conversations 库，再从 server 执行以下命令。

```bash
ASTERING_SUPERADMIN_IDS=72 CARGO_BUILD_JOBS=1 nice -n 15 cargo test --locked -p astering --lib -- assistant:: --skip lab_domain_actions --skip lab_snapshot_actions --include-ignored --test-threads=1
```

### 阿罗娜的相对日期与本轮权限

旧版 `pkg/modules/tcyai/prefix_cache.go` 固定用北京时间锚定每个用户请求。新版将服务端接收时刻转换为调用账户的时区，账户未设置时沿用服务端配置。只有服务器可以产生这两个字段，页面数据单独保留。本轮重试、自动压缩、委派都保留请求时刻。续作旧版回合会按原始开始时间和原有上海时区恢复。接收共享模型时使用调用者的时区，连接所有者保持独立。

动态 `execution_context` 放在历史末尾。模块等级按全局模式取交集，服务端照常独立校验每个动作。系统前缀不带时间、账号时区、连接标识或个人页面数据。模型参数不透传账户连接 ID，外部 MCP 按需发现。

`server/target/conversations-clock1.log` 中运行时 33 项通过，随后为让出浏览器锁取消了尚未拿到构建锁的下一步。续跑 `conversations-clock2.log` 中三项通过，涵盖纽约夏令时重复小时、尼泊尔 45 分钟时差及跨日，另以两名异时区用户共享同一连接，检查实际交给本机模拟模型的会话、子代理、自动压缩与旧回合续作上下文。复用同一测试程序，`conversations-clock3.log` 中普通测试 25 项通过，7 项需另设环境。使用上节的合成库、旧版夹具和 ASTERING_TEST_ORACLE 后可复跑。

```bash
nice -n 15 cargo test --locked -j1 -p astering-agent-runtime --lib
nice -n 15 cargo test --locked -j1 --all-features -p astering-conversations --lib
nice -n 15 cargo test --locked -j1 --all-features -p astering-conversations --lib -- --include-ignored --test-threads=1 resume_v81 private_profiles time_tests
```

### 看板变更在审核时显示实际落点

阿罗娜在人工审核中显示变更前后的栏目、真实任务名、手动排序前后位次、任务完成状态，以及周期任务推进后的实际归位栏目。保留原始参数和编辑入口，修改参数立即撤下旧预览及批准按钮。保存筛选视图单独显示筛选编号和来源项目。回执只刷新已落盘的相关项目、栏目和筛选缓存。

服务端用同一重复归位函数预测和执行移动。移动进已满的完成栏时，若重复任务实际回原栏目，使用实际落点检查容量。审批期间若任务、归位规则、栏目或排序版本变化，原提案失效。事务提交前检查保存的栏目和完成状态，发生差异时回滚。排序预览按旧位置列出所选任务，用只读投影计算每一项的新位次。

- 前端在 `web` 执行 `pnpm exec vitest run src/conversations` 和 `pnpm typecheck`。本机 `server/target/conversations-{board1,boardtype3}.log` 为 61 项通过和零错误零警告。
- 按本页浏览器夹具运行 `browser_journey`，额外设置 `ASTERING_BOARD_REVIEW_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local`。此组替换一条已鉴权的会话读取响应，以固定名次和归位规则。WebKit 的服务工作线程会绕过 Playwright 拦截，所以只在此组关闭它。Chromium 与 WebKit 均在 1440 中文和 320 英文通过，见 `server/target/conversations-browser-{chromium-board2,webkit-board3}.log`。数据库执行另测。
- 数据库联测使用与此提交相同的 `gate35-test` 测试产物及专属 `conversations` 测试库，执行 `assistant:: --include-ignored --skip lab_domain_actions --skip lab_snapshot_actions --test-threads=1`。共 19 项通过，覆盖满栏和重复任务归位、成员撤权、筛选看板、预览失效、写入回执。详见 `server/target/conversations-ledger-projection3.log`。

### 过往操作可见范围

新一轮提供压缩点以后的操作状态和经核验的索引，模型能知道已有执行记录，不能把这些记录解释为下一次操作的授权。每次最多取最近 12 个合规结果引用，候选参数和结果合计最多 512 KiB。权限查询超时两秒或失败时只给状态计数。自动和手动压缩都省去原工具参数与输出，仅保留必要的执行状态和引用。用户界面仍有完整回执，历史中已出现的用户文字和助手回复仍是本人的会话内容。

`read_tool_result` 只能取当前会话内唯一且已成功的操作引用。它会重新核对当前工具模块、项目白名单和读写许可。投影读取还需按当前身份重新读取并与原结果一致。项目成员变更、任务移动、笔记和星图权限变化、私有筛选无法确认来源时均不推测权限。外接服务器需与本次选择、连接修订、操作类别相符。阿罗娜只知道必要的执行状态，无法从已有回执绕开刚刚撤销的权限。

本机在 `server` 执行 `cargo test --locked --all-features -p astering-conversations --lib -- --include-ignored --test-threads=1 resume_v81 private_profiles http::runs::history::tests http::runs::compact::tests http::mcp::catalog::tests` 复查合成旧记录和权限交集，7 项通过。设置前文所述的 `ASTERING_TEST_ORACLE` 和 `ASTERING_TEST_PG`，不得指向服务数据。见 `server/target/conversations-ledger2.log` 和上述数据库联测。

### 对话开始前和执行中的授权

新编辑器通过三个可选请求头向 `POST /api/v2/ai/conversations/{id}/messages` 传递用户刚刚看到的配置版本。

| 请求头 | 校验内容 |
| --- | --- |
| `X-Astering-Settings-Version` | 私人设置返回的 64 位十六进制修订标识，包括连接变更时更新的不透明版本，不包含密钥。 |
| `X-Astering-Profile-Version` | 当前用户模板库的非负十进制修订号。 |
| `X-Astering-MCP-Revisions` | 本对话明确勾选的外接连接及各自的修订号，采用 JSON 二元组数组。新勾选一个服务不会自动更新先前选择。 |

校验失败返回 HTTP 409 和 `ai_selection_changed` 或 `mcp_selection_changed`。连接撤销时按原协议返回不可用错误。两类失败都不启动模型、不追加回合，输入保留在当前登录的编辑器中。刷新配置和重新勾选服务不改变同一条未确认消息的幂等键。客户端不能用这些修订标识取得新的权限，省略新头的旧版调用仍走实时鉴权。只有设置修订号可由已允许的跨域来源读取，新增的两个头只允许请求使用。

模型运行期间重新检查发起登录、共享授权、模型标识和所选 MCP 连接。模型不可用或 MCP 发生变化时，保留已完成的回执，显示对应原因并要求重新选择。不会改用另一连接重试。已被外部服务接收的请求无法撤回，已完成的操作也不会被自动回滚。切换账号后停止原标签页的麦克风和本地请求，服务端仅能在原发起登录仍有效时继续后台处理。

为避免跳转到意料之外的模型，明确选过的模板被删除时，编辑器保留文字并暂停发送，待用户重新选定。没有主动选择过模板的对话继续使用当前账户的默认项。迁移自 .81 接口的旧模板可能包含历史 MCP 列表，切换模板时提示忽略这项，只使用当前对话手动选择的连接。自动化使用自己的显式授权。

- 在已配置独立 `conversations` 数据库和 Go 互通夹具的本地测试环境运行 `cargo test --locked --all-features -p astering-conversations --lib -- --include-ignored --test-threads=1 resume_v81 private_profiles sharing_and_credential_boundaries http::runs::precondition::tests http::runs::history::tests http::runs::compact::tests http::mcp::catalog::tests`，9 项通过。含密钥重绑定、共享者更换同 ID 的上游、撤销、旧版核权和入站请求头歧义。另由 `cargo test --locked -p astering --lib composer_preconditions_do_not_grant_cors` 校验获准与未授权来源、预检和响应头可见范围。证据为 `server/target/conversations-isolation1.log` 及隔离环境 `gate37-test.log`。
- 按本页浏览器用例启用 `ASTERING_ACCOUNT_ONLY=1 ASTERING_ACCOUNT_WIDTH=320 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local`。通过临时 HTTPS、本地模拟模型和 WebAudio 合成音频，在多标签页同时发送、上传、录音和提交一次工具动作。切换账户后核对麦克风释放、先前响应隔离、上传归属、工具执行次数、跨账户读取拒绝。第二个独立浏览器上下文在推理期间撤销共享、改名并移除 MCP，核验无替代调用、重复工具或跨账号写入。WebKit 320px 通过，证据 `server/target/conversations-browser-webkit-switch9.log`。Playwright 重放 WebKit 文件请求会丢失 multipart 内容，测试现放行原始 XHR，只延后转交回执。Linux 无声设备测试需让浏览器进程能访问 GIO 的 TLS 模块以及 GStreamer 的 autodetect、interleave 和基础组件，使用临时插件目录和空音频输出。未使用真实录音、真实模型或生产数据。该测试不替代 Android 实机验收。

### 旧草稿的手动恢复

仅在同一浏览器标签页、同源 API 路径、本人普通用户 ID 和会话 UUID 完全匹配时，提示有一份旧文字草稿。只检查 .81 的两个确切键（相对路径和同源绝对地址），两份不一致时不提供恢复。原格式没有用户额外的身份提供商信息，因此不做跨站、跨服务地址、分享链接或无会话 ID 的猜测恢复。未向服务端上传本地草稿。

用户点击后，前端重新读取会话确认访问权限和空闲状态，复核草稿没有变化且当前输入和附件均为空，再填入编辑器。不会恢复旧模板、模型、审批或 MCP 权限，也不会自动发送或删除原文字。换号、并发编辑、撤权和仍在执行时中止填入。没有可核验归属的旧起始页空白会话不做自动迁移。

`pnpm exec vitest run --maxWorkers=1 src/conversations` 71 项通过，`pnpm typecheck` 0 错误 0 警告。开启 `ASTERING_LEGACY_DRAFT_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local` 的 Chromium 浏览器测试在 1440px 中文和 320px 英文下验证同源和异源键、旧权限诱饵、空输入条件、主动取回后的权限读取、不自动发送、模板删除后禁止发送及主动重选保留输入。证据位于 `server/target/conversations-{legacy-draft2-ui,legacy-draft2-type,browser-chromium-legacy1}.log`。

### 阿罗娜运行中的补充指令

运行中的输入框现在可连续发送，当前登录的每个会话可暂存 16 条未确认补充。每条绑定原对话、原回合和独立 `request_id`。按顺序发送，后发内容不能在前一条结果不确定时越过它。HTTP 与 SSE 谁先显示正确回执都算送达，不会以较早的响应覆盖后来的工具状态和答复。会话上区分“已送达，待纳入”和“已纳入上下文”，均不承诺已完成指令。

上传至服务器后如果回复丢失，先从已接收记录及一次仅限原账号的重新读取核实。仍不确定时可手动重试，沿用原请求编号和原文字。停止原任务或撤销访问不会把失败内容变成新对话的命令。原任务结束后可在空输入框主动取回，取回前再次核对当前会话的送达记录。无需切回原会话等待发送完成，可通过会话列表取回尚未确认的状态。

仅保存在当前登录的内存，离开页面前若有待确认项则向浏览器请求离开提醒，浏览器可能忽略提醒。退出账户、删除会话、关闭标签或整页重载后不会恢复或重发未确认内容。已送达的补充仍随原会话保留。验证使用合成会话和本地模型模拟器。

- `pnpm exec vitest run --maxWorkers=1 src/conversations` 82 项通过，含 11 个针对超时、丢回执、权限撤销、停用与换号的测试。`pnpm typecheck` 0 错误 0 警告。日志位于 `server/target/conversations-steer4-{ui,type}.log`。
- `ASTERING_STEERING_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local` 的 Chromium 浏览器联测，1440px 中文与 320px 英文均通过。模拟断开一次尚未抵达服务器的请求，切换会话并主动重试同一编号，再断开一次服务器已收录的回执。验证两条指令的服务器记录顺序、原回合、无重复，以及停止、取回和重载后没有发出新请求或写入浏览器存储。证据为 `server/target/conversations-browser-chromium-steer3.log`。

### 同一份操作清单验证两个执行器

`server/crates/conversations/tests/legacy/tool-cases.json` 给出合成用户、任务和授权操作。旧版在临时 SQLite 上运行 .81 的真实执行器。Rust 在隔离的 PostgreSQL 测试 schema 上通过应用的 `Tools::prepare` 与 `Tools::execute` 调用相同工具。两边独立解析项目、任务、附件、用户、顺序版本与恢复摘要，不复制生产数据。比对可见内容、错误分支及下一步使用结果所需的字段。生成时间、自动 ID、完整回执文本与模型看到的精简投影允许不同，不能仅凭字段数量判定一致。

先进入 `server/crates/conversations` 运行 `python3 -Bu tests/legacy/archived.py --runtime`。此脚本从 `v2.7.1-aster.81` 对应的固定提交只解出旧源码和构建清单，只在临时解出的源码中放入测试文件，运行原版 `mage -v test:filter`。测试夹具注册 .81 原有评论校验器，创建真实测试会话，并像旧执行器一样给审批写操作分配独立请求编号。只允许本机缓存的 Go 依赖，禁止并行运行另一个 Mage。可省略 `--runtime` 只运行操作清单。测试启动器检查用例实际执行数，不会把“没有匹配测试”当作成功。

按本文件上文设置隔离的 `ASTERING_TEST_PG` 后进入 `server`，执行 `cargo test --locked --offline -p astering -j1 --lib assistant:: -- --skip lab_ --skip assistant_board_journey --include-ignored --nocapture --test-threads=1`。这个选择明确跳过需要独立环境的 lab 测试和单独运行的浏览器看板旅程，不接触线上模型、凭据或用户数据。只查看操作名、阶段、返回键名以及合成断言结果。

### 跨看板完成与重复任务

移动到完成列时，预览以任务实际所在项目为界，使用正式写入路径的目标计算。它只统计会发生另一列移动的手工看板，排除来源、无目标和已经就位的看板。重复任务按每个视图自己的回列策略判断。界面只公开数量，审批版本同时绑定这些改变的视图、原列和目标列。目标列改动后即使数量相同，旧审批也不能提交。复核权限、容量和配置后才写入，提交前逐项核实落点。任务编辑器直接完成与重新打开的操作仍按各自语义执行。

读取任务和项目时附上当前访问权限与精简作者信息，不含邮箱与个人设置。任务详情复用同一授权快照。日历保留精确的本地日期起止时刻，包括跨夏令时的 23 小时日期。看板变更回执保留 .81 的先前列、实际目标、受影响动作、重复规则、删除后任务去向和列序号。

保存两边完整的标准输出和标准错误。两次进程都正常退出后，从 `server/crates/conversations` 运行 `python3 -B tests/legacy/compare_actions.py 旧版日志路径 Rust日志路径 --fields`。工具按步骤编号核对工具名、预期拒绝、通过数和回执，只有加上 `--fields` 才列出顶层键名差异。不会输出回执正文。业务字段的值由两个执行器各自按同一组断言核对。批量修改在 .81 返回数组，测试先按实际条数归一化，再逐个回读。项目版本保存使用 .81 实际的操作验证状态。评论写入返回的 `id` 对应评论本身，`task_id` 单列所属任务。运行 `python3 -B tests/legacy/tools.py` 可更新 `tools.csv` 中每个工具对应的步骤索引，从 000 开始。工具被单个用例覆盖并不代表全部参数组合已通过。

SQLite 不支持项目视图与任务行锁竞争。该项单独运行 `python3 -Bu tests/legacy/archived.py --pg-lock`，复用隔离实验网络和本机已有的 PostgreSQL 18.7 镜像，临时容器不发布端口，密码每次随机生成。测试只给 .81 路由包提供测试配置，其他包没有数据库配置。命令结束后销毁容器和文件。Rust 的 `real_image_actions` 对同一顺序做真实竞争测试，持有视图行，确认图片编辑事务已在等待，再检查任务行仍能立即加锁并释放。随后校验图片修改、会话删除、附件、项目背景和私有网盘的可见范围。

订阅信息仅由提问者自己的直接或继承记录决定。继承自其他项目时隐藏来源项目及订阅编号，直接静音优先于继承。任务详情和评论列表保留表情总数，用户只含公开编号和名称。单个任务最多列出 64 人次，单条评论最多 16 人次。超过时回执会标记已省略部分详情，列表不展开此类数据。

- 看板审批回执单测与会话组件合计 83 项通过，类型检查零错误、零警告。按前文浏览器步骤设置 `ASTERING_BOARD_REVIEW_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local`，Chromium 与 WebKit 各完成 1440px 中文和 320px 英文的排序预览、编辑后隐藏旧批准按钮与个人筛选重复回列预览。证据为 `server/target/conversations-moreboards1-{ui,type}.log` 和 `server/target/conversations-browser-{chromium,webkit}-boards5.log`。
- 换号流程另用 Chromium 1440px 中文与 WebKit 320px 英文通过，分别见 `server/target/conversations-browser-chromium-switch11.log`、`server/target/conversations-browser-webkit-switch9.log`。此前浏览器重登期间的一次身份恢复失败仍单独追踪。
- 旧执行器在内存 SQLite 通过 118 步和额外 27 项原有回归。最初合并运行的第 28 项因要求 PostgreSQL 被旧版跳过，启动器将该批标为不完整。把行锁测试拆到独立的 PostgreSQL 18.7 后，第一次因测试配置缺少公共地址被拒绝，补上回环地址后原用例通过。日志分别为 `server/target/conversations-go-actions5.log` 和 `server/target/conversations-go-lock2.log`。全部临时归档、测试数据库、密钥文件与该次 PostgreSQL 容器已清除。
- Rust 复用本机构建的 gate44 应用测试二进制，参数为 `assistant:: live::tests:: --skip lab_ --include-ignored --nocapture --test-threads=1`，26 项通过。含实际权限变更、同数量换回列位置后旧审批失效、已插入图片在原会话删除后仍可下载、网盘不可越权、订阅和评论表情隔离、行锁顺序以及音频转写与导航的本地协议测试。日志为 `server/target/conversations-rust-actions5.log`。两个执行器均通过 74 种工具的 118 步清单，含 101 个正向步骤与 17 个预期拒绝。差异记录在 `server/target/conversations-action-diff5.log`。本清单不含 7 种图片写入或资源选择工具及 10 种运行时内部工具，它们通过独立测试验证，不计入双端逐步骤差分。没有向真实模型发出请求。

### SDK-035、039、042、043、056 普通二进制断网演练

`tools/rewrite/agent_lifecycle.py` 在一次性 PostgreSQL 副本和空文件目录中按 .81 → Rust → Rust 重启 → .81 回读运行。四个合成用户分别通过正常登录建立会话。启动前绑定一个不监听的回环端口，按普通用户操作从设置写入指向该端口的虚构 HTTPS 连接，保留两端的默认网络准入规则。没有提供商、模拟传输、代签身份或手改的会话。脚本比对任务、评论和项目计数，逐份检查合成密钥没有明文出现在 HTTP 响应与私有归档。

- 未配置默认助手且未明确选连接时，单次命令按 .81 返回 HTTP 200 的设置提示和空操作列表。Rust 另有 `CONNECTION_UNAVAILABLE` 和 `configuration` 两个字段，便于客户端显示失败。按账户保存回执，改请求内容会冲突。旧端添加连接后重放仍返回旧提示，新端在十分钟回执期内拒绝复用旧编号。两种情况下都没有自动发起模型调用。指定不存在的连接始终由新端拒绝，避免静默使用其他账户或其他模型。
- 空会话和没有新回合的会话请求压缩返回 400。正在压缩的请求仍按并发冲突处理。已有失败回合可以提交压缩，等待结果后核实错误标志、没有新增检查点、原文仍在。
- 审批校验覆盖决策枚举、修改参数和答复长度。无待办的批准、驳回和继续要求冲突，重试只作用于原回合。四档单次权限策略都验证了连接失败时没有工具操作、没有待审批操作。有效写入的批准与撤权另由隔离模型和实际数据库用例覆盖。
- 交叉账户读取、发送、审核、插话、压缩、停止均应为 404。取消与连接失败存在正常时序竞争，分别核实停止或失败的终态。若插话先被收下，检查同请求重试只保留一条、改文冲突、重启与回滚可读。若连接先失败，核实插话返回冲突且未修改记录。

从仓库根执行，沿用隔离实验的环境变量和只含合成数据的 `reference` 库。

```sh
(cd server && nice -n15 cargo build --locked --offline -p astering -j1)
nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/agent_lifecycle.py
```

`server/target/conversations-ordinary{1,2}.log` 两轮通过。通过临时注册 `observe.child` 另跑一轮，证据为 `server/target/conversations-wit1.{log,json}`。SDK-035 两端实测 201、400、404，SDK-039 为 201、400、404、409、422，SDK-042 为 201、404、409、422，SDK-043 为 201、404、409，SDK-056 为 200、409、422，新端多测了未知连接的 400。042 的 201 是失败后的主动重试。043 的旧端 201 是回滚后重放相同补充指令，首次创建由 Rust 收下，实测该回合仍只有一条指令。隔离 Rust 的账户绑定、共享模型、跨版本恢复、请求头、压缩和防重六项均通过，见 `server/target/conversations-lifecycle1-test.log`。

### 停止与提交结果未知的竞态

`stop_during_unconfirmed_write` 在隔离库中让模拟工具抵达写入边界，再尝试其他账户停止、本人停止、提交结果未知、重试、原请求重放。最终只记录一个执行编号，状态为 `unknown`，主错误为 `WRITE_UNCERTAIN`，重试返回 409，重放只取回同一回执。归档中的 `SAVE_FAILED` 和 `WRITE_UNCERTAIN` 也不会获得可重试标识。

在上述隔离测试环境进入 `server`，运行 `cargo test --locked --offline -p astering-conversations --all-features -j1 --lib -- --include-ignored --test-threads=1 stop_during_unconfirmed_write private_profiles resume_v81 sharing_and_credential_boundaries http::runs::standalone::tests http::runs::precondition::tests http::runs::compact::tests`，7 项通过。进入 `web`，运行 `pnpm exec vitest run src/conversations/recovery.test.ts` 和 `pnpm run typecheck`，15 项通过，类型检查零错误和警告。证据为 `server/target/conversations-fence1-{test,ui,check}.log`。

### 聊天图片与背景工具对照

清单把已有的 118 步扩展至 140 步，覆盖 81 个应用工具。新增合成会话直接上传一张小图，先查找和附加到网盘，再审批设为项目背景、核对实体编号、清除，最后把同一张图插入任务描述的两段文字中间，移到首段之前、改替代文本、从正文移除。校验移除后的正文版本回到原值，任务附件仍在，网盘再次保存仍返回原编号。未授权账户读取任务布局和背景、使用过期布局再次插图和使用过期图片指纹移除均应拒绝。

- 旧执行器在无外部模型的合成回合中发现和调用图片工具，设背景触发原版审批。首次测试夹具漏设执行器策略，收到审核请求后未按测试预期继续。现将执行器和输入置于相同策略下并显式批准。Rust 首次测试因重复绑定笔记和图片的修订编号失败。已分开命名，并在旧版启动前检查所有步骤中未定义和重复的绑定。
- `server/target/conversations-go-img2.log` 记录 140 步和额外 27 项原有回归通过。测试只在临时目录内加入测试文件，避免每次不同的覆盖路径进入依赖编译参数。未改动原 Go 源码。
- Gate47 首次把需要浏览器目录的 `assistant_board_journey` 一并选中，因缺少独立启动环境未通过，其余 26 项通过。单独筛选 `domain::legacy::v81_tool_journey --include-ignored --nocapture --test-threads=1` 复跑通过。按上文命令对比 `conversations-go-img2.log` 和 `conversations-rust-img3.log`，输出 `conversations-action-diff6.log`，确认 140 步的工具标识和成功或拒绝均符合预期，其中 21 步为预期拒绝。
- 结果只表示上述动作与逐步断言通过。对比报告列出 62 个工具的顶层返回键差异。旧版写任务图片时附回完整任务对象，Rust 只给出摘要、附件和正文修订等回执，另有工具可读完整详情。这套清单不涵盖模型选工具准确率、其他参数组合、MCP 服务真实外连或整套网页流程。

### 流式回复的阅读稳定性

`web/src/conversations/tape.ts` 仅重新分析未定稿的尾段，长度不超过 8,192 个 UTF-16 单位。正在增长的常规表格按完整行追加，代码块追加文本节点。其余未闭合段落超过上限时暂作纯文本显示，不截断输出。回复结束后仍对全文执行一次 Markdown 解析和清洗，纠正跨段引用、嵌套和临时格式。已提交的节点按需更新，尽量保留阅读选区和横向滚动位置。清空、回复改写及 CRLF 跨帧均有处理。外部媒体和原始 HTML 仍被禁用，外链另开标签页，站内链接使用应用导航。

在同机隔离 Rust 模型和真实 SSE 会话上传递 184 个片段，包含 28 段文字、60 行宽表、64 行代码、后置链接定义和被禁用的外部图片。Chromium 两个尺寸各观察到约 50 次显示更新。两版最终正文均有 1,077 个元素。下表的元素总数只统计监听开始后插入的元素及其子元素。活跃采样为 Chromium 主线程 CPU 采样中去掉 idle 和 program 后的次数，测量期间包括整个页面的其他工作。

| 环境 | 累计插入元素，修改前 → 后 | 活跃采样 / 总采样，修改前 → 后 | 帧间隔 P95，修改前 → 后 |
| --- | --- | --- | --- |
| 1440px 中文 | 35,562 → 1,075 | 1,651 / 5,509 → 1,034 / 5,768 | 50 → 17 ms |
| 320px 英文 | 34,864 → 1,075 | 1,380 / 5,381 → 755 / 5,400 | 33 → 17 ms |

- 两个尺寸的 Chromium 基线均丢失已选择的标题、原表格行、代码节点和横滚位置。修改后 Chromium 与 WebKit 四组均保留。WebKit 最后一轮 P95 分别为 40 和 29 ms，繁忙同机环境仍有大于 50 ms 的间隔。该项为本机单轮浏览器结果，不能据此认定真机稳定达到 60 FPS 或全部瓶颈消失。
- 按本文件的浏览器准备步骤使用 `ASTERING_TAPE_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1 ASTERING_TEST_MODEL=local`，分别运行 Chromium 和 WebKit。旧代码仅测量时加 `ASTERING_TAPE_BASELINE=1`，此开关只关闭新增的保留状态断言。对照日志位于 `server/target/conversations-tape-chromium-old.log` 和 `conversations-tape-{chromium,webkit}-new2.log`。不保存模型请求或凭据。
- 在 `web` 运行 `pnpm exec vitest run src/conversations --maxWorkers=1` 和 `pnpm run typecheck`，当次的会话测试 93 项通过，类型检查零错误和警告。另可运行 `ENGINE=chromium node src/conversations/tape-check.mjs`，只对本地构建的渲染器比较增量与一次性绘制，覆盖 44 份分块、多语言、Unicode、超长段落、改写、不可执行内容与外部请求。

### 应用工具的字段核验

[逐工具差异表](../../server/crates/conversations/tests/legacy/projections.csv) 追踪最初发现的 62 种差异。每一行列出同一工具在各个成功步骤中单侧出现过的顶层键、处理理由和后续测试入口。不在某一条合成任务中出现的日期、表情或颜色，不能直接判定为协议遗漏。需要同时看非空数据和权限变化的独立用例。

| 本轮状态 | 工具数 | 核验重点 |
| --- | ---: | --- |
| 两端观察到的顶层键相同 | 2 | 恢复视图和栏目提示，动态筛选栏在说明与实际写入两侧均限制手工修改 |
| 只多出 Rust 字段 | 27 | 重点核对变更目标、操作编号、原件保留、完成与核验状态。复核通过后才允许使用本地成功标记 |
| 旧版独有键只有 HTTP 的 `$schema` | 11 | 去掉响应结构地址，保留分页和详情入口，独立 HTTP API 的契约另行验证 |
| 还有其他旧版独有键 | 22 | 逐项核验空值、精简回执、权限与查询路径。包括 12 种任务和协作工具以及 10 种项目、版本和星图工具 |

- 新建项目从同一事务读回已生成的视图编号。项目详情有排序位置和背景类型。不把其他账户的网盘号、背景指纹和外部资源详情带给模型。公开作者不含邮箱、令牌、个人设置。
- 任务详情只有一个可见手工栏目时可直接使用 `bucket_id`。涉及多个视图时按 `buckets[].project_view_id` 区分，顺序仍通过 `list_view_tasks` 获取。原来未指定视图时的零位置没有明确排序含义。单条任务写入确认提供真实项目内编号和创建时间。标签确认也提供实际创建和关联时间。
- `restore_project_version` 的完整 ID 映射保留在具有恢复权限的 HTTP 接口。阿罗娜在执行记录里保留界面刷新所需的任务编号，在模型结果中只保留变动数量与版本信息。写入后仅通过操作凭据复核过的内置工具可产生已核验成功的标记。历史读取的当前授权结果若有变化，即使仅因版本更替导致投影差异，也要求重新查询。不能为读出旧数据而放宽授权。
- 原执行器和新执行器的工具原始返回值与发送给模型的文本有不同用途。参考 .81 的 `pkg/modules/tcyai/prefix_cache.go` 与 `result_projection.go`。本地写入已核验成功时，超过 512 字符的正文、评论或公告用实际存储文本的字符数和 SHA-256 确认。模型提供的原参数、外部 MCP 回执和未确认的写入都不能触发该确认。不会将仅用于审核的长描述预览当成全文。对话中的长结果超过 16,000 字符后保留首段，以及允许的编号、分页、错误和不可信标记。工具发现、明确翻读回执、独立调用的读取结果维持各自原有边界。原始操作回执按其保留规则保存，受限的项目正文仍需重新授权读取。

进入 `server/crates/conversations`，用上文的两份日志运行以下检查。额外字段、已登记差异消失和漏掉步骤均需复核，不自动覆盖差异表。

```sh
python3 -B tests/legacy/test_projection_guards.py
python3 -B tests/legacy/compare_actions.py ../../target/conversations-go-img2.log ../../target/conversations-rust-img5.log --check-projections --fields
```

- Gate50 在隔离 PostgreSQL 通过助手和语音 26 项。包含 `real_project_actions` 的创建后视图确认、`real_image_actions` 的背景所有者隔离、`real_read_visibility` 的单列、非空日期色码与过滤栏拒写，以及 `real_secondary_board_impact` 的多视图和撤权。合成跨版本 140 步覆盖 81 个工具，21 个预期拒绝。差异表覆盖 62 个工具，其中仍有 60 个工具存在不同的键。对账脚本的四项拒绝与一致性测试通过。
- 独立运行时用 `cargo test --locked --offline -p astering-agent-runtime -j1 --lib` 通过 39 项，Clippy 全目标零警告。增加的测试核对了可信本地结果与外部同名回执、Unicode 字符边界、分批结果、只读长文本的分页以及发现接口不被裁剪。日志为 `server/target/conversations-projection1-{runtime,clippy}.log`。
- Gate51 在隔离 PostgreSQL 复跑以上 26 项全数通过。新增的 `real_batch_actions` 对非 ASCII 长正文实际更新后再次读取，核对已存入正文的摘要和字符数。以此轮产物执行 `--check-projections`，140 个步骤、81 种应用工具、21 个预期拒绝均符合，62 种核验对象中两种已对齐，60 种保留登记差异。另有 4 个 Python 检查器反例通过。

### 运行时的逐步核验

[23 个检查点](../../server/crates/conversations/tests/legacy/agent-cases.json) 覆盖其余九个工具与调用包装器 `invoke_tool`，索引见 [工具清单](../../server/crates/conversations/tests/legacy/tools.csv)。每份日志只增加检查点编号和一个计数值或布尔值。原版由固定提交的临时归档运行，直接进入 Go 的暂停、复核、发现、搜索、证据与子代理路径。新版走隔离 PostgreSQL、独立账号、加密会话和 Axum 路由。仅连接测试程序内部的合成服务。要求同一批检查点各出现一次，并与预期值同时吻合。

| 比较对象 | 检查方法 |
| --- | --- |
| 补充信息 | 返回两个选项，拒绝误点批准、空白与重复回答。Go 将状态序列化后恢复。Rust 通过鉴权接口提交，另测跨账号、旧检查点迁移 |
| 查找与执行 | 读写模式都不能跳过发现，审核前零次写入，批准后只执行一次。旧端的 `update_task` 和新端注入的 `move_task` 充当需要审核的本地写操作。真实任务落盘另由 140 步核验 |
| 聊天图片与结果 | 隐藏草稿，发送后列出和重新查看，结果引用不能跨会话。两边分别使用合成 PNG 和本地回执 |
| MCP | 已选连接能返回契约，审核前没有外部调用，批准后只执行一次。Go 在批准后停用，Rust 在批准前停用并另改一次远端契约，均未发出写请求 |
| 子代理 | 关闭时不运行，开启时两个调查均完成，关闭的项目模块不因派发被恢复，父级取消时子级一起停止 |
| 搜索 | 本轮关闭时不访问搜索服务，开启并取得有效来源时标为已核实。Go 用本地 HTTP，Rust 用模拟网关，单项提供商协议另测 |

进入 `server`，使用上文的临时数据库与 Go 夹具环境。单独运行 Mage，不与其他 Go 验证并行。

```sh
set -eo pipefail
probe=crates/conversations/tests/legacy
nice -n15 python3 -Bu "$probe/archived.py" --agent 2>&1 | tee target/conversations-go-imgagent1.log
ASTERING_AGENT_WITNESS=1 nice -n15 cargo test --offline --locked -j1 -p astering-conversations --all-features --lib -- private_profiles resume_v81 --ignored --nocapture --test-threads=1 2>&1 | tee target/conversations-contract2.log
python3 -B "$probe/compare_agent.py" target/conversations-go-imgagent1.log target/conversations-contract2.log
python3 -B "$probe/test_agent_guards.py"
```

实测两端 23 项匹配，Rust 两组集成测试全过，检查器 4 例覆盖漏项、失败、重复、混杂、非预期成功。默认子代理授权范围的差异见下节。上述工具调用的效力边界是已测的权限、状态和副作用，未覆盖全部真实模型、外部服务和 Android 宿主。

### 子代理如何取得本轮所需的资料

旧版 `pkg/modules/tcyai/subagent.go` 从主对话复制已选 MCP 的 ID 和已知附件。3.0 保留并行调查，改为单轮额外授权。已有场景仍可启用子代理，未另选时仅可调查主对话允许读取的本地模块，以及按本轮搜索参数发起检索。旧记录缺少独立授权范围时，执行记录会说明这一点。恢复历史任务不会自动开放 MCP 或历史图片。

在消息的场景面板打开并行调查，可以从本轮已选的连接中勾选只读 MCP，从草稿和本会话历次发出的图片中按名称选图。选择历史图片会把同一个附件引用加到本轮，最多合计 16 个文件。已移除、缺失、非图片文件均不供选择。全部子代理共用此范围和主模型。主模型仍能传递必要文字，外部工具的调用参数会发给该工具所在服务。发送前可清空选择，发送后会重置，历史回合按当时的服务端名称和 ID 显示授权回执。

- 仅持久会话发消息接口接受 `subagent_access` 扩展，包含 `mcp_server_ids` 和 `image_ids` 两个数组。两者分别取自主会话明确选择的连接和本轮附件。若有任一选择，必须提供设置版本，涉及 MCP 还须提供匹配的连接修订。独立运行和自动化不能设置这份授权，模型发出的 `delegate_tasks` 参数也不能授予额外访问。
- 新增范围参与请求指纹，同一请求号更改授权会冲突。检查点加密保存范围，回执只保留授权列表和服务名，不包含接口地址、密钥或图片字节。子代理从当前账户、本会话、本轮的附件关系重新读取指定图片，不继承父级的工具票据或完整消息。
- 写操作、继续委派、访问未选连接、列出其他历史附件均受执行器限制。MCP 的只读资格取自用户配置或预设策略。远端的 `readOnlyHint` 不能把写工具变成可读。子代理单独发现契约，调用前重查用户、共享连接与 MCP 修订。远端服务实际行为取决于运营者，仍须只把可信接口标为只读。

进入 `server`，沿用上文隔离 PostgreSQL、合成 Go 夹具和浏览器环境。所有 MCP 和模型均由测试进程模拟，禁止向真实服务发送测试数据。

```sh
set -eo pipefail
ASTERING_AGENT_WITNESS=1 nice -n15 cargo test --offline --locked -j1 -p astering-conversations --all-features --lib -- private_profiles resume_v81 child_grants --ignored --nocapture --test-threads=1 2>&1 | tee target/conversations-contract3.log
python3 -B crates/conversations/tests/legacy/compare_agent.py target/conversations-go-imgagent1.log target/conversations-contract3.log
nice -n15 cargo test --offline --locked -j1 -p astering-agent-runtime --lib
export ASTERING_TEST_MODEL=local ASTERING_DELEGATE_ONLY=1
ENGINE=chromium nice -n15 cargo test --offline --locked -j1 -p astering-conversations --all-features --lib -- browser_journey --ignored --nocapture --test-threads=1
```

- 三组 Rust 集成用例通过。与固定旧版的 23 个运行时检查点继续匹配。新用例验证换号、未确认修订、无效范围、两图仅共享一图、父级无人值守写权限不传递、伪称只读的写工具、重发和工具发现后撤销。只有获准的模拟读取到达调用端一次，业务写入为零。
- `pnpm exec vitest run --maxWorkers=1 src/conversations` 通过 97 项，`pnpm typecheck` 零错误零警告。新浏览器步骤按 POST 响应中的最新回合检查回执，不使用旧回合结果充当本轮成功。
- Chromium 实测 1440 和 390 像素中文、320 和 430 像素英文，WebKit 实测 1440 像素中文和 320 像素英文。六组均通过多选、清空、历史图引用、发送后重置、连接撤选、回执检查和无横向溢出检查。详见隔离目录下的 `target/conversations-grant-chromium-3.log` 与 `target/conversations-grant-webkit-1.log`。

### 压缩后的执行结果核对

手动压缩会把历史操作和本轮错误分类为权限不足、配置变更、连接中断、超时、写入结果不明等固定类别。.81 可能把任意外部错误的前缀保存在 `error_code`。未识别的错误统一归入 `other`，不给模型传输原始报错。明确写入结果不明的操作按未决记录，不会依据一次外层调用失败就认定可以安全重做。模型仍可产生不准确的摘要。

后续请求在摘要旁附上原始记录中的成功、失败、拒绝及未决计数，另列未完成回合、补充指令、工具调用及调查情况。程序只遍历已经解密的前缀，不再打开历史文件。最多附六个异常回合的序号和固定分类，不附项目、任务、工具名称、参数、结果引用或图片。原记录没有操作或异常时不增加消息。同一段历史产生完全相同的前缀，保持缓存复用。

点击会话标题即可展开最近生成的摘要。模型文本和本地核对结果分区显示，用户能直接跳回需要核对的原回合。仅在展开时统计所选区间，历史范围缺失时不给出虚构的零值。

```sh
# server 下继续用隔离夹具。
set -eo pipefail
ASTERING_AGENT_WITNESS=1 nice -n15 cargo test --offline --locked -j1 -p astering-conversations --all-features --lib -- private_profiles resume_v81 child_grants runs::history runs::compact --include-ignored --nocapture --test-threads=1 2>&1 | tee target/conversations-cmp1.log
python3 -B crates/conversations/tests/legacy/compare_agent.py target/conversations-go-imgagent1.log target/conversations-cmp1.log
unset ASTERING_DELEGATE_ONLY
export ASTERING_TEST_MODEL=local ASTERING_COMPACT_ONLY=1 ASTERING_CONVERSATIONS_SMOKE=1
ENGINE=chromium nice -n15 cargo test --offline --locked -j1 -p astering-conversations --all-features --lib -- browser_journey --ignored --nocapture --test-threads=1
```

- Rust 通过 7 项，原版 23 项运行时检查点全部匹配。测试包含跨账号、已完成操作不重做、旧附件未经选择不重发、错误分类和 200 回合稳定性。合成混合回执的额外状态消息小于 1,024 字节。
- 前端会话用例 100 项通过，类型检查零错误零警告。浏览器测试先输入插话，再停止另一回合，接着完成问题补充、编辑审批、搜索和并行调查。压缩六回合后，检查真实操作成功一次、仍有一回合未完成，并从摘要返回第二回合。
- Chromium 与 WebKit 各在 1440 中文和 320 英文通过，分别见 `target/conversations-cmp-chromium-4.log` 和 `target/conversations-cmp-webkit-1.log`。首次发现中间回复导致浏览器脚本匹配两段文字，现精确检查当前回合最终正文。另有一次 Chromium 在首屏出现 `ERR_NETWORK_CHANGED`，当时有手动恢复入口，完整测试重新运行后通过。

## 2026-12-28 · 栏目排序与工具实际执行

旧构建 gate123 在数据库实测中有一项失败。合法的 `reorder_view_tasks` 同时携带项目、视图及排序参数，原实现把完整参数传给仅接收排序内容的解析器，在展示确认单前即返回参数无效。gate126 保留完整的审批依据，从已校验范围中取得项目与视图，对余下字段使用与 HTTP 接口相同的严格解析和数量、版本、锚点检查。未知字段仍会失败。执行时再次核对当前权限、版本和原审批结果。

在独立 PostgreSQL 18 实例导入 .81 空站结构后运行 `tools/rewrite/lab run python3 -B tools/rewrite/provider_http.py --domains` 可复测 12 组助手工具。对照使用各构建已封存的测试二进制，domain123a 有 11 组通过，domain126a 全部通过。另行运行 fixtures126a 核对 16 项依赖模拟服务的调用。上述为测试二进制数据，普通服务的同源浏览器验证另见 [阿罗娜操作实测](ARONA-LIVE.md)。

## 2026-12-28 · 已受理的后台任务与前台短时并发

新旧配置相同时，新建回合前需重复验证身份及模型授权。gate126 的 `Directory::job` 以非阻塞方式争用三个文件读取许可。浏览器按下“立即运行”后，若计划目录、详情、执行历史和新回执重叠读取，已受理的后台计划仍可能得到 Busy。上层会将它报告成模型连接不可用，或只留下已创建的会话和中断的执行记录。纯 API 顺序调用和等页面读完后再操作均未复现。独立复现 burst-red126 在占满读许可时立即收到 Busy。

gate127 的[准入逻辑](../../server/crates/conversations/src/admission.rs)在阻塞线程外排队。每条读写通道各保持三个实际执行名额，前台突发各最多等待十二个，最长两秒，超出返回繁忙。大文件仍只有两个名额且不排队。已取得后台执行资格的内部身份在同一队列等待，重新检查模型、MCP、会话和写权限。等待阶段不持有数据库事务、账户文件锁或阻塞线程。不对已开始的命令进行重试。

- burst-green127 对 astering-conversations 运行 52 项普通测试，包括取消排队、执行次序、关闭、媒体背压与读写各只派发一次。chata127 再跑 12 项隔离测试，包括共享模型、恢复、千轮对话和中止。独立浏览器测试另列。
- [自动化实测](ARONA-LIVE.md) 对照使用同一 pw126-web。修复后立即点击，连续三轮共六次操作，两个计划均有四个重叠读取，许可范围内只创建一项，范围外未写入。去掉用于对照的等待分支后再跑一轮通过。测试不使用真实账户或外部模型。
