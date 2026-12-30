# 遗留时区对任务、日历和提醒的影响

2026-12-27。复验仅使用隔离网络中的合成 PostgreSQL 库、冻结的 Rust 服务和进程内回环 SMTP。账号时区和共享周期时区有不同的含义，恢复方式也不同。

## 兼容边界

- `users.timezone` 为空、为旧值 `Local` 或无法解析时，任务日期筛选、保存筛选器、日历、CalDAV、Android 通知快照、新建周期的默认值和通知邮件都按 `service.timezone` 计算。显式提交的非法 `filter_timezone` 和日历 `timezone` 继续分别返回 422 和 400。合法查询参数只改变本次计算。账号偏好保留原始值，NULL 和空字符串仍继承实例配置。
- `task_routines.timezone` 定义共享周期的日期和打卡身份。无法计算的旧配置保留在库内。任务列表仍展示该任务，不生成其周期对象，不投递该周期提醒。相对提醒沿用缺失时刻的 `0001-01-01T00:00:00Z` 占位值。单独读取周期、打卡和更新进度返回 422。其他任务的正常周期和绝对提醒仍可提交。持久化或读取数据库失败继续使整个事务失败。
- 有写权限的用户可对 `PATCH /api/v2/tasks/{task}/routine` 提交经确认的合法时区。更新前读取原始配置和修订号，校验新配置、相对提醒偏移及并发修订号。过时修订返回 409，其他项目的无权用户收到 403。修正时不重算历史打卡，不为已越过的提醒窗口自动补发。仅修改个人设置不能修正共享周期。
- [.81 的日历](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/calendar_tasks.go)、[显式提醒](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/task_reminder.go)和[每日逾期提醒](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/task_overdue_reminder.go)在个人时区为空时使用实例时区。非空名称交给 Go 的 `time.LoadLocation`，`Local` 取决于旧进程环境。无法解析时旧端可能提前退出整次提醒计算。Rust 将个人时区的继承范围扩展至无法解析的旧值，不承诺还原未知的旧主机时区。请由用户确认实际所需的时区，避免按拼写相似度改写旧数据。
- `Europe/Uzhhorod` 与 `Europe/Zaporizhzhia` 在旧目录中可见，两端都拒绝新写。此次用 SQL 模拟移入的历史偏好。合法别名 `Europe/Uzhgorod` 按原名计算。详情见[账号目录及双方读写结果](IDENTITY-CHECKS.md#时区差异与保留规则)。本轮只执行 Rust 服务，旧端行为的依据来自上述源码和此前的双向实验。

实现见[账号时间计算](../../server/crates/app/src/tasks.rs)、[CalDAV 选择](../../server/crates/app/src/dav/agenda.rs)、[通知快照](../../server/crates/app/src/client_notifications.rs)、[周期读取与投影](../../server/crates/app/src/tasks/routine.rs)、[周期修正](../../server/crates/app/src/tasks/routine/write.rs)、[提醒事务](../../server/crates/app/src/notifications/jobs.rs)与[每日计划](../../server/crates/app/src/notifications/mail/daily.rs)。计划查询保留原始时区作为账号匹配条件，计算和投递按同一有效时区复核。非法的个人提醒时间仍会跳过该用户的逾期计划。

## 隔离复验

[脚本](../../tools/rewrite/legacy_zones.py)核对实验网、容器和合成基线后，单独恢复一份随机临时库，加载 0001 和 0005。创建九个独立账号和项目，设置 `UTC`、`Europe/Uzhgorod`、`Asia/Shanghai`、NULL、空字符串、`Local`、两个旧目录拼法以及未知测试名。实例时区固定为 `Asia/Shanghai`，没有启用外部 SMTP、Webhook 消费或旧版定时器。退出后删除临时库和文件。

在已配置的隔离实验目录执行。第一条仅用于复现旧故障，显式开关限冻结的 gate60。正常验收使用第二条。

```bash
ASTERING_TEST_PROFILE=gate60 tools/rewrite/lab run python3 -Bu tools/rewrite/legacy_zones.py --reproduce-gate60
ASTERING_TEST_PROFILE=gate62 tools/rewrite/lab run python3 -Bu tools/rewrite/legacy_zones.py
```

- 每个账户建立三条不同截止时刻的任务，分别在 UTC 的 1 月 14 日 17 时、23 时和 1 月 15 日 17 时。读取 2026 年 1 月 15 日当地一天，预期上海命中前两条、乌日霍罗德命中后两条、UTC 仅命中最后一条。核对任务编号、日历 UTC 起点、保存筛选器的 HTTP 结果和 CalDAV 的 VTODO 内容。
- 第一次启动只入队，随后回拨两个调度游标重放同一窗口，最后启动专门的投递进程。SMTP 模拟器只接受当轮合成的 `@example.test` 地址。按收件人核对任务链接、有效时区和汇总与显式邮件的各自份数。
- 同一轮调度放入一条 `Local` 周期、一条合法 UTC 周期和另一个项目的绝对提醒。核对事务游标、收件箱任务编号、无效周期的单任务拒绝与修复、原历史打卡整行和进度表。仅在故障复现分支中，最后直接修正隔离库的错误时区，作为对照。

## 结果与证据

证据目录为 `/opt/astering/worklogs/a3`，日志同名的 `.exit` 文件记录退出码。gate60 的复现模式以观察到旧故障为成功条件。gate61 为中间版本，该轮脚本还没有检查 CalDAV。

| 冻结构建与日志 | 账号与筛选器 | 提醒、邮件和共享周期 |
| --- | --- | --- |
| `gate60-legacy-zones-2.log` | 4 个不支持的名称使日期及保存筛选器、快照和未配置周期的读取返回 422，日历 400，CalDAV 500。普通列表和合法显式时区仍正常 | 9 条站内提醒，只收到 5 封显式邮件和 5 封汇总。1 个错误周期使整个窗口停滞，合法周期与另一项目的绝对提醒均未送达。修正该行后原窗口的 3 条都送达 |
| `gate61-legacy-zones-1.log` | 9 个账号的任务、日历、快照和默认周期计算通过 | 站内、显式邮件、汇总各 9 份。错误周期单独隔离，另两条提醒各送达一次 |
| `gate62-legacy-zones-1.log` | 9 个账号均通过，新增保存筛选器的 HTTP 和 CalDAV 内容核对。所有原始偏好保持不变 | 站内、显式邮件、汇总各 9 份，重复扫窗未增加条目。错误周期无打卡和进度新增。合法修正后修订号从 3 变为 4，当前未完成，旧打卡整行未变 |

| 构建 | 可执行文件 SHA-256 |
| --- | --- |
| gate60 | `cee88710221f7d3a49d84d1df8814ce225742edd35e6364ab3b18a4bd39ca136` |
| gate61 | `4cd13eed76c5b726b94154c571d632aa4aacec4ada5b1f0b8946964cf76481a4` |
| gate62 | `87c47f5d9a00541a628e81748033214af5b974ea478cd1c68274fc60db08b2d1` |

本轮没有使用真实用户、外部邮件服务、手机或桌面日历客户端，也没有尝试还原旧服务器的时区环境。跨夏令时、时区数据库升级后的偏移差异和多实例故障恢复需要独立验证。

## 目录和计算后端的交集

在实验室逐名对照 PostgreSQL 18.7 的 598 个名称与 chrono-tz 0.10.4 的 597 个名称，差集仅有 `Factory`。数据库用零偏移解释这个占位值。Rust 计算账号日期或处理显式的日历查询时将它解释为 UTC，原始资料保持不变。其他未知偏好仍继承实例时区。共享周期不靠这个降级逻辑产生打卡。

`gate64` 运行当前脚本，加入存有 `Factory` 的第十个账号。实例采用上海时区，UTC 与站点时区的跨日任务分属不同日期。账号默认和显式查询、CalDAV 日期、例行任务默认时区、通知快照均命中预期。站内提醒、提醒邮件、逾期汇总各 10 条，重放后无重复。错误周期的隔离与修正通过，所有账号原值未发生改写。见本机 `zones64.log` 和退出码 0。
