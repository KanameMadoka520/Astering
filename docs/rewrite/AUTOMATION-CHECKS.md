# 自动化执行与账户边界 / Automation execution and account access

本专项覆盖 `PARITY.csv` 中 SDK-015 至 SDK-022。它与 [调度器验收](AUTOMATIONS.md) 互补。合成用户、私有文件目录和回环 Rust 进程均只用于本次运行。.81 与 Rust 分阶段打开同一份加密文件。两个并行的 Rust 进程都禁用时钟，手动运行必须争得唯一租约。

These checks cover SDK-015 through SDK-022 alongside the [scheduler checks](AUTOMATIONS.md). Each run restores a synthetic reference dump into a new temporary database and uses a private file tree. The .81 service and Rust open the same encrypted records in separate phases. Both concurrent Rust processes have their clocks disabled and compete for one manual scheduler lease.

## 复验 / Reproduction

在已初始化的隔离实验环境、仓库根目录运行以下命令。用当前候选编译档名替换 `gate92`。脚本要求使用真实的 Linux 文件锁。它只在临时库内安装故障触发器，退出时丢弃该库。

Run from the repository root in an initialized isolated lab. Replace `gate92` with the candidate build profile. The test observes Linux file locks, installs fault triggers only in its own clone, then drops the clone on exit.

```sh
export ASTERING_TEST_PROFILE=gate92
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/automation_contract.py
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/automation_restart.py
```

| SDK | 校验 | Checks |
| --- | --- | --- |
| 015, 018 | 私有列表与单项读取、标题筛选、分页、标识符、禁止缓存 | Private list and item reads, title filtering, pagination, canonical IDs and no-store |
| 016, 019 | 七种周期、偏移时区、月底和闰日、暂停、修订竞争、错误输入后复查 | Seven schedules, explicit UTC offset, month-end, leap day, pause, revision races and state after rejected writes |
| 017 | 编辑与删除竞争、修订不符、清理回执、保留既有通知 | Concurrent edit and delete, stale revision, receipt removal and retained notifications |
| 020 | 手动重复请求、调度器租约、账户撤权、模型缺失、通知事务失败 | Concurrent retries, scheduler lease, revocation, absent model and notification transaction faults |
| 021, 022 | 执行快照、翻页、裁剪、重启恢复与 .81 降级回读 | Execution snapshot, paging, trimming, restart recovery and rollback to .81 |

## 校准 / Findings

- 在 gate89，附带 `user_id` 的运行和删除请求会发送提醒或删除计划。.81 均返回 422。新代码拒绝未知字段与位置数组，保留可选的 `$schema`。显式零秒超时会被拒绝，省略时仍为 3600 秒。分页使用第一个值，空串使用默认值，过大的每页数量按实例上限截断。非规范 UUID 不可用作既有记录的别名。
- On gate89, adding `user_id` to a run or deletion could send a reminder or delete a plan. The .81 endpoints returned 422. The new handlers reject unknown command fields and positional arrays while allowing optional `$schema`. Explicit zero runtime fails and omission defaults to 3600 seconds. Pagination honors the first value, defaults empty values and caps oversized pages. Noncanonical UUIDs cannot alias existing records.
- .81 的待删除账号仍能发送提醒。gate89 接受后留下没有执行者的运行中记录。现在手动认领必须在写入前同时通过后台账户条件和发起会话校验，待删除账号新执行返回 403，仍可暂停或删除。重新取得租约后，同一请求号命中已失去执行者的运行中回执时，记录转为中断，保留原编号，不重放任务。
- The .81 service could still send reminders during pending account deletion. Gate89 admitted the job but left a running receipt without a worker. New manual claims require an eligible background account and a valid initiating session at publication. Pending deletion yields 403 on new claims while allowing pause and removal. With exclusive scheduler ownership and no active ticket, retrying an orphaned request marks its existing receipt interrupted without another execution.

## 2026-12-27 本地结果 / Local results

使用 `gate92`，候选二进制 SHA-256 为 `f135f7069cfd283438b7b7af07f4f63e961f1ea5c909a087ceb1889f22ae4984`。下列日志位于仓库外的 `worklogs/a3/automation-compat/`。两轮采用同一份专项脚本，SHA-256 为 `439d5c71525a429ec59de07811bf649bc18d8e7154d7d9dab65870ec9fcc3c25`。

Both independent runs used the gate92 binary and script identified above. The logs are outside the repository in `worklogs/a3/automation-compat/`.

| 日志 / Log | 结果 / Result |
| --- | --- |
| `gate92-1.log`, `gate92-2.log` | 各 15 组通过，每次独立恢复新库。Each run passed 15 groups on a fresh restore. |
| `automations_http-gate92.log` | .81 写入、Rust 修改、.81 回读并清理。Legacy write, Rust update, legacy reread and removal passed. |
| `automations_clock-gate92.log` | 两次启动、两个用户各一次提醒，暂停无触发。Two scheduler boots, one reminder per user, paused item skipped. |
| `gate92-restart.log` | 独立强停实验四项通过，不计入常规脚本。Four separate process interruption checks passed outside the routine script. |

每轮先用 .81 与 Rust 分别核对匿名请求、有效但限权的 API 令牌、另外三个账号和拥有者。并发修改同一修订号只有一个成功。一个进程持有调度器租约时，另一个请求执行返回 409。读写请求已排队等待该账号文件锁时注销，两者均返回 401，密文未变。单计划执行 51 次后保留最新 50 个回执，最早编号查询返回 404，按原请求号重试返回 409。两个版本均拒绝重放。

Each pass checked an anonymous caller, a valid restricted API token, three foreign users and the owner on both generations. Only one concurrent edit at the same revision succeeded. A second scheduler received 409. Revoking the session while a reader and writer waited on the account file lock produced two 401 responses and left the ciphertext unchanged. After 51 executions, the newest 50 receipts remained. Fetching the evicted receipt returned 404 and retrying its request ID returned 409, including after rollback.

每轮保留 57 条站内通知，包括两端的提醒及缺少模型连接的失败各一条、修订后执行一条、另一账号同号执行一条，以及裁剪测试 51 条。核验通知的收件人、计划号、回执号、消息与项目范围。通知插入失败时交付状态为 `failed`，提交时失败则为 `unknown`。两种状态在重启、降级后均保留。任务总数、ID 求和与最新修改时间保持不变，没有残留内部会话。

The 57 retained notifications comprise one reminder and one missing-model failure from each generation, one run after revision, one independent same-key run by another user and 51 trimming checks. Targeted notification checks matched recipient, plan, run, message and project scope. Insert failure yielded `failed` and commit failure yielded `unknown`. Both states survived restart and rollback. Task count, sum of IDs and most recent update time stayed unchanged, with no internal sessions left.

### 独立强停实验 / Separate interruption experiment

独立脚本 `tools/rewrite/automation_restart.py` 仅终止它自行启动的两个一次性回环子进程。第一处在回执已认领、后台会话插入事务尚未完成时强停。第二处在写入通知前持有临时账号的文件锁，等待通知实际提交后强停，使最终交付状态来不及写回。再次启动 Rust 并回退 .81，按两个原请求号重试，分别得到原回执的 `interrupted` 和 `succeeded/unknown`。数据库恰有一条提醒，没有重发和残留后台会话。

The independent probe, `tools/rewrite/automation_restart.py`, killed only its two disposable loopback children. The first stopped after admission during the internal session insert. For the second, the probe held the temporary account's file lock and waited for the notification commit before stopping the worker, preventing final receipt publication. Rust restart and subsequent .81 rollback each returned the original IDs with `interrupted` and `succeeded/unknown` respectively. Exactly one notice remained, with no duplicate or leftover internal session.

## 边界 / Limits

省略修订号时 .81 返回 409，省略请求号时返回 400。Rust 按必填字段校验统一返回 422。两端均拒绝操作。.81 可能在无效执行请求查找时重新加密文件，因此对比可见记录、回执和通知，Rust 另验密文不变。模型选项的默认布尔字段、搜索模式和失败提示文本在两个版本间可能存在表示差异。

For omitted revisions and missing request IDs, .81 returned 409 and 400 respectively. Rust treats these as missing required fields and returns 422. Neither performs the requested operation. Legacy run lookup can rewrite ciphertext during reconciliation, so the test compares visible records, receipts and notices, plus unchanged ciphertext on Rust. Default option flags, search mode and human-readable failure descriptions may differ in representation.

模型只测本地缺失连接，授权共享路径另见已有模拟提供方测试。未接入真实模型、外部推送或第三方服务。强停覆盖上述两个窗口，未覆盖任意写入点、存储断电、密集跨用户长稳和所有时区规则。

This run used an absent model connection. Existing mock-provider tests cover shared authorization. No live model, push service or third party was used. The two interruption windows leave other persistence points, storage power loss, sustained multiuser load and exhaustive time-zone coverage open.

## 手动执行时固定计划修订

跨页重复点击时，页面复用第一次的请求号和计划版本。只有持有当前账号、当前计划回执的调用才能收到原结果。没有匹配回执时，在认领运行记录的同一写锁内检查 `plan_revision`。改版返回 409，用户需先核对最新计划。自动调度和只发 `request_id` 的 .81 客户端保持原路径。页面的未确认标记仅在当前文档及当前登录内存中有效，重新载入后应先核对历史。

初版 `gate300 + pw300v` 手动流程通过，但 `auto-300a` 中已有的混合指令保护测试失败。修订后继续拒收更新和删除专用的 `expected_revision`。显式空值、零、负数、小数和字符串也不能跳过前置条件。`auto-304a` 会话库 61 项通过，13 项需外部夹具。`gate304-test` 运行组内 307 项通过，33 项跳过，另有 fmt、clippy 和迁移助手构建。`pw304v` 的 Worker、Svelte 和打包通过。

[同页与跨页重试](ASSISTIVE-REVIEW.md)覆盖 1366 和 390。每组都重启隔离实例重放请求，三条计划对应的最终运行数为 1、0、1。另测错误编辑字段、空值、零和字符串在已有回执或未创建回执时均返回 422。执行夹具不配置模型和外部通知，原先的手动请求兼容性由独立对照覆盖。
