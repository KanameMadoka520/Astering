# 任务负责人和双向关联 / Task assignees and inverse relations

2026-12-28 在独立合成环境验证 SDK-248 至 251、270 至 271。按 .81、两进程 Rust、.81 降级的顺序打开同一份临时数据库。每次运行均从实验室 `reference` 的只读转储恢复。令牌、分享链接和失败触发器仅写入该临时库。

On 2026-12-28 an isolated synthetic run covered SDK-248 through 251 and 270 through 271. A read-only reference dump seeded a temporary database. The .81 service, two Rust processes and finally .81 after downgrade opened the same records. Tokens, shares and failure triggers stayed inside the clone.

## 实测范围 / Coverage

| SDK | 校验 | Checks |
| --- | --- | --- |
| 248 | 负责人列表、分页、查询、真实显示资料、邮箱隐藏 | Assignment list, pages, search, stored profiles and hidden email |
| 249 | 单人指派、项目可见性、重复用户、未知账号与并发 | Single assignment, project eligibility, duplicates, unknown user and concurrent writes |
| 250 | 成员数组、批量整体替换、授权失败回滚、清空 | Array of users, atomic replacement, rejected recipients and clearing the list |
| 251 | 成功与重复删除、无权限拒绝、旧版降级移除 | Removal, repeated delete, denial and removal after downgrade |
| 270 | 11 种关联方向、双端可见性、自环、重复与并发环 | Eleven directions, endpoint visibility, self-links, duplicates and concurrent cycles |
| 271 | 从反向端删除、撤权后拒绝、双向原子清理 | Inverse-end deletion, denial after revocation and atomic cleanup |

### 写入边界 / Write boundaries

- 初始候选在单人指派、批量对象、批量成员和关联创建中忽略未知字段。独立复核发现四种请求均造成写入。.81 对四种请求均返回 422。修复后允许传回合法的公开用户资料，只从用户编号取身份，实际姓名与账号从存储读取。批量对象和成员数组必须有效。未知字段、位置数组、错误资料类型和无效时间戳在写前拒绝。
- The initial candidate wrote data on four malformed commands containing unknown fields in a single assignment, bulk object, nested member or relation. The .81 service rejected all four with 422. The repaired handlers accept public profile echoes and use the ID to resolve the actual user. Invalid lists, positional arrays, unknown fields, wrong profile types and invalid timestamps fail before writes.

- .81 的批量指派对缺少 `assignees`、`null` 和空数组都会删除现有负责人，且直接清空时没有推进任务及项目时钟。Rust 对前两者返回 422 并保留原行，只有显式 `[]` 清空。清空后会推进时钟。已有合法负责人不应因客户端漏传字段而丢失。
- The .81 service clears all assignees when the list is missing, null or empty. Its fast deletion path leaves the task and project timestamps unchanged. Rust returns 422 for the first two cases and retains all rows. An explicit empty array clears the assignments and advances the clocks.

- 关系写入需要来源项目写权限和目标项目读权限。两端都不可把另一张私有卡片的内容泄露给只读来源的第三人。目标读权限撤销后，删除原关系被拒绝，两个方向仍然存在。Rust 同步推进来源任务和项目时钟，目标只有读权限时也保留原时钟。有效可写项目链接只能关联该链接项目内的两张卡，创建者使用负数分享身份。撤销链接后旧端返回 401，Rust 返回 400。撤销令牌后两端均为 401。所有拒绝路径都没有新增关联或删除原行。
- Creating or deleting a relation requires write access at the source and read access at the target. Readers with access only to the source could not see the private target. Revoking target access blocked removal and preserved both directions. Rust advances the source task and project clocks within the transaction. The read-only target clock stayed unchanged. A writable link is restricted to two tasks in its project and uses a negative share ID for attribution. Revoked links returned 401 on .81 and 400 on Rust. Revoked API tokens returned 401 on both services. Denial left existing records intact.

### 事务和竞争 / Transactions and races

每端分别在负责人和双向关联表安装延迟触发器。单人新增、批量替换、单人删除、建立关系和移除关系五次提交返回 500。任务与项目行版本、负责人、关系方向和任务位置均保留。两个 Rust 进程同时分派同一用户，只有一条成功，另一条为 400/4021。同时从相反方向建立一对阻塞关系，只有一条成功，另一条为 409/4008。已有两段独立父子关系时，同时补上两个不共享端点的连接，只有一条成功，另一条为 409/4023。最终死锁计数为零。降级后 .81 从反向删除 Rust 写入的关系，保留其余方向和其他卡片。

On each service, deferred triggers rejected five commits across the assignee and relation tables. Each returned 500 and preserved both clocks, assignments, links and placement. Two Rust workers competing to assign the same user produced one success and one 400/4021. Simultaneous inverse blocking relations produced one success and one 409/4008. Adding two disjoint edges that would complete a cycle produced one success and one 409/4023. The final deadlock count was zero. After downgrade .81 removed a Rust relation from its inverse endpoint and retained the unrelated records.

## 复验 / Reproduction

在已初始化的隔离实验环境从仓库根执行。Run from the repository root in an initialized isolated lab.

```sh
export ASTERING_TEST_PROFILE=gate104
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/task_links_contract.py
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/assignees_http.py
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/assignee_contention.py
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/related_events.py
```

- 新专项 15 组全部通过。原有三项检查通过，其中 12 组共 96 次并发指派，12 次成功，84 次拒绝。复核 12 条订阅和 12 条任务通知，.81 回读不增加副作用。观察记录位于仓库外的 `worklogs/a3/task-links-compat/{gate104-1,assignees_http-104,assignee_contention-104,related_events-104}.log`。早期差异在 `edgecheck103.log` 和 `auth103.log`。仅记录数据库内事件，不向外部服务发送请求。持续高并发和跨网络投递未覆盖。
- All 15 new groups and three existing checks passed. The contention run made 96 attempts in 12 groups with 12 successes and 84 duplicate rejections. It verified 12 subscriptions and 12 task notifications without additional effects on .81 reread. The external logs are listed above. Event checks used database capture only. External delivery and sustained load remain outside this run.

| 文件 / Artifact | SHA-256 |
| --- | --- |
| `task_links_contract.py` | `a11c436120e6fa9d53baddeec4b7f8ef2870068aba0aa9b35539bdf52cc1fea3` |
| gate104 | `a977fa217bddeff06e6b4f63ff74a9b9acf58c27dcc42c4f268b88d7d84bf789` |
