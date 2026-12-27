# 账户与会话迁移记录

2026-12-27，隔离环境。旧端为 v2.7.1-aster.81，使用 PostgreSQL 18.7。以下结论涉及合成本地、机器人与外部身份，不能据此开放生产注册、接入真实 SMTP、替换线上认证或宣布迁移验收完成。

## 已接入的路由

对照 [迁移清单](PARITY.csv) 的 38 项 v2 调用，入口为 [astering-identity](../../server/crates/identity/src/lib.rs) 的 `Identity::router()`。旧路径使用单独的 `v1_router()`。下表区分已实现分支与仍缺的行为。

| SDK | 实现 | 验证和已知差异 |
|---|---|---|
| 107、108、297、298、364 | [本地登录](../../server/crates/identity/src/local.rs)、[令牌](../../server/crates/identity/src/token.rs)、[刷新与退出](../../server/crates/identity/src/sessions.rs) | 旧 bcrypt、HS256、有效真人 SID 与两条刷新 Cookie 双向验证。v1 保留 `/user/logout` 和 POST `/token/test` 的 418。另有 LDAP、OIDC 登录和退出、普通 API 令牌及链接凭据校验。仅限通知的安装令牌不允许身份探测 |
| 302、331、337 | [账户和设置](../../server/crates/identity/src/profile.rs) | v2 返回当前用户自己的邮箱，v1 继续隐藏。与 .81 比对用户、常规设置和头像来源。支持外部提供商显示名和独立的 `other.user` 授权，细节见下文 |
| 303 至 307、328、329 | [设备账户](../../server/crates/identity/src/accounts.rs)、会话管理 | 记住、切换、替换、移除和清空，设备上限 5 个；跨账户删除、禁用、旧 SID、同源与凭据轮换测试。按小时分批清理已过期会话和失效设备关联，已联动[WebSocket 撤权](../../server/crates/app/src/realtime/README.md)，长时重连待验 |
| 332、333、338、339、362 | [个人偏好](../../server/crates/identity/src/profile/preferences.rs) | v2 常规设置和头像来源支持替换与部分更新，v1 保留 POST。按用户加锁合并嵌套 JSON，数组替换，null 移除键。允许覆盖过期默认项目，切换默认项目时重新校验可写和归档状态。时区采用 PostgreSQL 时区目录，完整名称差异和头像缓存联动待验 |
| 001 至 003、007、100 | [邀请链接](../../server/crates/identity/src/invites.rs) | 仅验证 .81 未授权基线与独立存储事务，已接入[官方许可协议](../../server/crates/app/src/time_entries/README.md)，没有真实授权测试结果 |
| 219 | [注册与初始项目](../../server/crates/identity/src/registration.rs) | 默认关闭。显式启用后在同一事务生成本地普通账户、Inbox、项目祖先与计数器、个人筛选、8 个视图和 6 个桶。旧端能使用新密码登录、读取项目。未启用授权邀请分支，携带邀请令牌时返回 2005。仍需对照非默认注册模板、用户名验证、用户数限制及事件 |
| 315、322 至 324、334 至 336 | [改密与撤销](../../server/crates/identity/src/credentials.rs)、[确认与恢复](../../server/crates/identity/src/recovery.rs) | 旧账户可改密和更新邮箱。并发单次消费、禁用状态、原邮箱令牌失效、全设备撤销、二次认证限流和发信冷却。确认和重置使用独立内存收件队列验证，另有[受控 SMTP 传输](../../server/crates/app/src/system/README.md)，只使用回环测试 |
| 347 至 351 | [TOTP 二步验证](../../server/crates/identity/src/mfa.rs) | 旧端可读取新端登记草稿并生成二维码。已使用 JPEG 解码器和独立二维码读取器核实 300×300 图像，确认启用后隐藏密钥并撤销全部 SID，禁止复用动态码。跨进程需要 0007。仍须实测手机扫码 |

## 安全与配置

- `SERVICE_ENABLETOTP` 默认开启。关闭时隐藏设置入口，保留已经启用的二步验证登录保护。连续 10 次错误动态码会锁定账户并撤销有效会话。发信失败不能绕过锁定。
- [清理任务](../../server/crates/identity/src/cleanup.rs) 在应用启动一小时后首次运行，按表每批至多 1,000 行，每小时至多 10 批，跳过锁定记录。只清理短期或长期失效会话、过期设备、无效关联，以及超过 24 小时的找回凭据、删除确认和待改邮箱令牌。保留注册确认及 CalDAV 凭据。连接池关闭时自动停止。
- `Identity::authenticate` 校验令牌类型、签名、时间和数据库中的账户与会话关系，不以 JWT 中的管理员字段作授权。调用方写入前使用 `begin_authorized`，或在自己的事务内先调用 `Principal::revalidate`，再检查资源权限。不跨外部模型、文件传输或网络请求持有事务。
- 有设备时先锁设备，随后按账户、会话顺序获得锁。bcrypt 在数据库事务外执行，最多两个并行计算。改密重新验证当前密码摘要与会话后才写入。注销与改密会删除对应会话。失效的设备关联无法再登录。
- `app/src/config.rs` 读取 `ASTERING_` 前缀，兼容 `VIKUNJA_`。旧环境应保留相同的服务密钥、公开地址、时区和期限。对应项为 `SERVICE_JWTTTLSHORT`、`SERVICE_JWTTTL`、`SERVICE_JWTTTLLONG`、`SERVICE_BCRYPTROUNDS`、`RATELIMIT_NOAUTHLIMIT`、`RATELIMIT_TOKENREFRESHLIMIT`、`AUTH_LOCAL_ENABLED`、`SERVICE_ENABLEREGISTRATION`。公开注册缺省关闭。v2 的 schema 地址取自配置的公开地址，忽略外部 Host。
- 设置 `MAILER_ENABLED` 或发现原有的加密 SMTP 设置文件时，需通过 `IdentityConfig::enable_account_mail` 接入可信队列。无接收方或队列满时，需要投递的变更返回 503 并回滚。邮件接口预留容量，在数据库提交后释放通知。测试未发外部邮件。运行时加密配置已接入。账户邮件使用进程内队列，协作通知另有[数据库队列](../../server/crates/app/src/notifications/mail/README.md)。明确关闭邮件时，重置请求沿用旧端的响应和摘要写入行为，不产生外发邮件。
- 与 .81 的有意差异包括校验错误不回显请求体内密码，拒绝重复敏感 Cookie 和重复 Authorization，在消费时核对重置令牌 24 小时期限，改密及邮箱变更作废旧重置链接。[登录与请求限流](../../server/crates/app/src/traffic/README.md)可选共享 Redis。按账户二次认证限流与邮箱冷却暂为进程内状态。TOTP 的步号与失败次数可通过 0007 共享。仍需验证实际代理网络、长连接和定时器长稳、许可管理操作和 Android 真机。

## 邀请权限边界

管理邀请需要上游实例管理员身份和经许可服务确认的 `admin_panel`、`user_invites` 两个功能。公共检查和注册消费也要求 `user_invites` 有效。部署运维账号、用量查看者和邮件管理员均不自动获取此权限。当前候选实例没有已确认的许可特性，管理路由返回 404，公开检查与带邀请令牌的注册均返回 404 和业务码 2005。即使开放普通注册，失效邀请也不能静默改为普通注册。

在独立 PostgreSQL 临时表中，单测验证仅保留令牌摘要、列表不回传密钥、去重团队、拒绝外部团队、次数上限、过期、事务回滚、删除后保持已加入成员。单测不启用任何授权 HTTP 路由。已授权环境的完整成功链路、配额检查、管理事件、团队通知和 UI 验收仍需在真实许可测试环境执行。

## 本机复跑

从仓库根执行。只使用 `tools/rewrite/lab` 创建的隔离网络与合成数据库。若已启动实验环境，沿用同一 `ASTERING_LAB_DIR`。仅首次初始化时执行一次建库命令。互操作脚本每次在专用测试库留下两名随机合成用户供复核，不覆盖已有数据。Rust 集成测试在新 schema 运行并在成功后清理。

```bash
export CARGO_BUILD_JOBS=2
tools/rewrite/lab up
# 仅首次，已有 identity 库时跳过
tools/rewrite/lab run docker compose -f tools/rewrite/compose.yml exec -T db createdb -U lab identity

(cd server && nice -n 10 cargo build --locked -p astering)
tools/rewrite/lab run python3 -B server/crates/identity/tests/interop.py
tools/rewrite/lab run python3 -B server/crates/identity/tests/continuity.py
tools/rewrite/lab run bash -ec '
  export DATABASE_URL="${DATABASE_URL%/*}/identity"
  cd server
  nice -n 10 cargo test --locked -p astering-identity -- --include-ignored --test-threads=1
'
(cd server && nice -n 10 cargo clippy --locked -p astering-identity --all-targets -- -D warnings)
```

[互操作脚本](../../server/crates/identity/tests/interop.py) 需要 Python requests 和 Linux Docker Compose。它检查内部网络、专用数据库与临时地址，启动未映射端口的 .81 容器，以及仅绑定随机本地回环端口、使用临时文件目录的新服务。两端共用合成密钥和专用库。脚本结束会终止临时进程和容器。跨服务失效测试核对数据库和刷新路径，不能保证旧端已缓存的访问令牌在旧进程内即时失效。

## 阶段证据

- [数据库和 HTTP 测试](../../server/crates/identity/tests/identity.rs) 与限速单元测试合计 18 项通过。含并发登录凭据轮换、失权复查、二次认证、注册事务、密码恢复、邮箱切换和设备管理。
- 双向 HTTP 检查共 8 组通过。覆盖旧密码与双方 JWT、双向合并偏好与头像来源、双路径刷新与拒绝重用、双向设备切换、登出对侧失效、新端注册后旧端读取 Inbox、新端改密与改邮箱后旧端登录，以及旧端读取新端 TOTP 草稿、双方生成 JPEG。
- `cargo clippy -p astering-identity --all-targets -- -D warnings` 通过。当前清单应保留部分验证状态，待缺口补齐再晋级。

## 原生授权与日历凭据

- `/oauth/authorize` 接受真人会话，限定原生 URI 和字面回环回调。要求 S256，授权码摘要限时 10 分钟。旧端短验证串仍须通过原始挑战校验。禁止用户名、密码、片段和任意外部回调。令牌端点支持 JSON 和最多 64 KiB 的表单，验证失败后同一授权码作废。原生令牌只随正文返回。改密使未兑换授权码失效。
- `ASTERING_SERVICE_ENABLECALDAV` 默认开启，可沿用对应的旧配置名。日历应用密码在数据库沿用 kind 4 的 bcrypt 凭据，列表不展示哈希与明文。Basic 凭据只在日历传输层使用，不签发 Web 登录态。账号启用 TOTP 后停用普通密码方式。双端不共享 Basic 缓存，Rust 缓存最多 256 项、120 秒，仅省去重复校验同一 bcrypt 的成本，每次均复查账户状态与当前凭据行。API 令牌必须满足用户匹配和 caldav.access 范围。
- 合成验证使用上文的专用环境，构建后运行 `tools/rewrite/lab run python3 -B server/crates/identity/tests/oauth/interop.py`。通过 6 组 .81 双向签发和兑换、轮换、错误和过期销毁、四并发单胜、应用密码跨用户撤销隔离及 v1 兼容。identity 当前 7 项单测、19 项数据库及 HTTP 测试通过。尚需原生设备和第三方 DAV 客户端实测。

## OpenID Connect

- `ASTERING_AUTH_OPENID_ENABLED` 默认关闭。启用时通过部署密钥配置 `ASTERING_AUTH_OPENID_PROVIDERS`，值是按提供商代号分组的 JSON 对象，沿用 `name`、`authurl`、`clientid`、`clientsecret`、`scope` 等字段。管理人员只应在提供商能够控制账号归属时启用 `usernamefallback`。通过 `emailfallback` 关联本地身份要求已验证的邮箱。多个本地候选冲突时拒绝关联。禁止提交含真实密钥的配置。
- 回调固定为本站配置的公开路径加 `auth/openid/{provider}`。发现文档、签名密钥集和令牌服务限于指定发行方的 HTTPS 源，额外的 HTTPS 源必须逐一配置为 `allowed_origins`。服务端检查目标地址、限制请求体和耗时并禁用重定向。元数据与密钥每五分钟刷新，故障时缓存十五分钟内有效。必需提供商设置 `requireavailability` 后，初始化失败会阻止启动。可选提供商异常只会将健康状态降级，并从登录选项中隐藏。
- 校验 ID Token 签名、签发方、客户端、有效期、授权方、可选随机数和令牌摘要。姓名、首选用户名、邮箱或头像缺失时，按 .81 规则向提供商声明的 UserInfo 端点补取资料和团队授权，要求主体一致。默认只补齐缺失的字段。仅当管理员显式开启 `forceuserinfo` 时，允许同一主体的非空资料覆盖对应字段，邮箱和验证状态成对取用。使用发行方与主体标识联合解析，不把远端角色映射为实例管理员。检查账户状态及二次验证后，在同一数据库事务同步当前发行方的团队成员、移除失权分派并创建会话。会话按旧表保存退出登录所需的提供商和提示令牌。
- 复跑使用上文的专用库及 identity 完整测试命令。也可在 server 目录针对性运行 `cargo test --locked -p astering-identity openid:: -- --include-ignored --test-threads=1`。新增[提供商模拟测试](../../server/crates/identity/tests/openid/mod.rs)以临时签名密钥与内存传输覆盖发现越界、错误签名或主体、错误回调、本地回退、停用与二次验证、团队出入及退出链接。身份层合计通过 7 项单测和 21 项集成测试。没有调用任何外部身份服务。
- 私有发行方按[单独授权与根证书](EGRESS.md#内网-openid)配置。登录主路径不会等待头像下载。启用 `ASTERING_AUTH_OPENID_SYNC_AVATAR=true` 后，只有提供商直接管理的主体可以同步，已回退关联的本地账号不会改头像。登录成功提交后先检查当前用户版本，下载最长 8 秒、最多 2 MiB，解码后以网盘 PNG 保存，写入时再检查身份、版本、状态与当前头像。私网和公网均不携带用户凭据。相同图片复用现有原件。移除头像只切换回默认显示。已手动选择的上传图片或姓名首字母保留。网盘原件已进入回收站、清理中、缺失或所有者不符时停止更新，提交前在同一事务内重新检查文件修订和账号版本。队列满、服务重启、网络中断或图片校验失败时跳过更新，等下次登录重新处理。
- 待验收项包括真实授权提供商、桌面与移动设备系统浏览器回调和真实头像源。严格限制回调地址可能影响使用其他重定向地址的旧客户端。令牌提示沿用 .81 存储格式，数据库及备份均应视为敏感数据。

### OpenID 双向迁移验证

使用内网主机名映射、临时根证书、每批随机签名和独立恢复的 PostgreSQL 测试库。临时密钥和动态码不出现在检查结果里。脚本要求已有本地 `astering:v2.7.1-aster.81`、`python:3.12.16-slim-bookworm`，主机可用 OpenSSL、Python cryptography、requests。浏览器测试另需 PyOTP、Web 测试依赖及三种 Playwright 引擎，服务只监听本机。静态文件使用实验室内的构建目录，也可省略最后的构建名读取已编译的 `web/dist`。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/oidc_legacy.py
tools/rewrite/lab run python3 -Bu tools/rewrite/oidc_tls.py
tools/rewrite/lab run python3 -Bu tools/rewrite/oidc_browser.py account85
```

- [新旧服务](../../tools/rewrite/oidc_legacy.py)用 .81 的真实回调建号，在 Rust 恢复会话并重新登录。用户、收件箱和团队 ID 一致，回切后旧端继续读取新会话，并能在下一次登录时撤回团队授权。
- [服务端](../../tools/rewrite/oidc_tls.py)验证私有地址、独立根证书、发现文档、错误主体和随机数、资料补齐、跨用户权限、失权、头像更新与保留、重新登录后禁用。测试中的管理接口保持未授权状态，未模拟付费许可。
- [浏览器](../../tools/rewrite/oidc_browser.py)仅替代服务商的人机登录页。客户端产生 state 与 nonce，后端通过内网 TLS 交换授权码、核验签名。每个浏览器独立建号并设置测试动态口令。收到 412 后使用新的授权码，再提交本人动态码，检查成功会话数量和 URL 清理。Chromium、Firefox 的 1366×820 和 WebKit 的 320×680 模拟视口均已通过。WebKit 的授权跳转使用模拟提供商页面的 `location.replace`，真实第三方授权界面和实体设备仍需独立验收。浏览器进程看不到签名私钥。全流程不会尝试读取生产项目的用户或授权凭据。

### 2026-12-27 账户入口与原生登录

`web/src/access` 负责在构造页面历史前识别并清除邮件凭据，兼容旧查询参数和片段、邀请注册、同一标签内打开邮件、OpenID 状态与原生授权。登录前的注销凭据仅在当前页面内存暂存，登录后由账户设置再次确认。登录界面根据实例配置显示注册和外部提供商。OpenID 回调的状态仅使用一次，保留十分钟，提交时携带 nonce。原生应用授权仅在用户确认后产生短期授权码，浏览器和后端均限制可用回调地址。

- 在隔离库运行 `tools/rewrite/lab run python3 -B tools/rewrite/access_browser.py`。以 ENGINE 分别选择 chromium、firefox、webkit，浏览器环境和 web/dist 需预先准备。使用回环 SMTP、一次性数据副本和本机应用回调，只在这次预览中打开注册，凭据在管道内交接。
- access-http3 三引擎均通过创建账号、邮件确认、密码重置、重复链接拒绝、重新登录、原生授权前不跳转、确认后返回本机及错误 OpenID 状态拒绝。320×680 CSS 像素视口还检查首屏注册按钮和横向排版。access3 类型检查 0 错误 0 警告，入口解析测试 22 项通过。
- 真实 OpenID 服务商授权、已授权的邀请链接、原生设备回跳及密钥轮换仍须单独验证。旧查询链接可能已进入代理访问日志，浏览器只能清除页面历史中的副本。

## LDAP 目录和个人令牌

- 当站点只启用目录时，登录页使用组织账号与口令，未开放本地密码找回或注册。部署前请核对[绑定、证书、稳定主体迁移和完整组筛选](../../server/crates/identity/tests/ldap/README.md)。九组隔离联调使用临时 LDAPS、只读目录与合成数据库。没有连接生产目录，AD 专用二进制 ID 仅有单元测试。
- [目录往返与撤权](../../tools/rewrite/ldap_legacy.py) 在内部网络启动临时 OpenLDAP。`.81` 首次登录的用户、团队、收件箱和授权在 Rust 并发迁到 `entryUUID` 后保留原编号。同步移除团队时，已排队的任务创建返回 403，原关注被清理。回到 `.81` 后仍能用新会话恢复同一团队。组同步发生在后续登录时，未启用主动轮询。
- `other.user` 适用于 v1、v2 `GET /user`。只返回令牌主体资料，机器人不能借此读取创建者。与 .81 相比额外隐藏待确认邮箱。无权访问用户设置接口、会话、管理或受限的设备凭据。参见[合成令牌实测](../../server/crates/app/src/tokens/profile_interop.py)。

## 权限复查和会话竞态

- [匿名请求矩阵](../../tools/rewrite/anonymous_http.py)使用 220 项非 GET 的空输入与基线对照。原版隔离 Compose 显式开启了注册。新端在此单项比较中也显式设置相同开关，逐轮检查两端信息接口和数据库、文件变更。两端状态码一致，均无持久化变化。注册默认仍关闭并单独验证关闭入口返回 404。改密、改邮箱和 TOTP 操作优先验证真人 SID，再解析 JSON，锁定凭据后还会复核一次。无效请求保留原有限流。
- [会话并发](../../server/crates/identity/tests/continuity.py)使用彼此独立的设备凭据。五组检查覆盖双端记住账号、v1 分页响应头和 v2 会话列表、单项撤销、切换时移除账号、切换时清空设备。删除完成后原令牌和切换所签发的令牌都不能恢复设备授权。其他设备和未删除的账号仍能正常访问。还需验证真实浏览器分区和移动端 Cookie。
- 临时 schema 运行 11 项单测和 22 项集成测试。补测了关闭注册、空输入、邮件冷却、并发确认与取消、同时启用 TOTP。确认与取消只能有一方生效。多实例重放保护的配置与迁移见[0007](../../server/migrations/README.md#0007-跨进程-totp-验证)。旧版服务和候选服务不能同时接受动态码登录。
- [动态码双节点检查](../../server/crates/identity/tests/replay.py) 12 组通过。另在 .81 容器和启用 0007 的候选进程上各自新建合成账户，使用各自生成的密钥等待两个新时间步。两端启用时均撤销既有会话，关闭时均要求本人密码和未消费的动态码。关闭后已验证的 SID 与刷新凭据继续有效，本人可用密码单独登录。两个独立的候选服务共享一个临时 PostgreSQL schema。相同动态码同时提交只产生一条会话，插入会话失败会撤回本次消费。在另一进程重用这个码也不能关闭二步验证。重启后继续拒绝重放，跨实例累计第 10 次错误后撤销会话并锁定账户。真实等待步号过期后，降级才成功。没有改系统时钟，也没有接入外部 SMTP。多实例部署务必开启 `ASTERING_AUTH_TOTP_REQUIRE_SHARED=true`，详见[停机升级和回退要求](../../server/migrations/README.md#0007-跨进程-totp-验证)。

## HTTPS 多账号回归

`tools/rewrite/lab run python3 -Bu tools/rewrite/browser_accounts.py` 在全新合成数据库上启动 Rust 进程与只监听 127.0.0.1 的独立 Nginx。测试使用临时自签证书，浏览器仅在该测试上下文忽略证书信任错误。退出时销毁该进程、临时证书和数据库。代理覆盖转发地址，Rust 只信任配置的直接来源。测试不读写系统代理的配置或证书。

- 一个浏览器上下文中用两个标签页，另一个独立上下文模拟其他设备。同一合成账号同时登录，确认 v1/v2 两个刷新 Cookie 的各自路径及值一致，全部具备 Secure、HttpOnly、SameSite=Lax。设备凭据还必须具备 `__Host-` 前缀和根路径。
- 记住并切换时，另一个标签页回到登录，原项目、卡片和名称均消失。改用无访问权账户，直接打开原项目被拒。移除此账号、切回原账号、退出此设备全部账号、重新加载旧标签页，确认已撤销会话没有恢复。另一个浏览器上下文可以正常刷新访问。最后按可信代理产生的合成来源地址复核只余一条登录会话。
- tabs1 发现设备列表读取和密码尝试共用 10 次一分钟的计数，两份浏览器配置正常切换后，移除成功但随后的列表请求返回 429。只分离读取计数。登录及设备写入仍共用原限额。列表读取采用相同的配置值、周期和来源校验，失败请求也计数。独立内存和两节点 Redis 的 traffic40 复验均通过。此差异需要体现在 .81 迁移说明中。
- observed40 与 pwa4 组合在 Chromium 1366、Firefox 触屏 390、WebKit 触屏 320 通过以上全部操作，分别为 tabs2、tabs4、tabs6。浏览器测试设置 `ENGINE` 和 `WIDTH`。WebKit 所用 Linux 小型浏览器须提供 GIO TLS 后端，本机只在临时目录解包使用。尚未覆盖真机休眠唤醒与公共 CDN 转发。

## 旧标签页恢复、撤权和短暂断网

- `.81` 浏览器将 access token 放在自己使用的 localStorage 项中。3.0 仅在内存持有新凭据。两代页面共用刷新锁，3.0 在恢复登录期间比对旧凭据和随机变更标记，收到用户资料后再次核对身份与登录编号。前台切换不应在验证完成前清空同一次登录。原有凭据仅供本地比较，不会被新版本发往服务器。
- 刷新明确返回 401 的 16002、16003，或 412 的 1012、1020、1031、1040 时，新页面提示重新登录、验证邮箱、账号停用、机器人限制或账号锁定。在旧凭据仍未变化时移除该旧登录，并通知其他标签页清空私有界面。若用户在等待时已换号、存在独立桌面 OAuth 凭据或无法判断登录是否仍相同，则不清理其他凭据。不将缺少 Cookie、刷新竞争、限流、验证码错误或服务暂不可用解释为跨标签页撤权。
- 已发起注销且仍可登录的用户，可从头像处的“待注销”进入账号菜单，查看或撤销申请。识别依据是本人的非空有效 `deletion_scheduled_at`。脱敏模式和访客页隐藏标志。共享链接不会触发个人身份的恢复或重试。
- 登录或刷新成功后，若首次 `GET /api/v2/user` 尚未收到 HTTP 响应就发生浏览器传输错误，等待 180 毫秒后，仅在身份未变、同一请求未取消时重读一次。不会重放 POST、刷新、授权码或其他接口。HTTP 错误、JSON 格式异常及取消不重试。二次断网回到正常错误处理，不继续循环。
- 运行 `tools/rewrite/lab run python3 -Bu tools/rewrite/expired_browser.py`。使用 `A3_WEB` 指向本机专用测试目录中的构建，`ENGINE` 为 chromium、firefox 或 webkit。脚本要求完整的旧版资源清单与 127.0.0.1:13456 可用。旧页面已经加载了私有项目，切换到新服务后仅新开的标签页使用新版资源。每次测试从合成基线建立独立库。旧版匿名额度与套接字共用，最后一组登录独立冷启动，不修改限额。Playwright 只模拟短暂 503 和首次资料 GET 的断网。账号停用、最后活动时间过期和申请注销在临时库设定，撤销登录和撤回注销走真实接口。参见[浏览器操作](../../web/tests/expired.mjs)、[跨页面状态](../../web/src/core/accountChanges.test.ts)和[资料重试边界](../../web/src/core/firstProfile.test.ts)。
- `expire-evidence` 在修复前复现了新界面已经回到登录、旧标签仍展示私有卡片和过期凭据的问题。`expired-c` 与 `ldap-ca2` 组合在 Chromium、Firefox 和 WebKit 三引擎完成 8 个阶段。断网期间断言只有 1 次刷新请求和 2 次读取本人资料。没有登录过的设备、已停用的账户和过期会话分别检查。待注销场景在 320 CSS 像素宽度下从菜单进入注销页。提交密码撤销后，数据库中的注销时间清空，页面标记消失，旧标签页仍保持登录。

## 旧登录配置与失败提醒

- `doctor` 在只读事务内核对身份来源。没有可供人登录的入口时显示警告，允许保留有意部署的纯 API 实例。旧查询按用户名或邮箱查第一行，某一账号的邮箱和另一账号的登录名相同时结果不确定。新端在相同条件命中两行时拒绝签发令牌。诊断只显示受影响的活跃本地账号数，不显示输入、用户名、邮件地址或恢复链接。同一用户的用户名和邮箱相同不构成冲突。
- 启用 LDAP 后先校验目录身份。即使目录未找到或绑定失败，也只在 `auth.local.enabled` 生效值为 true 时尝试本地认证。目录不可达不会转为临时放宽本地登录。保留关闭本地注册和密码重置的配置，旧部署若依赖 LDAP 查找后隐式回退本地口令，应在切换前确认所有账号仍有可用入口。
- 本地账号连续三次错误密码后向仍然有效的原验证地址排队发送安全提示。成功登录且完成两步验证后重置。用户名与邮箱登录合并计数。只记录失败次数和截止时间，未知账号、机器人、未启用身份和外部身份不投递。通知前复核账号状态、验证地址和口令是否已变化。通知与限流独立，投递失败不影响校验结果，不会降低限流门槛。
- 为控制无效通知，静默 15 分钟后重新计数，间隔超过 24 小时的零散失败不累计。进程内计数最多保留 8192 个账号，重启清空。使用已有 Redis 限流存储时多进程共用原子计数，键仅有命名空间和不可直接识别的标签，设置独立过期时间。与 .81 不共用失败计数，切换前后的尝试次数不合并。停用邮件服务时没有投递。
- 在内部网络运行 [登录配置回归](../../tools/rewrite/login_config.py)，准备 .81 固定版本镜像、候选二进制、合成基线和 Redis 7.4.12 测试镜像。使用一次性数据库、独立文件根和本地测试邮件接收器。禁止将此测试连接到日常站点、现有缓存或外部 SMTP。

隔离验收 `login-cfg1` 中，登录配置回归六组通过。旧签名密钥保持可用，禁用本地登录、生效主密钥优先、异常配置拒绝、只读诊断、内存和双进程 Redis 的错误密码提示均按预期。单测身份 14 通过，1 项依赖隔离 PostgreSQL 的测试未包含在本次命令，配置 11 通过。应用与身份的全目标 Clippy 无告警。

## 登录和凭据审计

沿用 [管理审计](../../server/crates/app/src/admin/README.md#管理审计) 的双重条件。需启用配置，且受信校验返回有效 `audit_logs` 权益。每次事件入队都检查当前许可，过期或撤销后不再接收。未配置许可时服务不创建审计文件，也不发起许可请求。服务授权、账号限流、WebSocket 通知、协作邮件和审计队列各自独立。

| .81 动作 | 判定时机和数据范围 |
|---|---|
| `auth.login.succeeded` | 本地、LDAP、OIDC 首次登录或 OAuth 授权码兑换建立新会话，事务成功提交后记录。续签和切换已有会话不重复计数。 |
| `auth.login.failed` | 每次已知本地身份的错误口令校验失败，固定原因 `wrong password`。不把未知身份、待验证、口令正确但账号锁定、TOTP 挑战、限流或数据库失败算作口令错误。独立于邮件提醒次数。 |
| `auth.logout` | 已签发的真人会话确实删除一行且事务已提交。仅清除客户端 Cookie 的 API 令牌登出不会伪造真人登出。 |
| `auth.api_token.issued` 和 `auth.api_token.revoked` | 普通、机器人及 Android 通知安装令牌的增删，以提交为准。目标仅为令牌行号，签发时附所有者编号。安装轮换成功后先记新增，再记录被替换的旧令牌。 |
| `auth.api_token.used` | 记录凭据通过校验。普通请求必须满足方法、路径和所需权限，资源级校验可能随后拒绝。与旧版一样，MCP 外层通过常规密钥校验后先记录一次，MCP 访问范围和来源仍单独核对。内部工具调用各自重新鉴权，只有内部响应小于 400 才各记一次。外部请求不能通过头部声明为内部调用。 |
| `user.created` | 本地、邀请、管理员、LDAP、OIDC、机器人和运维命令的实际新增用户。主体和目标都采用新账号编号，命令行使用 `system` 来源。首次外部登录将开户、会话一起提交，通过后按顺序记录两种动作。 |
| `bot.status.changed` | 持有人成功更改机器人状态，附新旧状态码。修改名字或重复提交同一状态不产生此事件。 |
| `user.data_export.requested` | 本人重新验证后获得导出名额、账号锁和一致性快照时记录。不含工作目录、导出内容、链接、下载凭据。 |

动作名称、账号与资源编号遵循 [旧版监听器](../../pkg/models/listeners.go)。采用固定字段投影，舍弃 IP、User-Agent 和请求追踪字段，不记录邮件、用户名、设备名、路径、原始凭据、摘要、参数和响应正文。此处的 `success` 仅对应具体事件，不代表后续操作或后台任务成功。队列出错不回退已提交的用户操作。

`credential-audit1` 从合成 .81 数据恢复到临时目录与独立 PostgreSQL 库，通过 [五组隔离回归](../../tools/rewrite/credential_audit.py)。其中用延迟约束触发器让会话和令牌的增删在提交时失败，核对原数据与权限完好。另覆盖 MCP 批量成功与拒绝、后续请求立即撤权、安装令牌轮换回滚和未获许可时无输出。身份单测校验字段，不生成测试许可。正式许可下的端到端写盘、运行时吊销和轮转均待授权环境验证。


第二次隔离回归 `credential-audit2` 共 8 组通过，新增公开注册、机器人增改和本人导出。仅该次临时库显式开启注册。创建用户或机器人、切换状态时触发提交失败均未留下部分结果。停用后改名不能恢复已撤销的访问权。身份单测 17 通过，另 1 项需数据库的测试未随命令运行。服务正常退出时和单次运维命令结束时最多等待 2 秒清空既有审计队列。强制中止、队列满或磁盘故障仍可能丢失记录。
