# 登录、会话退出与令牌续期

2026-12-27。对应 [SDK 迁移清单](PARITY.csv) 的 063、107、108、150、151、363。[handshake_contract.py](../../tools/rewrite/handshake_contract.py) 在临时合成库上同时运行 .81 与 Rust，用对端验证凭据、执行退出、检查已发凭据是否失效。所有下列接口均为 POST。

| SDK | v2 路径 | v1 路径 | 新增脚本检查 |
| --- | --- | --- | --- |
| 063 | `/auth/openid/{provider}/callback` | 相同 | `openid` |
| 107 | `/login` | 相同 | `browser`、`transactions` |
| 108 | `/logout` | `/user/logout` | `browser`、`oauth`、`shares`、`transactions`、`openid` |
| 150 | `/oauth/authorize` | 相同 | `oauth`、`shares`、`transactions` |
| 151 | `/oauth/token` | 相同 | `oauth`、`transactions` |
| 363 | `/user/token` | 相同 | `shares` |

## 本地登录与退出

[登录入口](../../server/crates/identity/src/local.rs)保留用户名和邮箱两种凭据。测试先从对端创建一条独立会话，再用邮箱与长会话选项登录。读取对端的本人资料，检查数据库中的长会话标志。登录只在响应体返回访问令牌，两条 HttpOnly Cookie 对应两个版本的刷新路径。用对端的[退出接口](../../server/crates/identity/src/sessions.rs)退出后，两个路径的 Cookie 均清除，原访问令牌及刷新凭据失效。重复退出返回 401，先前独立创建的会话仍可读取本人资料。

| 输入或账号状态 | 两端结果 |
| --- | --- |
| 用户名或密码缺失、为 null | 400 / 1004 |
| 错误密码 | 403 / 1011 |
| 待确认、停用、锁定 | 412 / 1012、1020、1040 |
| 布尔值或字符串类型错误、顶层数组 | v1 返回 400，v2 返回 422 |
| 合法字段与扩展属性同时提交 | v1 忽略扩展，v2 拒绝未知属性，允许 `$schema` 元数据 |

[输入解析](../../server/crates/identity/src/handshake.rs)保留具名字段和重复凭据检查，对指定基本类型按 .81 解码缺省和 null。未提供动态码不绕过二步验证。失败不建立会话。登录频率限制由[流量测试](../../tools/rewrite/traffic_http.py)单独核对，连续登录样本提高了两端临时实例的认证与刷新限额。

**错误正文差异**　给 v2 登录请求同时提交合成用户名、密码和未知属性时，.81 的 422 响应包含提交的密码。Rust 拒绝相同输入并且不回显密码。脚本只在内存中比较，不输出请求正文或密码。回退到 .81 时仍应避免记录这类错误响应。

**跨进程退出边界**　[.81 会话缓存](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/user/session_auth_cache.go)保留成功校验 30 秒。先用原生会话读取 .81 本人资料，再在 Rust 退出。即使 Rust 已删除 SID，旧进程仍可能在缓存期内接受该访问令牌。脚本区分已缓存的旧端资料读取、直接复查数据库的 Rust 请求及原生刷新，单独记录旧端命中次数，并在超过有效期后再次读取。切换时不应让仍有此类缓存的旧进程继续接收请求。此项不能证明所有旧端路由即时失效。

## 分享与真人会话的边界

- [分享续期](../../server/crates/identity/src/link.rs)只接受有效的项目分享身份。匿名请求返回 401，真人会话返回 400。先在一端换取分享令牌，再在临时库将权限从编辑调整为只读，在对端续期。两端都按只读权限提供项目，拒绝新建任务。分享身份申请原生授权返回 403 / 1023。
- 分享退出不对应真人 SID。.81 会额外发送两条清除 Cookie 的指令。Rust 对仍有效的分享返回 200，保留浏览器现有账号的 Cookie，不选择任何身份提供商的退出地址。测试显式附带真人刷新 Cookie，检查没有覆盖指令，并通过对端的正常刷新验证数据库会话。
- 删除分享后 v1 续期为 404 / 3006。.81 v2 返回 401。Rust v2 保留 400 / 13003，用于识别已撤销的分享。[新版会话处理](../../web/src/core/session.ts)的 `keepGuestAlive` 对 400、401、403、404 都终止访客续期。普通请求收到 13003 时也会关闭访客会话。不会使用真人 Cookie 代替分享凭据。

## 原生 OAuth 与数据库事务

[原生授权](../../server/crates/identity/src/oauth.rs)使用合成客户端、本地生成的 S256 验证器和应用回调字符串。脚本不实际打开回调地址。两个版本各自走一次授权、对端 JSON 兑换、表单刷新和会话退出。验证授权码不能重用，刷新必须提交正文中的凭据，无正文凭据时即使携带有效浏览器 Cookie 也会被拒绝。成功响应没有 Cookie。退出原生会话后原访问令牌、已轮换的刷新令牌均不可再用，原浏览器会话仍能刷新。

1. 在私有库中创建仅对会话表生效的延迟约束触发器。模拟创建登录会话、兑换原生授权码及退出会话在提交阶段失败。检查响应无新凭据或清除指令、原 SID 在旧端可用、原授权码仍在。撤销触发器后再使用同一授权码。
2. 两个 Rust 进程同时通过 v1 和 v2 兑换同一授权码。仅一方成功，另一方返回 400。再同时轮换同一原生刷新令牌，仅一方成功，另一方返回 401。用 .81 读取成功方的本人资料。
3. 连续三轮 v1 退出和 v2 轮换并发。如果刷新先完成，在退出后也不能继续使用该次返回的新凭据。核对另一条原生会话仍有效，并检查临时库死锁计数。

**兼容边界**　.81 允许空客户端编号申请授权码，v2 空对象还可能返回 500。Rust 要求有效客户端编号，空编号返回 400 / 17001，并拒绝格式错误、重复敏感字段的表单。保留回调白名单、S256 和一次性绑定。对正式会话不放宽身份或权限复核。

## 私有 OpenID 和退出提示

复用[旧端容器](../../tools/rewrite/oidc_legacy.py)与[受控 TLS 发行方](../../tools/rewrite/oidc_tls.py)。只在隔离网络启动测试进程和临时证书，两个服务都通过 HTTPS 使用同一合成发行方。[回调](../../server/crates/identity/src/openid.rs)按配置决定提供商和回调地址，兼容 `scope` 字符串，不能凭该值取得额外权限。v1 无效类型返回 400 / 15001，v2 无效类型或未知属性返回 422。无效请求不向发行方交换凭据，不建立会话。

登录成功后由对端退出，分别检查退出端点、客户端编号、本站回跳地址和该次会话的身份令牌提示。没有跟随退出地址。脚本仅在内存核对这些字段，不记录提示或凭据。旧端不认识 v2 的 `nonce`。Rust 保留新版浏览器使用的随机数校验。未配置的提供商在本机旧端返回 500，Rust 使用 400 / 15001 并拒绝登录。

## 既有证据和未验范围

- `oauth-interop.log` 对应[原生授权互操作](../../server/crates/identity/tests/oauth/interop.py)，包含错配客户端、回调、验证器和过期授权码，四并发兑换、表单边界、API 令牌限制。
- `tls-57-traffic_http.log` 对应双副本 Redis 共享限额和断连场景。[身份专项](IDENTITY-CHECKS.md)另覆盖二步验证、设备会话与密码复核。[链接凭据专项](../../server/crates/app/src/tokens/interop.py)覆盖 API 令牌不能续期分享。
- `oidc-tls2-oidc_browser.log` 对应[三引擎浏览器验证](../../tools/rewrite/oidc_browser.py)，另见[发行方及头像专项](IDENTITY.md#openid-双向迁移验证)。上述既有日志来自先前构建。此次检查未访问第三方账号、真实原生客户端、正式代理或移动设备，也未验证弱网及长时重连。

## 本次隔离复跑

在已准备的[本机实验室](../../tools/rewrite/lab)运行。脚本新建独立临时库、短期服务和本地测试发行方，结束后清理。使用的 `gate87` 构建和脚本 SHA-256 如下。

```bash
ASTERING_TEST_PROFILE=gate87 tools/rewrite/lab run python3 -Bu tools/rewrite/handshake_contract.py
```

| 文件 | SHA-256 |
| --- | --- |
| `server/target/gate87/astering` | `1c0b42eb1f5c1edec70762919dcb3608d831b9ebaf24409146d8a1168987dde7` |
| `tools/rewrite/handshake_contract.py` | `a9f62c79c2e3a67b773df8fde83f0ac5a7e620533091d8edddb77fb66759129e` |

本机记录位于 `/opt/astering/worklogs/a3`。`gate84-handshake-1.log`、`gate84-handshake-2.log`、`gate85-handshake-1.log` 及 `gate85-handshake-2.log` 用于校准输入类型、拒绝状态及回调行为。第一轮 OpenID 校准触发临时实例限流，第二轮只检查 v2，最终脚本在原限额内完成。`gate87-handshake-1.log` 和 `gate87-handshake-2.log` 分别暴露 .81 旧错误正文及旧进程缓存差异。最终 `gate87-handshake-3.log` 通过 11 组，退出码为 0。两次已预热的旧端资料读取在注销会话后暂时仍为 200，自观测到命中后等待至少 31 秒，两次均返回 401。双进程竞态后死锁数为 0。
