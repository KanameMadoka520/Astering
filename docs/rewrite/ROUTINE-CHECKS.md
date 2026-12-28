# 例行打卡与重复任务归位 / Routines and repeat destinations

2026-12-28 在独立合成环境验证 SDK-272 到 SDK-280。每轮从 `reference` 的只读转储恢复随机临时库。.81 先写入，两个手动启动的 Rust 进程共用该库并测试竞争，最后只启动 .81 回读并切换配置。触发器仅作用于临时库内的一条测试任务，退出时清除临时库。

On 2026-12-28 the local lab exercised SDK-272 through SDK-280. Each run restored a read-only synthetic reference dump into a fresh database. The .81 service wrote the initial records. Two Rust processes then shared that clone for concurrency tests. Finally .81 reopened both generations’ records and changed the active configuration. Failure triggers targeted a single synthetic task in the disposable database.

## 实测 / Observations

| SDK | 校验 | Checks |
| --- | --- | --- |
| 272–274 | 项目与私人筛选看板、读写者、跨项目视图、完成列、条件修改、重复完成归位 | Project and private filter boards, grants, foreign views, done buckets, compare-and-set and return on repeat |
| 275–277 | 配置回传、局部暂停、日周月切换、重置时刻、时区、修订竞争 | Full configuration echo, partial pause, daily, weekly and monthly anchors, zones and conflicting revisions |
| 278 | 同期重复与并发打卡、撤销、共享链接身份 | Duplicate and concurrent completion, undo and link attribution |
| 279 | 月份边界、历史作者、达标总数和连续周期 | Month boundaries, original author, totals and streaks |
| 280 | 部分进度、首次达标者、最高安全整数和迟交冲突 | Partial progress, first completer, maximum safe integer and stale writes |

- 在早期候选中，携带额外 `user_id` 的打卡、进度和归位请求可能写入数据。.81 返回 422。修复后这些请求、位置数组、错误周期与无效目标均检查拒绝后的任务、提醒、桶、配置和两类历史记录行版本。配置和归位 PUT 可回传只读字段，实际标识取自路径，进度和作者取自存储。
- Earlier candidates could write a check-in, progress or repeat policy even when a command included an extra `user_id`. The .81 service returned 422. Rejected requests now include extra fields, positional arrays, stale periods and invalid destinations. Tests compare row versions for the task, reminders, bucket placement, configuration and both history tables. Full replacements accept response metadata while taking IDs from the path and progress and authorship from storage.

- .81 的周期标识使用 Go 的带引号字符串。旧候选对部分不可见字符和私用区字符的转义与其不同，原有进度会显示为零。专项用 13 种单位在两个版本分别写入，逐项切回原单位后核对周期标识、数量和原打卡人。另测 UTC+14 的周一锚点、纽约时区的 31 日月末截断，以及闰年 1 月 31 日重复到 2 月 29 日后的归位与提前十分钟提醒。
- The .81 period key uses Go string quoting. Differing escapes for private-use and invisible characters could make existing progress appear empty. Each generation wrote 13 unit variants. Selecting each unit again recovered the original key, amount and author. Calendar checks also cover a Monday reset in UTC+14, New York month-end clamping and a repeating January 31 task moving to February 29 with its ten-minute reminder.

- 例行端点此前将有效项目链接视作未登录。现复用项目级鉴权。只读链接可查配置与历史，可写链接以负数分享身份打卡，原作者在撤销后仍可追溯。链接不能查看父项目任务或个人筛选看板。按操作授权的 API 令牌分别测试只读、可写和撤销。两端各六个操作在事务提交时被延迟触发器拒绝，数据库行版本保持不变。双 Rust 进程竞争配置修订和归位比较条件均只有一个成功，同时打卡只保留一条达标记录。
- Routine endpoints previously rejected valid project links at authentication. They now reuse project authorization. Read-only links can inspect configuration and history. Writable links record the negative share ID, retained after revocation. Links cannot access parent tasks or private filter boards. Scoped API tokens were tested with read-only, writable and revoked grants. Deferred triggers rejected six writes at commit in each generation without changing row versions. Two Rust workers competing on a revision or a conditional repeat policy produced one winner. Concurrent check-ins recorded one completion.

## 复验 / Reproduction

在已初始化的隔离实验环境从仓库根执行。Run from the repository root in an initialized isolated lab.

```sh
export ASTERING_TEST_PROFILE=gate97
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/routine_contract.py
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/routine_http.py
```

两轮专项各通过 18 组。第二轮将重置时刻移离测试当时的周期边界。原有往返脚本也通过。日志位于仓库外的 `worklogs/a3/routine-compat/{gate97-1,gate97-2,http97}.log`。第二轮脚本 SHA-256 为 `f7dbe9d22a8e3eb5aa72915bbfb09d139341c893f9ee03c8e63437b653f50455`。

Both passes completed 18 groups each. The second pass placed reset times away from the test window. The existing round-trip script passed too. Logs and the final script digest are listed above. The gate97 binary SHA-256 was `9508a3ca55d27908ddb13f6bcb1ecaf7dff3b8fe80110554ae2a61b88179c480`.

## 边界 / Limits

.81 对已撤销的项目链接返回 401，Rust 复用链接鉴权返回 400。JSON Patch 的旧值测试失败时 .81 返回 422，Rust 返回 409。均未写入。只读字段仅允许作为 PUT 回显，Rust 的局部补丁显式拒绝修改。共享周期不接受主机相关的 `Local`，详见[旧时区处理](LEGACY-ZONES.md)。未覆盖所有 Unicode 版本差异、时区规则、外部推送、真实设备和长期高并发。

Revoked project links returned 401 on .81 and 400 through the Rust link validator. A failed JSON Patch test returned 422 on .81 and 409 on Rust. Both rejected the writes. Rust accepts read-only metadata on PUT and rejects edits to it in partial patches. Shared schedules reject the host-dependent `Local` timezone as explained in [legacy zone handling](LEGACY-ZONES.md). Coverage excludes exhaustive Unicode and time-zone version differences, external delivery, physical devices and sustained high concurrency.
