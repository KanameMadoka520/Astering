# 私人笔记、转录与整理任务验收

2026-12-27。对应 [SDK 迁移清单](PARITY.csv) 的 131 至 144。范围为 v2 接口。在[既有笔记用例](../../server/crates/app/src/notes/interop.py)和[浏览器验收](NOTES.md)之外，[notes_contract.py](../../tools/rewrite/notes_contract.py) 同时运行 .81 与 Rust，共用合成临时数据库及独立文件目录。另启第二个 Rust 进程验证并发。停写后恢复至另一个空库和新目录，按 .81、Rust、.81 的顺序重启服务并继续写入。

| SDK | v2 路径 | 新增实测与对应函数 |
| --- | --- | --- |
| 131、132 | GET、POST `/notes` | `privacy`、`invalid_inputs`、`roundtrip` 核对个人目录、空分页、摘要边界、服务端字段及空值 |
| 133 | GET `/notes/live-connections` | `configure`、`connections`、`separate_accounts`、`replay` 核对 .81 写 Rust 读、Rust 写恢复后 .81 读、不同账号各自可见的模型 |
| 134 | POST `/notes/lookup` | `timezone_lookup`、`invalid_inputs` 核对原话、录制日期、跳过的自然日和历史时区 |
| 135 至 137 | DELETE、GET、PUT `/notes/{id}` | `roundtrip`、`rollback`、`races`、`replay` 核对修订保护、级联删除、提交失败和降级编辑 |
| 138、139 | GET、POST `/notes/{id}/organization` | `lifecycle`、`in_flight`、`interrupted` 核对进程中的任务、重复启动、无模型、失败及中断 |
| 140 | POST `/notes/{id}/organization/{job_id}/apply` | `races`、`rollback`、`replay` 核对并发应用、过期修订、追加与替换、原始分段保留 |
| 141 | POST `/notes/{id}/organization/{job_id}/control` | `lifecycle`、`interrupted` 核对异端重试、取消、丢弃和进行中的任务保护 |
| 142 至 144 | GET、POST `/notes/{id}/segments` 及 POST `/notes/{id}/segments/import` | `roundtrip`、`invalid_inputs`、`races`、`replay` 核对游标、录制时间、同一客户端编号的重放与冲突、正文版本和计数 |

## 私密性和输入边界

- 每个接口都用匿名请求、有效项目分享会话及仅授予头像权限的 API 密钥重试。匿名和该密钥两版均为 401。分享会话在 .81 为 403，在 Rust 由统一的人类账号会话校验返回 401。两版都不允许分享凭据代替笔记所有者。第二个已登录用户的目录与检索为空，访问他人的笔记、分段及整理结果均为 404。未配置模型时，启动整理在两版都先返回 400。所有拒绝前后逐行比较笔记、分段和整理表。
- 给第二个账号配置可用的连接后，两版都拒绝为他人的笔记启动任务，返回 404。在自己的笔记上套用他人作业编号，丢弃返回 404，应用返回 409。同一个分段客户端编号可在不同账号的笔记中各自使用，载荷里的只读笔记编号无法改变写入位置。
- 所有笔记请求核对 `no-store`。目录可以给出摘要，测试将正文标识放在摘要范围之外，核对结果没有全文、原始转录或整理结果。连接列表只返回公开元数据。整理接口不能回显内部来源快照、工作区、会话或所有者编号。所有比较均在内存完成，脚本不输出正文、凭据和响应载荷。
- 全量回写时检查只读字段的类型，不让输入的编号、修订、计数决定落库值。未知字段、伪造 `owner_id`、非法路径编号、非法整理操作、错误游标和空日期过滤器均为 422。保留 .81 对 `$schema`、空值、布尔游标和省略字段的兼容。结构校验失败时 .81 的 422 可能回显请求内容，Rust 只给出错误。省略更新修订号导致 409，显式传入 0 导致 422。
- 账号时区为 `Local` 时按服务时区检索。无效的 `Invalid/Zone` 与 `Europe/Uzhhorod` 在 .81 导致 500，Rust 按服务时区查询并保留原始偏好。有效的历史拼法 `Europe/Uzhgorod` 可正常使用。显式提交录制时区 `Local` 或无效名称，两版均拒绝。萨摩亚跳过的 2011-12-30 在两版均返回 400。详见[历史时区验收](LEGACY-ZONES.md)。
- .81 会把空的 `?expected_revision=` 当作无条件删除。Rust 对空或重复的删除修订号均返回 422。仍支持完全省略该参数。对缺少操作或模式等必需字段的整理请求，Rust 在读取任务前返回 422，.81 有时会先报告任务不存在或尚未完成。

## 两个工作进程与重启

[整理任务](../../server/crates/app/src/live/organization.rs)与[执行器](../../server/crates/app/src/live/process.rs)复用已有任务行，无需迁移。.81 进程查看本机没有执行的运行中任务会直接标成中断。Rust 仅在本机没有匹配的执行、数据库中的任务仍属同一所有者、笔记及尝试且超过 90 秒未更新时标成中断。新旧版本交接时仍须等 .81 活跃作业结束或显式取消，避免旧进程将另一实例的正常作业中断。

慢请求沿用两秒一次的权限及状态检查，最近一次进度超过 30 秒才更新任务时间。进度和超时使用同一个 PostgreSQL 时钟，不修改笔记的更新时间或正文版本。保存检查点及结果前重新检查会话、笔记归属、尝试和执行状态。读取状态不会自动重试模型。测试把过期时间写入合成记录，不修改操作系统时间。

- [组织任务库测试](../../server/crates/app/src/live/tests.rs)使用离线模型和两个独立的路由实例。慢请求期间将任务时间回拨 45 秒，另一个实例读取时应仍为运行中，并可观察到执行器更新的时间。最终取得合成结果，工作区与来源快照始终不可见。
- HTTP 脚本的模型只指向回环拒绝地址。为确认另一进程查看进度的实际行为，合成库临时在失败写入时短暂停顿。读取前后均验证工作进程仍在执行该语句，第二个独立进程应能读到运行状态。随后原进程写入失败，另一进程可读取并丢弃。合成的过期任务保留原有检查点和来源，等待明确重试。
- 4 轮共 16 次双进程竞态覆盖相同客户端编号不同原话、同修订应用结果、编辑与追加竞写、删除与追加竞写。逐次核对允许的串行结果、分段总数和正文修订，检查数据库死锁数。另在插入分段、应用结果及删除的提交阶段分别注入失败，核对三表完整回滚及另一进程接手。
- 停写后用现有 [transfer](../../tools/rewrite/restore.py) 执行 `pg_dump` 与单事务 `pg_restore`，比较全部关系、序列与文件内容，并用 [audit.sql](../../server/crates/app/src/notes/audit.sql) 检查归属、正文与原话字节数、时间偏移、孤儿作业。已完成的整理预览来自合成记录，恢复后 .81 追加、Rust 替换、.81 再读且保留原始分段。真实第三方模型质量、音频设备及外网协议均不在此项验证范围。

## 复跑和本机证据

仅在已配置的[隔离实验室](../../tools/rewrite/lab)运行。脚本自行新建数据库及短期服务，并删除临时数据。以下第二条命令通过已有服务测试套件重新构建库测试程序，包含 `live::tests::organization_contract`。

```bash
ASTERING_TEST_PROFILE=gate92 tools/rewrite/lab run python3 -Bu tools/rewrite/notes_contract.py
tools/rewrite/lab run python3 -Bu tools/rewrite/provider_http.py
```

记录目录为 `/opt/astering/worklogs/a3`。

- `gate87-notes-3.log` 和 `gate87-notes-4.log` 留有类型、未知字段、游标和历史时区的修复前对照。原合成账号夹具没有共享两个服务的加密文件目录，旧端写入的连接无法由另一端读取。改为同一独立文件目录后，`gate89-notes-4.log` 确认连接元数据一致。
- `gate89-note-worker.log` 使用保留的库测试程序，在 PostgreSQL 18.7 临时实例中单独运行慢请求和整理状态用例，通过 1 项，退出码为 0。该程序 SHA-256 为 `cf4db7f852de767a5c896a56a087748265e511e18aaabcc235348ada1048aa37`。
- `gate90-notes-2.log` 通过 10 组，包括活动进程、访客与受限密钥。另加的缩小样本中，旧临时调用漏传新参数，修正后又发现最后一个任务删除后数量可以为零。改查精确差额，`gate90-notes-5.log` 通过。空分页参数在 .81 可正常查询，gate90 为 422，最终脚本增加每一项与无参数结果的逐项比较。
- 最终 `gate92-notes-1.log` 通过 10 组，退出码为 0。单独传空 `page`、`per_page` 或二者同时留空，.81 和 Rust 各自都返回与省略参数完全相同的目录。16 组并发无死锁。配置两个独立账号后恢复对比 120 个表及序列、4 个文件，内容一致，恢复后完成双向写入及级联删除。

| 最终复验文件 | SHA-256 |
| --- | --- |
| `server/target/gate92/astering` | `f135f7069cfd283438b7b7af07f4f63e961f1ea5c909a087ceb1889f22ae4984` |
| `tools/rewrite/notes_contract.py` | `1f6a7b054bea4af21e6bf84c3e755c327368171781ca41f1042cc9baaa982fee` |
