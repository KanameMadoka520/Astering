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

详情只输出基线公开字段，保留可见的模型执行步骤和应用配置。输入、检查点、隐藏消息、服务商原生数据及新增未审核字段不公开。公开投影由 [project.py](../../server/crates/conversations/tests/legacy/project.py) 提取旧源码并与 OpenAPI 核对，Rust 编译和服务运行均不需要 Go。管理操作保留未识别的私有上下文与精确数值。读取不隐式标记已读。

## 目录和搜索

每个账户按置顶、更新时间及 UUID 排序。热目录读取不打开会话文件。每个账户第一次载入可由迁移脚本预先调用 `Directory::reconcile(owner)`，重启时逐项核对文件标识和时间戳。只有新增或变化项需要重新解密。派生文件 `.directory-v1` 采用独立用途和用户绑定的认证加密。删除会话时先丢弃磁盘快照。派生文件损坏则从源重建，源损坏则停止返回该账户的旧目录并保留原件。磁盘快照无法写入时源仍可读取，重建指标标记 `cache_write_failed`。

按账户保存小型三字节片段过滤器，仅用于排除不可能匹配的记录。正候选必须读取并核对正文。只匹配标题、用户输入、追加指令和最终回复，不匹配私有上下文或错误诊断。短词和常见词可能仍需遍历全量候选。搜索快照不锁住其他会话的写操作，发生并发变化时返回 409 让调用方重新读取。冷载入合并同账户的并发请求。索引、磁盘作业和写作业都限制并发，过载可返回 429。按会话加写锁，创建、分支及移除引用另有账户级保护。

**运行约束** 当前同一文件根目录只能由单个 Rust 进程的共享实例写入。离线导入或恢复后必须重新核对，不能让 Go 和 Rust 同时写同一目录。尚未接入运行中 Agent 的覆盖状态、自动化、流式事件及账户删除协调。运行中的实际写入必须复用同一锁与索引，并接入禁止删除或分支活动会话的保护。当前只验证 Linux 本地文件和 PostgreSQL。尚未完成真实迁移、客户端、远端对象存储及全量兼容验收。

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

在本机隔离开发环境执行。测试预言机仅用于对照旧版本，与生产二进制和发布包分离。PostgreSQL 测试要求测试库名为 conversations，主机必须匹配隔离环境的 LAB_PG，仅对新建的随机 schema 做写入并在结束时清理。

```bash
cd /opt/astering/feat-astering-3/server/crates/conversations
source /root/.cargo/env
source /opt/astering/tools/env.sh
export CARGO_BUILD_JOBS=2
set -eo pipefail
nice -n 10 cargo fmt -p astering-conversations --check
nice -n 10 cargo clippy -p astering-conversations --all-features --all-targets --no-deps -- -D warnings
nice -n 10 cargo test -p astering-conversations --all-features 2>&1 | tee ../../target/conversations-test-http.log
nice -n 10 go build -p 2 -o ../../target/conversations-oracle tests/legacy/main.go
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

图片和通用文件按需读取。上传可批量选择转 WebP 或保留原件，显示文件序号和传输体积。复用个人网盘文件目前依靠文件编号，后续需要接入网盘选择器。JSON、Markdown、ZIP 使用服务端导出，PDF 调用浏览器的打印和保存功能，独立排版所有轮次，在附件原位置放置图片或不可用说明。浏览器测试检查打印前的文档内容，不操作系统打印对话框。此批只覆盖已保存的聊天、分支及附件。消息发送和 Agent 运行待后续接入，尚未验证真机、软键盘和长时间运行。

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
