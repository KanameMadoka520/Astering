# 邮件确认、找回密码与换邮箱

2026-12-27。对应 [SDK 迁移清单](PARITY.csv) 的 315、323、324、334–336。[recovery_contract.py](../../tools/rewrite/recovery_contract.py) 在一份新恢复的 .81 合成库上交替运行旧版和 Rust。两端都实际通过 HTTP 注册、收件、登录、申请找回和换邮箱。任一端签发，另一端消费，再回到签发端检查结果。每条交叉路径覆盖 v1 和 v2。

| SDK | v2 路由 | .81 v1 对应路由 | 脚本检查 |
| --- | --- | --- | --- |
| 315 | POST `/user/confirm` | 同路径同方法 | `fixture`、`registration_reset`、`email_flow`、`ownership`、`restart_and_race` |
| 323 | POST `/user/password/reset` | 同路径同方法 | `reset_flow`、`registration_reset`、`restart_and_race` |
| 324 | POST `/user/password/token` | 同路径同方法 | `request_reset`、`reset_flow`、`ownership`、`delivery_failures` |
| 334 | DELETE `/user/settings/email` | 无对应接口 | `ownership`、`registration_reset`、`restart_and_race`、`delivery_failures` |
| 335 | PUT `/user/settings/email` | POST `/user/settings/email` | `change_mail`、`email_flow`、`registration_reset`、`delivery_failures` |
| 336 | POST `/user/settings/email/resend` | 无对应接口 | `ownership`、`email_flow`、`restart_and_race` |

## 身份、邮件与副作用

- 初次注册需要确认，数据库状态为 1。通过本次注册确认邮件中的链接激活，重复确认返回 412 / 1010。也可以通过找回密码完成注册。此时旧端可能留下未消费的注册令牌。首次换邮箱应成功，旧注册链接不能确认新地址。
- 两端向同一合成账号各签发一封重置邮件。数据库中 `user_tokens` 的两条重置记录仅持有摘要。将重置链接用于确认或将确认链接用于重置均失败。成功重置只发一封密码变更通知，两条重置记录与两端会话均失效。两端使用原访问令牌和原刷新 Cookie 分别得到 401，使用新密码能登录。双进程专项还检查 Rust 会撤回登录过程中尚未消费的 OAuth 授权码。
- 停用账号申请找回、消费重置链接或确认换邮箱均为 412 / 1020，原记录不变。锁定账号确认换邮箱为 412 / 1040。邮件重置成功后能正常登录。仅在临时库内构造停用、锁定和身份类型变化。Rust 对两个同邮箱本地账号的找回请求返回 404 / 1005。发信后账号变为外部身份或机器人，Rust 不再签发链接，也不接受已有找回或换邮箱链接。
- 换邮箱成功申请后，旧地址仍是登录邮箱。新地址收到一封确认信，旧地址只收到含新地址的提醒，没有确认链接。v1 本人资料省略当前邮箱，v2 返回当前邮箱，两端均展示待确认字段。确认后原会话仍可读取资料，待确认字段消失。若申请后目标地址已被另一个账号占用，双方确认均返回 400 / 1002，两个账号的地址、密码、令牌与会话保持原样。
- 第二个账号不能替第一个账号重发或取消。无待确认项时均为 412 / 1035。取消删除确认记录，保留原邮箱及无关的找回记录。取消后原链接返回 412 / 1010。

## 输入和兼容边界

[邮件处理函数](../../server/crates/identity/src/recovery.rs)与[密码重置处理函数](../../server/crates/identity/src/credentials.rs)保留 v1 的扩展字段行为。v2 在校验密码或查询令牌之前拒绝未知字段。`bad_inputs` 分别发送空对象、空值、非法长度、类型错误、数组、附加字段、未签发令牌、错误密码、未登录和无待确认项请求。检查 HTTP 状态、关键业务码、账号与会话状态、令牌行版本及测试收件队列。

| 场景 | v1 | v2 |
| --- | --- | --- |
| 找回请求缺少邮箱或邮箱为 null | 400 / 1004 | 400 / 1004 |
| 邮箱格式错误 | 412 / 2002 | 422 / 2002 |
| 找回邮箱不存在 | 404 / 1005 | 404 / 1005 |
| 重置时没有新密码 | 400 / 1004 | 400 / 1004 |
| 新密码是空字符串 | 400 / 1004 | 422 |
| 新密码过短或超过 72 个 ASCII 字节 | 412 / 2002 | 422 |
| 合法新密码但未给出重置令牌 | 412 / 1008 | 412 / 1008 |
| 无效重置令牌或无效确认令牌 | 412 / 1009 或 1010 | 412 / 1009 或 1010 |
| 换邮箱时原密码错误 | 403 / 1011 | 403 / 1011 |
| 额外字段 | 忽略 | 422 |
| 数字替代字符串、顶层为数组 | 400 | 422 |

已确认的有意差异与限制如下。

- .81 的超长密码校验及部分 v2 未知字段错误会把提交值写入错误体。Rust 返回固定错误，不回显密码、令牌或对应摘要。v1 非法类型的部分 .81 公开接口没有业务码，Rust 使用 2004。测试以 HTTP 状态核对这些类型错误。
- .81 确认换邮箱后保留发给旧邮箱的密码找回记录。Rust 在同一事务撤销旧邮箱的找回记录。初次注册的确认链接与换邮箱共用记录类型，但过期规则不同。测试将临时记录回拨 25 小时，Rust 接受首次注册激活，拒绝过期的换邮箱及密码找回链接。查阅旧端[重置处理](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/user/user_password_reset.go)和[令牌清理](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/user/token.go)可见，旧端的密码找回依赖清理任务。Rust 在消费时主动复核 24 小时上限。
- .81 实验进程使用本地冷却。Rust 在用户行锁内检查仍有待确认地址的近期确认记录。重启后和两个 Rust 进程同时重发仍遵守 60 秒间隔。取消删除确认记录后，原进程继续保留本地冷却。取消后跨进程或跨重启不保留该本地记录。未增加表、列或 Redis 依赖。

## 并发、回滚与投递

`restart_and_race` 先让签发进程退出，再由两个全新的 Rust 进程共用临时库，各用独立回环 SMTP。每组请求从同一屏障同时出发。首次注册确认、换邮箱确认、重置分别只有一个 200，另一端收到对应无效令牌错误。重启后立即重发为 429 / 1036。在临时库把确认记录回拨 61 秒后，两进程重发只有一个 200 和一封新邮件，另一个为 429 / 1036。旧确认链接无效，旧端可读最终状态。检查数据库死锁计数为零。

`delivery_failures` 分开验证提交前的失败和提交后的投递失败。

1. 让一个测试 SMTP 会话停在 DATA 阶段，再向容量为二的队列加入一封邮件。此时换邮箱缺少同时预订两封邮件的位置，返回 503。账号、待确认项和令牌不变。
2. 在私有库内分别以插入前触发器和延迟约束触发器模拟写入失败及提交失败。两次请求均返回 500，没有投递残缺的换邮箱通知。移除触发器后，同一账号可以立即申请。成功申请后再取消，同一进程立即重新申请仍为 429 / 1036。
3. 注册事务提交后，回环 SMTP 对 DATA 返回 550。HTTP 的注册成功表示账号和确认记录已提交，账号仍处于未激活状态。随后另一封测试邮件可以正常投递。未验证进程突然终止时的在途邮件、自动重投、第三方送达率或外部网络。

## 隔离与复验

仅在预先配置的本机隔离实验室运行。复用 [私有库恢复](../../tools/rewrite/restore.py)、[合成用户及登录](../../tools/rewrite/identity_contract.py)、[临时 Rust 实例](../../tools/rewrite/traffic_http.py) 和 [并发屏障](../../tools/rewrite/record_contention.py)。既有 [邮件交互](../../tools/rewrite/mail_http.py) 与 [队列压力](../../tools/rewrite/mail_queue.py) 覆盖基础流程。这里需要两个版本独立的动态收件地址和可控的 SMTP 应答，所以测试用标准库临时收件端。

旧端以 `compose run --rm --pull never --no-deps` 新建，附加临时库专用标签。校验实验室项目和本次库标签后，单独线程只在这个新容器的回环命名空间创建监听套接字，随即恢复。Rust 实例的监听和邮件地址都是本机回环。只保留进程内的合成消息，不打印请求体、凭据、收件内容或响应体。需要 Linux 下支持 `os.setns` 的实验室 Python 及建立临时回环监听的权限。

```bash
ASTERING_TEST_PROFILE=gate78 tools/rewrite/lab run python3 -Bu tools/rewrite/recovery_contract.py
```

本机证据位于 `/opt/astering/worklogs/a3`。相同文件名的 `.exit` 标记进程退出码。

| 文件 | 复验内容 |
| --- | --- |
| `gate73-recovery-1.log`、`gate73-recovery-2.log` | .81 与早期候选的错误码、邮件和旧地址找回行为校准 |
| `gate76-recovery-2.log` | 第一轮 15 组跨版本、重启、双进程和 SMTP 测试通过 |
| `gate76-recovery-3.log` | 复现注册后直接重置、延迟提交回滚两种错误冷却 |
| `gate76-recovery-6.log`、`gate76-recovery-7.log` | 验证旧端错误响应中存在提交内容，Rust 侧脱敏及反向读写 |
| `gate78-build.log`、`gate78-recovery-fmt.log`、`gate78-recovery-1.log` | 构建、身份模块格式检查及完整 HTTP 脚本退出码均为 0。19 组通过，包括两种错误冷却的复测 |

`gate78` 二进制 SHA-256 为 `0e1286138d84e76b87a7f60990173eeef176ad2975cbe3817285bbd7576fdebb`，脚本 SHA-256 为 `e473b05da02b98db4e062ba70e02bdc27955da9162081c57dfe97549b90cba24`。
