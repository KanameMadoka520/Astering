# 自动化执行与账户边界 / Automation execution and account access

本专项覆盖 `PARITY.csv` 中 SDK-015 至 SDK-022。它与 [调度器验收](AUTOMATIONS.md) 互补。合成用户、私有文件目录和回环 Rust 进程均只用于本次运行。.81 与 Rust 分阶段打开同一份加密文件。两个并行的 Rust 进程都禁用时钟，手动运行必须争得唯一租约。

These checks cover SDK-015 through SDK-022 alongside the [scheduler checks](AUTOMATIONS.md). Each run restores a synthetic reference dump into a new temporary database and uses a private file tree. The .81 service and Rust open the same encrypted records in separate phases. Both concurrent Rust processes have their clocks disabled and compete for one manual scheduler lease.

## 复验 / Reproduction

在已初始化的隔离实验环境、仓库根目录运行以下命令。用当前候选编译档名替换 `gate92`。脚本要求使用真实的 Linux 文件锁。它只在临时库内安装故障触发器，退出时丢弃该库。

Run from the repository root in an initialized isolated lab. Replace `gate92` with the candidate build profile. The test observes Linux file locks, installs fault triggers only in its own clone, then drops the clone on exit.

```sh
export ASTERING_TEST_PROFILE=gate92
nice -n 15 tools/rewrite/lab run python3 -Bu tools/rewrite/automation_contract.py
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
