# 账户与会话迁移记录

2026-12-27，隔离环境。旧端为 v2.7.1-aster.81，使用 PostgreSQL 18.7。以下结论只涉及合成普通本地账户，不能据此开放生产注册、接入真实 SMTP、替换线上认证或宣布迁移验收完成。

## 已接入的路由

对照 [迁移清单](PARITY.csv) 的 23 项 v2 调用，入口为 [astering-identity](../../server/crates/identity/src/lib.rs) 的 `Identity::router()`。旧路径使用单独的 `v1_router()`。下表区分已实现分支与仍缺的行为。

| SDK | 实现 | 验证和已知差异 |
|---|---|---|
| 107、108、297、298、364 | [本地登录](../../server/crates/identity/src/local.rs)、[令牌](../../server/crates/identity/src/token.rs)、[刷新与退出](../../server/crates/identity/src/sessions.rs) | 旧 bcrypt、HS256、有效真人 SID 与两条刷新 Cookie 双向验证。v1 保留 `/user/logout` 和 POST `/token/test` 的 418。未实现外部登录、OIDC 退出、API 密钥及分享令牌 |
| 302、331、337 | [账户和设置](../../server/crates/identity/src/profile.rs) | v2 返回当前用户自己的邮箱，v1 继续隐藏。与 .81 比对用户、常规设置和头像来源。缺少外部提供商显示名及部分运行时设置 |
| 303 至 307、328、329 | [设备账户](../../server/crates/identity/src/accounts.rs)、会话管理 | 记住、切换、替换、移除和清空，设备上限 5 个；跨账户删除、禁用、旧 SID、同源与凭据轮换测试。待联动 WebSocket 撤权和过期清理 |
| 219 | [注册与初始项目](../../server/crates/identity/src/registration.rs) | 默认关闭。显式启用后在同一事务生成本地普通账户、Inbox、项目祖先与计数器、个人筛选、8 个视图和 6 个桶。旧端能使用新密码登录、读取项目。未启用授权邀请分支，携带邀请令牌时返回 2005。仍需对照非默认注册模板、用户名验证、用户数限制及事件 |
| 315、322 至 324、334 至 336 | [改密与撤销](../../server/crates/identity/src/credentials.rs)、[确认与恢复](../../server/crates/identity/src/recovery.rs) | 旧账户可改密和更新邮箱。并发单次消费、禁用状态、原邮箱令牌失效、全设备撤销、二次认证限流和发信冷却。确认和重置使用独立内存收件队列验证，真实 SMTP 尚未接入 |

## 安全与配置

- `Identity::authenticate` 校验令牌类型、签名、时间和数据库中的账户与会话关系，不以 JWT 中的管理员字段作授权。调用方写入前使用 `begin_authorized`，或在自己的事务内先调用 `Principal::revalidate`，再检查资源权限。不跨外部模型、文件传输或网络请求持有事务。
- 有设备时先锁设备，随后按账户、会话顺序获得锁。bcrypt 在数据库事务外执行，最多两个并行计算。改密重新验证当前密码摘要与会话后才写入。注销与改密会删除对应会话。失效的设备关联无法再登录。
- `app/src/config.rs` 读取 `ASTERING_` 前缀，兼容 `VIKUNJA_`。旧环境应保留相同的服务密钥、公开地址、时区和期限。对应项为 `SERVICE_JWTTTLSHORT`、`SERVICE_JWTTTL`、`SERVICE_JWTTTLLONG`、`SERVICE_BCRYPTROUNDS`、`RATELIMIT_NOAUTHLIMIT`、`RATELIMIT_TOKENREFRESHLIMIT`、`AUTH_LOCAL_ENABLED`、`SERVICE_ENABLEREGISTRATION`。公开注册缺省关闭。v2 的 schema 地址取自配置的公开地址，忽略外部 Host。
- 设置 `MAILER_ENABLED` 或发现原有的加密 SMTP 设置文件时，需通过 `IdentityConfig::enable_account_mail` 接入可信队列。无接收方或队列满时，需要投递的变更返回 503 并回滚。邮件接口预留容量，在数据库提交后释放通知。测试未发外部邮件。运行时加密配置、持久队列、投递重试和双语模板仍待统一邮件模块。明确关闭邮件时，重置请求沿用旧端的响应和摘要写入行为，不产生外发邮件。
- 与 .81 的有意差异包括校验错误不回显请求体内密码，拒绝重复敏感 Cookie 和重复 Authorization，在消费时核对重置令牌 24 小时期限，改密及邮箱变更作废旧重置链接。登录与二次认证限流、TOTP 重放记录和邮箱冷却暂为进程内状态。尚未验证多实例同步、可信反向代理地址、长连接撤销、会话清理、管理操作和 Android 真机。

## 本机复跑

从仓库根执行。只使用 `tools/rewrite/lab` 创建的隔离网络与合成数据库。若已启动实验环境，沿用同一 `ASTERING_LAB_DIR`。仅首次初始化时执行一次建库命令。互操作脚本每次在专用测试库留下两名随机合成用户供复核，不覆盖已有数据。Rust 集成测试在新 schema 运行并在成功后清理。

```bash
export CARGO_BUILD_JOBS=2
tools/rewrite/lab up
# 仅首次，已有 identity 库时跳过
tools/rewrite/lab run docker compose -f tools/rewrite/compose.yml exec -T db createdb -U lab identity

(cd server && nice -n 10 cargo build --locked -p astering)
tools/rewrite/lab run python3 -B server/crates/identity/tests/interop.py
tools/rewrite/lab run bash -ec '
  export DATABASE_URL="${DATABASE_URL%/*}/identity"
  cd server
  nice -n 10 cargo test --locked -p astering-identity -- --include-ignored --test-threads=1
'
(cd server && nice -n 10 cargo clippy --locked -p astering-identity --all-targets -- -D warnings)
```

[互操作脚本](../../server/crates/identity/tests/interop.py) 需要 Python requests 和 Linux Docker Compose。它检查内部网络、专用数据库与临时地址，启动未映射端口的 .81 容器，以及仅绑定随机本地回环端口、使用临时文件目录的新服务。两端共用合成密钥和专用库。脚本结束会终止临时进程和容器。跨服务失效测试核对数据库和刷新路径，不能保证旧端已缓存的访问令牌在旧进程内即时失效。

## 阶段证据

- [数据库和 HTTP 测试](../../server/crates/identity/tests/identity.rs) 与限速单元测试合计 9 项通过。含并发登录凭据轮换、失权复查、二次认证、注册事务、密码恢复、邮箱切换和设备管理。
- 双向 HTTP 检查共 6 组通过。覆盖旧密码与双方 JWT、双路径刷新与拒绝重用、双向设备切换、登出对侧失效、新端注册后旧端读取 Inbox、新端改密与改邮箱后旧端登录。
- `cargo clippy -p astering-identity --all-targets -- -D warnings` 通过。当前清单应保留部分验证状态，待缺口补齐再晋级。
