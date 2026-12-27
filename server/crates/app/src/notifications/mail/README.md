# 协作邮件与每日逾期提醒

## 怎样开启

部署前先按 [迁移手册](../../../../../migrations/README.md) 完成同一测试库的 0005 增量，核实 .81 的发件服务器配置能在新服务上解密。默认不启动邮件和逾期调度，也不在正常 HTTP 启动时自动迁移。旧版发件进程与新版调度器不可同时接管一个实例。

| 环境变量 | 控制范围 |
|---|---|
| `ASTERING_NOTIFICATION_MAIL_CAPTURE=1` | 在这个进程写入协作通知或显式提醒时，同一事务捕获邮件。仅捕获不投递 |
| `ASTERING_JOBS_NOTIFICATION_MAIL=1` | 启动 SMTP 消费者，并在此进程同时启用捕获。必须在站点设置或环境中启用发信 |
| `ASTERING_JOBS_REMINDERS=1` | 运行 0001 显式提醒和周期提醒。若分进程部署，该进程也需要开启捕获 |
| `ASTERING_JOBS_OVERDUE=1` | 运行本地日历逾期汇总。至少同时启用邮件提醒捕获或 Webhook 捕获 |
| `ASTERING_SERVICE_ENABLEEMAILREMINDERS` | 默认开启。关闭后阻止显式提醒邮件及逾期邮件，保留协作邮件和站内通知 |
| `ASTERING_DEFAULTSETTINGS_OVERDUE_TASKS_REMINDERS_TIME` | 沿用 .81，个人提醒时间为空时的服务默认值为 09:00 |
| `ASTERING_WEBHOOKS_CAPTURE=1` | 只捕获 Webhook。向外实际发送还需要独立的 `ASTERING_JOBS_WEBHOOKS=1` |
| `ASTERING_JOBS_MAIL=1` | 沿用独立的账户验证、找回密码、注销和安全提醒投递开关 |

仅在完成授权和备份、校验接收者清单、确认 SMTP 目的地与测试邮件后开启真正的投递。可以先单独开启捕获，清点队列和去重结果。正式转交时所有负责写入的进程需要采用同样的捕获选项。若误开消费者但 SMTP 未启用，记录将按停用策略跳过。

## 谁会收到

- 团队新增成员和子项目创建进入站内收件箱，分别发送给该成员、具有项目读取权限的上级订阅者。排除操作者。任务创建、评论、提及、指派、删除和显式提醒沿用同一站内事件记录。邮件不包含原始描述、富文本或评论正文。
- 发送前复核账号状态、待注销、邮箱摘要、任务的当前项目、任务是否存活、有效订阅、显式提及或团队成员关系。显式提醒另查提醒定义与个人邮件偏好。邮箱变更后的旧通知不会发给新的地址。
- 逾期汇总按个人时区、个人提醒时间和本地日期判断。截止时刻早于计划时刻、未完成、未删除、所在项目未归档且用户仍可读取时，收录分配给该用户、该用户创建或该用户有效订阅的任务。同一任务仅计一次。个人逾期开关与显式提醒开关相互独立。个人时区为空、为旧值 `Local` 或无法解析时，计划与投递均继承实例时区，保留原始偏好。非法的个人提醒时间仍只跳过该用户的当次逾期计划。
- 每日邮件只在原有任务 ID 范围内复核，即使在队列等待期间新增项目授权也不会扩大内容。邮件中按分配给我、我创建或关注的任务分组，最多展示最早到期的 200 项，保留进入任务和提醒设置的地址。单次每日计划和 Webhook 批次的读取上限为 10,000 项，超过的任务暂不进入该次投影。
- `task.overdue` 发送到用户自己的订阅与该任务所在项目、上级项目的订阅。`tasks.overdue` 聚合仅可进入个人订阅。重新投递前全量核对每个项目与任务，遇到被转移、已完成或失权的条目即拒绝整份旧聚合。批量投影不附带任务描述。个人关闭邮件不会改变已配置的 Webhook。
- 与 .81 相同，每日逾期汇总不写入收件箱，也不会重复触发 Bark 和 Android 提醒。新建任务或显式提醒共享原站内通知，Bark 和 Webhook 各自独立消费。

## 交付与故障边界

所有网络操作都在数据库事务结束后执行。日历游标每 15 秒检查一次，按分钟向前推进，可补偿最长 15 分钟中断。系统在夏令时重复时段取较早的一次，跳过的时刻向后查找同日首个有效分钟，最多查找 180 分钟。相同用户同一当地日最多一份收据，回拨游标或多个实例同时工作不会重新生成。多实例使用行锁和 `SKIP LOCKED` 避免重复取件。

SMTP 任务在外发前写入 `sending_at`。读取设置失败、连接、握手、EHLO 在提交正文之前失败，可退避重试，合计至多五次。SMTP 不支持端到端恰好一次，发送过程超时、响应丢失或进程崩溃后不自动重发，不应人工清空标记来重试。查收件服务器投递记录再决定是否需要重新通知。关闭授权只能阻止尚未发出的消息，无法收回已交给传输层的内容。

邮件发件箱引用原事件或任务编号，仅额外保存接收邮箱的 SHA-256 摘要。投递成功、失权、配置禁用或终止重试会移除待投递记录。邮件或逾期后台进程按小时回收超过 24 小时的发件记录和超过七天的逾期收据。仅捕获时应单独监控堆积，停止所有生产者并归档确认后才能回退。

```sql
SELECT count(*) FILTER (WHERE sending_at IS NULL) AS pending,
       count(*) FILTER (WHERE sending_at IS NOT NULL) AS in_flight_or_uncertain,
       min(trigger_at) AS oldest_utc FROM astering_notification_outbox;
SELECT count(*) FILTER (WHERE NOT processed) AS pending_days,
       count(*) FILTER (WHERE processed) AS receipts FROM astering_overdue_receipts;
SELECT through_at,swept_at FROM astering_overdue_state WHERE singleton;
```

## 可复验记录

```bash
cd server
cargo clippy --locked -p astering --no-deps --all-targets -- -D warnings
cargo test --locked -p astering --lib notifications::
cargo build --locked -p astering
cd ..
tools/rewrite/lab run python3 -Bu server/crates/app/src/notifications/mail/interop.py
```

脚本只允许在隔离网络使用合成的 identity 库，要求相关队列表尚未创建。测试仅使用进程内 127.0.0.1 伪 SMTP 与受限的 example.test 收件地址，Webhook 仅捕获。覆盖缺表与停用触发器、回退保护、两个消费者、继承订阅、撤权和邮箱变更、提交前失败与投递结果不确定、个人偏好、跨日、两次扫描、项目与个人 Webhook、邮件发出前完成任务及增量撤回。通知单测另覆盖纽约夏令时、加德满都 45 分钟偏移和跨年日期。尚未进行真实接收端、超大批量积压、72 小时稳定性和跨实例时钟漂移验收。

## 令牌到期与账号注销倒计时

`ASTERING_JOBS_ACCOUNT_WARNINGS=1` 启用 0006，默认关闭。必须同时设置 `ASTERING_NOTIFICATION_MAIL_CAPTURE=1` 或 `ASTERING_JOBS_NOTIFICATION_MAIL=1`，并确认站点 SMTP 启用。只有同时开启 `ASTERING_JOBS_NOTIFICATION_MAIL=1` 和 `ASTERING_JOBS_ACCOUNT_WARNINGS=1` 的消费者实际投递这两类邮件。扫描第一次在启动时运行，之后每小时一次。前两项设置均关闭时，单独开启警告任务会拒绝启动。

- 有效真人账号的 API 令牌距到期不超过七天和一天时分别提醒一次。扫描只取当下最紧迫的档位。旧版同人、同类型、同令牌的提醒视为已处理。新提醒的事件和收据同一事务提交。清空收件箱不会在下个整点产生重复邮件。通知只投影令牌名称、编号及创建和到期日期，不读凭据摘要、盐值、末尾字符或权限列表。
- 注销倒计时在剩余 72、48、24 小时范围内计算，每次间隔至少 24 小时，使用 .81 的最后提醒时间戳。邮件展示明确的本地时间及取消入口。该类通知不写入站内收件箱，取消注销、日期变化或账号已经到期都会阻止旧邮件发出。此开关不负责实际注销，实际清理仍由 `ASTERING_JOBS_ACCOUNT_EXPIRY` 控制。
- 收据表 `astering_account_warnings` 按人、令牌、提醒类型、截止时刻去重。已处理与投递结果不确定的记录保留至截止后七天。与普通通知采用同一传输层和重试策略。
- 用户凭据维护使用 `ASTERING_JOBS_AUTH_MAINTENANCE`。默认 `hourly` 从进程启动一小时后执行，显式 `1` 会在启动后立即执行第一次，之后每小时继续执行，`0` 停用。每小时每表清理至多 10,000 条，保留初次注册的确认凭据。授权检查独立于维护周期，过期凭据不会因清理延后而有效。

`tools/rewrite/lab run python3 -Bu server/crates/app/src/notifications/mail/warnings/interop.py` 在隔离 identity 库另建一次性空 schema，通过 7 组验证。覆盖多批维护、缺表与停用、故障回滚、并发扫描、.81 收据、注销撤销、令牌撤销、本地化日期、收件箱清空及反向迁移。只使用回环 SMTP。
