# 任务读取、写入与竞争 / Task reads, writes and contention

2026-12-28 在本机合成环境验证 13 个 SDK 方法。常规专项从 `reference` 的只读转储恢复临时库。.81 先写入，两个 Rust 进程在同一临时库上测试正常请求、拒绝、回滚和竞争。最后只运行 .81，回读两端写入的内容和关联。每个锁顺序实验另建临时库，结束后删除。没有改动基线、共享候选库或现有验收脚本。

The isolated lab exercised 13 SDK methods on 2026-12-28. A read-only synthetic reference dump seeded a temporary database. The .81 service wrote the first records. Two Rust processes then exercised success, denial, rollback and concurrency on the same clone. Finally .81 reopened both sets of records. Each lock experiment used its own disposable clone. The reference, shared candidate and existing test scripts remained untouched.

## 验证内容 / Coverage

| SDK | 校验 | Checks |
| --- | --- | --- |
| 174, 240 | 项目列表与全局搜索、正文匹配、筛选、外部用户隔离 | Project and global lists, description search, filtering and foreign access |
| 175, 176 | 单条与批量建卡、路径项目、负责人、初始颜色、连续编号、非法成员与回滚 | Single and bulk creation, route authority, assignments, colors, contiguous indexes and rollback |
| 177, 245 | ID 与项目编号、条件请求、旧编号 307、保留查询参数 | ID and project index, conditional reads, old index redirect and query preservation |
| 241 | 显式字段、去重、跨项目权限、顺序相反的批量更新 | Field masks, duplicate IDs, cross-project grants and reverse-order writes |
| 242 | 纽约 23 小时日、跨日、整日、定点、结束边界、分页与完成状态 | A 23-hour New York day, spanning and all-day items, point events, exclusive end, pages and completion |
| 244, 263 | 软删除、保留评论、清除列与位置、复制后双向关系、负责人和收藏隔离 | Soft deletion, retained comment, removed placement, copy lineage, assignees and private favorites |
| 246, 247 | JSON Patch 与合并补丁、304、负责人数组、空值清除、整项回写和项目移动 | JSON Patch, merge, unchanged 304, assignee arrays, null resets, replacement and transfer |
| 269 | 同一张卡上两人各自的未读状态、重复清除和无权限任务 | Two independent unread flags, idempotent clearing and inaccessible tasks |

### 兼容修正 / Changes

1. 早期候选在整项更新时忽略额外字段，在批量更新时忽略字段列表外的错误值。于是 .81 返回 422 的请求可能在 Rust 中写入数据。现在先校验整个命令，再应用字段列表。测试包括未知字段为 null、非法嵌套对象或数组、异常提醒与无效日期。请求中只要带有正数目标项目编号，即便只改优先级，也要有该项目的写权限。只有字段列表明确包含 `project_id` 才会移动任务。
2. 单条与批量创建都以授权后的 URL 为准。客户端提供的任务 ID、创建者和编号不决定实际记录。负责人在同一事务中复用项目成员校验、订阅和通知处理。跨版回读验证负优先级、优先级 41、进度 6.7 和带 `#` 的六位颜色，避免旧数据经整项替换时丢失。读取任务、列表及按编号查询均拒绝未知 `expand`。
3. 单独 PATCH 先执行前置条件和字段校验，空补丁、只测试和未变化标题均返回 304。批量更新中的单个未变化字段不会取消其他字段。查询项目编号和任务 ID 时，无权账号即便带有有效旧 ETag 也不能取得 304 或任务正文。

1. Earlier candidates ignored extra replacement fields and malformed bulk values outside the mask. Some requests rejected with 422 on .81 could therefore write data. Validation now precedes mask application. Checks include unknown nulls, invalid nested objects and arrays, reminders and dates. A positive destination project in the request requires write access even on a priority-only update. Moving a task requires explicitly selecting `project_id`.
2. Both creation routes use the authorized URL. The server sets identity, author and index. In the same transaction, assignees use the existing membership checks, subscriptions and notifications. Reopened records retain negative priorities, priority 41, progress 6.7 and six-digit colors supplied with a leading hash. Task lists, ID and index reads reject unknown expansions.
3. Standalone PATCH checks preconditions and field types before returning 304 on empty, test-only and identical-title edits. An unchanged field in a bulk update does not cancel other changes. ID and index reads reject an unauthorized caller even with a valid prior ETag.

### 事务与并发 / Transactions and races

每端分别测试匿名、外部账号、读者、编辑者、读写项目链接、受限令牌和撤销后的原凭据。失败前后比较 11 张表的 `xmin` 和 `ctid`，包括任务、编号计数器、历史编号、收藏、归列、位置、提醒、负责人、关系、未读与标签关联。四种延迟触发器让九次提交失败，均返回 500。后续创建仍得到项目编号 3。两个 Rust 进程各建八项，分别取得连续编号段，随后逆序更新同一批任务，最终优先级一致。条件改名只有一次成功。携旧时间戳的复制和删除被拒绝，业务行未变。

Both services were checked with anonymous and unrelated callers, readers, editors, links and scoped tokens before and after revocation. Row-version comparisons use eleven tables covering tasks, counters, aliases, favorites, buckets, placements, reminders, assignees, relations, unread flags and labels. Deferred triggers on four tables forced nine commit failures per generation, all returning 500. The next valid task received index 3. Two Rust processes created consecutive eight-item ranges, then updated the same tasks in reverse order. Final priorities were uniform. One conditional rename succeeded. Stale copy and delete requests left all tracked rows intact.

## 锁顺序实验 / Lock order experiment

首轮 gate101 的业务断言通过，随后临时库的死锁计数非零。该轮覆盖多个进程和后台监听，单凭计数无法定位发生阶段。原记录保留为 `gate101-1.log`。常规专项复用 [导出验收](EXPORT-CHECK.md) 的提交观察，在 .81 的评论监听器更新任务和项目后再删除。没有清空统计或重放失败请求。

The first gate101 run completed its business assertions but reported a nonzero deadlock count. The cumulative count alone could not identify which process caused it. The original log is retained. The regular checks use the existing export fixture’s commit observation to wait for the .81 comment listener before deleting. No statistics were reset and failed requests were never replayed.

`tasks_contention.py` 通过临时触发器在已有任务锁时短暂停住评论操作。.81 停在提交后监听器写任务时间戳的位置，Rust 停在插入评论时。第二个 HTTP 请求删除同一任务。观察连接仅持有测试用的 advisory lock，不持有任务或项目行锁。释放该锁以后，脚本用同库 `pg_blocking_pids` 检查项目 UPDATE 与任务 FOR UPDATE 是否互相等待，并核对评论原文、删除状态、列、位置及最终死锁计数。

A temporary trigger pauses the comment operation after it acquires a task lock. On .81 it pauses the post-commit listener updating the task clock. Rust pauses at comment insertion. A second HTTP request deletes the same task. The observer holds only a test advisory lock. After releasing it the script checks for mutual waits between the project UPDATE and the task FOR UPDATE in the same database. It verifies the comment text, deletion state, bucket, position and final deadlock count.

| 评论来源 / Comment | 删除服务 / DELETE | HTTP | 互相等待 / Mutual wait | 死锁 / Deadlocks |
| --- | --- | --- | --- | --- |
| .81 | .81 | 201 / 500 | 是 / Yes | 1 |
| .81 | gate102 | 201 / 409 | 是 / Yes | 1 |
| .81 | gate103 | 201 / 204 | 否，观察到回滚 / No, rollback observed | 0 |
| gate102 | gate102 | 201 / 204 | 否 / No | 0 |
| gate103 | gate103 | 201 / 204 | 否 / No | 0 |

.81 监听器先更新任务，再更新项目。原删除操作先锁项目，再等任务。两个持锁顺序相反，PostgreSQL 可中止任一事务。上表为实际观测的 HTTP 结果，发生死锁时也可能是后台监听器被中止。gate103 的 `begin_task` 遇到繁忙任务先检查它仍属原项目，回滚并做有界重试。每轮重新验证权限。脚本要求观察到此次 DELETE 发起后的回滚，才会释放评论操作。它不估算现场出现频率。

The .81 listener updates the task before the project. DELETE used to lock the project before waiting for the task. PostgreSQL may abort either transaction in the resulting cycle. The table shows observed responses. The background listener can also be the victim. In gate103, `begin_task` checks the busy task’s project, rolls back and retries with a bounded delay, revalidating authorization. The mixed test waits to observe a rollback after DELETE starts before releasing the listener. This experiment tests lock ordering. It provides no estimate of real-world incidence.

### 特殊情形 / Differences

- 旧版普通任务按秒级时间戳和权限生成 ETag。实测同秒改名后按 ID 和编号带旧标签读取均可返回 304，而普通读取已是新标题。Rust 按实际授权表示校验，标题改变后返回 200。过期 JSON Patch 测试在 .81 返回 422，在 Rust 返回 409。已撤销的项目链接分别返回 401 和 400。标为已读必须有账号，有效分享链接分别返回 403 和 401。无权限账号标记已读保持旧版的幂等 200，仅作用于调用人的记录。
- With .81, an ordinary task uses a second-precision timestamp and permission for its ETag. ID and index reads could still return 304 after a same-second rename even though a plain GET returned the changed title. Rust checks the authorized representation and returns 200 after that change. A failed patch test returns 422 on .81 and 409 on Rust. Revoked project links return 401 and 400 respectively. Mark-read rejects valid project links with 403 and 401 respectively. Account requests keep the legacy idempotent 200 for inaccessible tasks and can only clear the caller’s own flag.

- .81 允许在创建时提交尚未归属该任务的封面编号。Rust 拒绝此类新任务。旧版在其他权限检查通过后可保留原负责人，即使迁入项目不再向其开放。Rust 在锁住来源和目标后核验最终负责人。不合格时整次操作回滚，显式清空或改成目标的有效成员均可继续。没有扩展个人授权或自动授予项目访问权。
- Rust rejects new tasks that reference a cover they do not own. The .81 service accepted such an ID. The old service could retain an assignee after a move to a project they cannot access. Rust checks the final assignment in the locked destination and rolls back a disallowed transfer. Explicitly clearing assignees or replacing them with eligible members allows the move. No project grants are created.

## 复验 / Reproduction

在已初始化的隔离实验环境从仓库根执行。Run from the repository root in an initialized isolated lab.

```sh
export ASTERING_TEST_PROFILE=gate104
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/tasks_contract.py
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/tasks_contention.py
```

如本机仍保有修复前的 gate102，可独立复现旧锁顺序。该模式会在临时库内主动制造等待，要求观测到互相等待和死锁。If the pre-fix gate102 remains available locally, the following diagnostic expects a mutual wait and a deadlock in the disposable mixed-version case.

```sh
ASTERING_TEST_PROFILE=gate102 nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/tasks_contention.py --baseline
```

- 仓库外日志目录为 `worklogs/a3/tasks-compat/`。原有的 `bulk_http.py`、`edits_http.py`、`lifecycle_http.py`、`duplicate_http.py`、`task_search_http.py` 和 `subtasks_http.py` 在 gate101 与 gate102 均通过两端写入与 .81 降级。gate102 常规专项 21 组通过，后续增加了负责人局部补丁、迁入权限及失败回滚。锁对照见 `locks102-3.log` 和 `locks103-1.log`，`locks104-1.log` 复验保持 gate103 的三组结果。评论和附件的事务时钟、精确事件数及失败回滚另见 `attachment_references.py`。
- The external directory above contains each run’s log. Six pre-existing round-trip scripts passed on gate101 and gate102. The gate102 contract passed 21 groups before the extra assignment patch, transfer and rollback checks. The lock comparison used gate102 and gate103. Gate104 repeated the gate103 results for all three pairs. The companion attachment test checks transactional comment and attachment clocks, event counts and rollback.

gate104 的 `gate104-1.log` 通过 25 组，含两端各九次提交失败、负责人数组删除、未授权成员替换、显式 null 清空、三种跨项目操作的保留、清空和改派。脚本与候选 SHA-256 如下。未覆盖全部嵌套补丁、相同时间戳下的全部缓存表现、长期竞争或外部消息投递。

The final gate104 run passed 25 groups, including nine failed commits per generation, nested assignee removal, unauthorized replacement, null resets and three forms of project transfer with retained, cleared and replaced assignments. Scope remains limited to selected patch paths, cache conditions and short races. No external delivery was tested.

| 文件 / Artifact | SHA-256 |
| --- | --- |
| `tasks_contract.py` | `b893a12450410b7be8332c8919830eb73ef3e22840df54fb6e9994d7b6255300` |
| `tasks_contention.py` | `34227c0d6862f14c54beb3827ae6edaa5024412cd3ffe2179991862bfc62c532` |
| gate102 | `472ec80ea2d347204a1b54ae614c8fba3cfb4598b1451d9105a2e5e687e1c859` |
| gate103 | `f06937ec9663f1c0424c3a808b42aa447c13a7ef1229cadda705d3930cd8b0ca` |
| gate104 | `a977fa217bddeff06e6b4f63ff74a9b9acf58c27dcc42c4f268b88d7d84bf789` |

### 重复任务的清空语义 / Clearing a recurrence

2026-12-28，witness106 中 `repeat_http.py` 第 53 行发现普通 JSON 数组中值为 null 的替换可能被当作有效清空。新旧 SDK 显式使用 `application/json-patch+json`。gate108 对未声明格式的数组拒绝不明确的新增与替换空值（422），测试操作仍可比较空值。显式 JSON Patch 和合并对象可清空重复周期。旧端的周期已经为零时，第二次显式 null 仍可能返回 200。新端返回 304 并保留原记录。

`tools/rewrite/lab run python3 -B tools/rewrite/recurrence_wire.py` 在两个普通构建依次验证 600 秒周期、普通及带字符集的 JSON、补丁与合并清空、读回和不变更。rec108 两组及独立 repeat108 均通过。Both runtimes preserve the task on ambiguous null edits. Explicit media types can clear the interval. Resetting an already empty field is a no-op on the new server.

### 分开两代数据库的死锁计数

2026-12-29，`witness278` 的 `tasks_contract` 在审查 PostgreSQL 死锁总数时失败。此前所有任务结果、并发条件更新的 200 / 409、过期复制和删除被拒绝、数据库内容不变等断言都通过。该批只通过 157/158 组，保留失败记录。实验数据库日志 06:26:47 和 06:26:51 UTC 记录旧版 ORM 的项目更新时间写入与任务行锁竞争。与上面的锁序问题一致。日志中的两个冲突未标实验库名，不能将两个冲突都算进这个子套件。

此前新旧服务在同一数据库先后运行，`pg_stat_database.deadlocks` 对整个数据库累计，无法在测量结束时区分进程。现在先完整执行旧版写入，关闭后记下旧库计数，用现有 transfer 校验 120 个表或序列和两个文件后进入新库。新库启动前、受检请求结束时、两个 Rust 连接池都退出后均严格要求为零。未清空统计或忽略 HTTP 断言。再启动旧版验证所有写入。已保留专门的旧版监听器争用复验。

`task-race278a`、`task-race278b`、`task-race278c` 三次完整执行均退出 0。三次旧库和新库的独立死锁数均为 0。本次三轮没有稳定复现第一次旧版争用，不能据此认定旧版问题消失。
