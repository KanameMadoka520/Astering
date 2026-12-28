# 项目视图、看板列与任务排序 / Project views, Kanban buckets and task order

2026-12-28 在本机隔离合成环境验证 16 个 SDK 方法。专项将 `reference` 的只读转储恢复到一次性数据库。.81 写入并测试失败回滚，两个 Rust 进程共用该库并测试竞争，最后 .81 重新打开两个版本写入的记录。测试用的链接、令牌、延迟触发器和数据仅存在于临时库。

On 2026-12-28 the isolated lab exercised 16 SDK methods. The script restored a read-only synthetic reference dump into a disposable database. The .81 service wrote the first records and tested rollback. Two Rust processes then shared that clone for concurrency checks. Finally .81 reopened both generations’ records. Links, tokens, deferred triggers and fixture data stayed in the disposable database.

## 实测范围 / Coverage

| SDK | 校验 | Checks |
| --- | --- | --- |
| 199–204 | 视图列表、增删改查、合并补丁、JSON Patch、无变化 304、后续操作失败回滚 | List, create, delete, read, merge, JSON Patch, replace, unchanged 304 and late patch failure |
| 205–210 | 实体列与计算列、容量限制、移动任务、删除后回到默认列、任务保留 | Physical and computed buckets, capacity, moves, default placement after removal and card survival |
| 211–212 | 顺序版本、锚点、两项移动、跨页相邻任务、过期请求 | Order version, anchors, moving two items, cross-page neighbors and stale replays |
| 213 | 搜索与过滤叠加、私人视图、计算列规则映射到实际任务 | Combined search and filtering, private views and task membership of computed buckets |
| 268 | 单任务位置、低位重排、跨项目拒绝、私人列表与私人看板 | Task position, dense ranks, foreign view rejection and private list and board placement |

- 早期候选仅修改 `filter.s` 时会丢失已有筛选条件和排序，甚至开放手动排序。修复后保留未指定的成员，可修改数组元素与计算列内部的条件。测试用实际任务集合确认结果。七种写请求分别传入位置数组或未知字段，另测非法嵌套对象。两端均拒绝，五张业务表的行版本未变。
- An early candidate lost conditions and sort keys on a change to `filter.s`, which could enable manual ordering. An edit now preserves sibling fields and can target list elements and rules inside computed columns. The script checks the resulting task IDs. Both generations rejected positional arrays and unknown fields on seven write routes, as well as malformed nested objects. Row versions in five tables stayed unchanged.

- 分别验证匿名、外部用户、项目读者和编辑者、读写链接与限定权限的 API 令牌。编辑者可管理列，无法修改项目视图。私人筛选器的视图限定所有者，写入位置还要校验任务属于该范围。撤销链接和令牌后再次读排序、写列和位置，均拒绝且没有业务行变化。
- Access checks cover anonymous and unrelated callers, readers, editors, links and scoped API tokens. Editors can manage buckets. Project view changes require administration. Private filter views require ownership and task positions require membership. After revocation, attempts to read order, create buckets and write positions failed without changing business rows.

- 每个版本各模拟十次提交失败。在项目视图、列、任务位置、任务归列四张表上依次设置延迟触发器，核对返回 500 以及五张表的 `xmin` 和 `ctid`，再读完成状态、原列和顺序版本。删除视图后单独检查三张关联表无残留。两个 Rust 进程竞争 28 项跨页排序和带旧标题测试的补丁，均只成功一次，另一请求返回 409。容量为一的列只有一个任务进入，另一个请求返回 412。未见重复、丢卡和数据库死锁。
- Each generation faced ten commit failures. Deferred triggers on views, buckets, positions and bucket assignments forced 500 responses. Checks compare `xmin` and `ctid` across those tables and tasks, then reload completion, placement and order version. Three association tables were checked for leftovers after view deletion. Two Rust workers competing on a 28-task paginated order or a conditional title edit produced one success and one 409 each. A single-slot bucket admitted one card and returned 412 to the other caller. All cards remained distinct and the database reported zero deadlocks.

- 另建临时库复核 SEA 项目任务与 LINE 视图。两个版本对存在但不属于任务所在项目的视图都返回 403，对不存在的视图都返回 404 和错误码 3014。两次拒绝都保留位置行原版本，随后在 SEA 自身视图设置位置成功。Rust 端再分别缩小视图规则和私人筛选器的范围，重排唯一可见任务。取消过滤后，原先隐藏的任务仍位于 333，源项目的五张业务表未改动。
- A separate clone tested a task in SEA with a LINE view. Both services returned 403 for the mismatched view and 404 with code 3014 for a missing view. The position rows remained unchanged until an update in SEA’s own view succeeded. Further Rust checks narrowed a private list to a single task, first through the view and then through its saved filter. After reordering and expanding the scope, the previously hidden task retained position 333. Source-project rows in all five tables were unchanged.

## 兼容边界 / Compatibility limits

- 新建列未给位置或给零，两端都采用 `id × 65536`。更新已有列时，.81 会把省略的 `position` 和 `limit` 清零。Rust 保留旧值，避免仅改名就改变顺序或取消容量限制。两端显式传零都能清零。旧版客户端回写时需要带齐这两个值。
- On bucket creation a missing or zero position uses `id × 65536` on both services. When renaming an existing bucket, .81 clears omitted `position` and `limit` values. Rust retains them to preserve order and capacity. Explicit zero clears either value on both services. Clients targeting .81 should send both fields on updates.

- .81 移动私人筛选看板中的卡片时返回 409 和错误码 20250，提示需要另一个项目锁。Rust 能在私人列中完成移动，项目原看板保持不变。.81 重新打开可看到私人列中的卡片。撤销链接后 .81 返回 401，Rust 返回 400。Rust 的拖动条件参数 `from_bucket_id`、`expected_done_at` 和 `before_task_id` 不适用于 .81。
- Moving a card on a private filter board returned 409 and code 20250 on .81 because another project lock was required. Rust moved the card in the private board and left the source board intact. The .81 service could reopen that placement. Revoked links return 401 on .81 and 400 on Rust. The Rust drag parameters listed above are unsupported on .81.

- 将五张卡中的一张位置归零后，两端首位均为 `2^32 / 5`。Rust 在位置过密时会重新分配整个排序范围，不保证所有中间浮点数与旧版相同。视图 JSON Patch 支持最多 64 个 `test`、`add`、`replace` 和 `remove` 操作。未覆盖全部筛选语法、通知投递或持续高负载。
- Moving one of five cards to zero produced a first rank of `2^32 / 5` on both services. Rust can redistribute the whole ranking scope when positions crowd together. Intermediate floating-point values may differ. View JSON Patch supports up to 64 operations using the four verbs above. These checks cover selected filters and short races. Notification delivery and sustained load remain outside this run.

## 复验 / Reproduction

在已初始化的隔离实验环境从仓库根执行。Run from the repository root in an initialized isolated lab.

```sh
export ASTERING_TEST_PROFILE=gate99
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/board_contract.py
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/layouts_http.py
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/order_http.py
```

专项通过 19 组断言，两项原有往返脚本均通过。日志位于仓库外的 `worklogs/a3/board-compat/{gate99-1,layouts_http-99,order_http-99}.log`。另两次独立核验记录为同目录中的 `foreign99.log` 和 `scoped99.log`。专项脚本 SHA-256 为 `150d978709e7353cd460d85ccf06fb821d2f6ebea39c835641e066bb780e110e`。

All 19 groups passed, alongside both existing round-trip checks. The external logs and script digest are listed above. The gate99 binary SHA-256 was `950cabd420f99a396bef8d31f0d6d937aed5ecdfc0c7f8bfa27f8818288faf9d`.
