# 身份接口双向复验

2026-12-27，补充 [账户与会话迁移记录](IDENTITY.md)。下列 17 项有同轮旧端、Rust 端运行证据。可用于审核 SDK 的接口行为、越权拒绝与数据库副作用。正式切换还需在目标部署验证代理、移动端、真实登录提供商及撤权时序。

## 范围和证据

旧端使用隔离镜像 `astering:v2.7.1-aster.81`。Rust 使用冻结的 `gate55`，可执行文件 SHA-256 为 `fd7ea2bdb5c74be3f115eee8a0fbb45d0e6083d0c69b98fd41a212d4d77f20fc`。前端使用 `account131`，Vite 构建清单 SHA-256 为 `2eb16f79adaf77634d4d95b3e331621168ff74688404f5de037a39cb5c5e9071`。脚本每次独立恢复一份合成 PostgreSQL 基线，创建随机账户。通过同一临时库测试一端写、另一端读以及相反方向，结束后删除库和临时文件。不接触线上账户或外部邮件系统。

| 复验 | 日志名 | 结果 |
| --- | --- | --- |
| [设备、会话和刷新](../../tools/rewrite/identity_contract.py) | `gate55-identity-identity_contract.log` | 9 组通过，含两进程竞争 |
| [偏好、邮箱、密码与双因素](../../tools/rewrite/identity_factors.py) | `gate55-identity-identity_factors.log` | 12 组通过，使用真实时间的下一枚验证码 |
| [OpenID 配置与权限](../../tools/rewrite/identity_links.py) | `gate55-identity-identity_links.log` | 4 组通过，内网发行方 TLS、签名、账户级隔离与回滚读取 |
| [HTTPS 浏览器](../../tools/rewrite/browser_accounts.py)及[跨标签测试](../../web/tests/secure-accounts.mjs) | `secure-parity-{chromium-1366-0,firefox-390-0,webkit-320-0,chromium-1366-1,webkit-320-1}.log` | 5 组通过，末位 1 表示禁用 BroadcastChannel |

本机日志位于 `/opt/astering/worklogs/a3`。首次启动 Firefox、WebKit 时缺少动态库和 GIO 的 TLS 组件，配置隔离浏览器运行环境后执行以上验收。此前独立设备访问看板的超时在这五组均未重现。有限轮次不能证明偶发超时已消失，应继续在长稳测试中观察。每组都检查同一设备两个标签和第二份独立浏览器数据，原标签切换后旧看板内容立即消失，另一用户直接打开旧链接无权，切回可再次加载，全部退出后刷新不再显示旧账户，第二台设备仍然可读。Nginx 只在回环地址监听，验证双路径 Secure HttpOnly 刷新 Cookie、`__Host-` 设备 Cookie、所信任代理传入的合成 IP 及最后保留的一条独立会话。

## 逐项核对

下列编号均对应 [SDK 迁移清单](PARITY.csv) 的原始序号。接口均在 `/api/v2` 下。每个涉及身份的请求同时检查禁止缓存，独立检查未授权、跨域、旧凭据和错误码。浏览器测试另核对实际标签与 Cookie 行为。

| SDK | 正常处理及副作用 | 拒绝、异常和兼容 | 自动复验位置 |
| --- | --- | --- | --- |
| 303 | 当前设备最多五条，限定会话编号、用户编号、用户名、显示名和最后活跃时间 | 无设备 Cookie 时即使带 Bearer 也为空。拒绝跨站与缺少明确管理意图的请求，已停用或已撤销会话不再可见 | `identity_contract.devices`、`denied_intent` |
| 304 | 清除本设备凭据与记住的全部会话，返回 204 | 其他设备会话与当前设备未记住的账号不受影响。浏览器清除后刷新不会自动登入 | `devices`、HTTPS |
| 305 | 仅移除本设备持有的目标会话，返回 204 | 操作另一设备的会话不会撤销该会话。同一设备其他账户仍可用 | `devices`、HTTPS |
| 306 | 绑定已有真人会话，重复记住同一个 SID 幂等。同一账户新登录替换本机旧 SID | 未认证 401，第六个账号 409。失败不撤销独立登录或挤掉旧账号 | `devices`、HTTPS |
| 307 | 在原 SID 上轮换刷新凭据，新令牌可由另一版读取 | 非本机 SID 和已替换 SID 返回 401，停用账号 412，旧刷新凭据失效 | `devices`、HTTPS |
| 322 | 正确改密后另一版能用新密码登录，全部旧 SID、旧 Cookie 和记住的登录失效 | 匿名 401、错误旧密码 403、空旧密码 412、短密码 422，拒绝时三条原会话保留。旧重设链接的差异见下文 | `identity_factors.settings` |
| 328 | 当前用户两条会话，单页一条时 v2 总数为二，v1 页数及本页数量一致 | 响应无刷新凭据或其摘要，不包含其他用户的登录 | `devices`、[会话交叉测试](../../server/crates/identity/tests/continuity.py) |
| 329 | 本人撤销一条会话返回 204，另一端立即从可切换列表移除 | 其他账户 403，重复删除 404 / 16001，其他 SID 保留 | `devices` |
| 331 | 读取 `marble` 头像来源，另一版返回相同数据 | 未登录 401，另一用户不会继承此选择。仅验来源设置，真实外部头像分发另验 | `settings` |
| 334 | 取消待确认地址，删除本人确认令牌。原收件地址与密码重设令牌保留 | 匿名 401，再次取消 412 / 1035，另一账号的地址及两种令牌保留。待确认状态用隔离库构造，真实排队流程见[本地 SMTP](../../tools/rewrite/mail_http.py) | `settings` |
| 337 | 同一账户的时区、周起始、嵌套 JSON 及提供商入口双向一致 | 其他账户无权控制入口，匿名 401。Rust 忽略伪造链接，仅修改只读字段的 PATCH 返回 304，夹带合法修改时仅该修改生效。第二主体的不安全链接和非字符串值被过滤，回滚仍可正常读取 | `settings`、`identity_links.run` |
| 347 | 草稿可读，启用后不再返回可用的密钥或登记地址 | 未登记 412 / 1016，匿名 401，OIDC 412 / 1021 | `identity_factors.enroll`、`lifecycle`、`identity_links.check` |
| 348 | 当前密码与新验证码通过后移除本人 TOTP，保留原 SID，允许另一版刷新及密码登录 | 空码 412 / 1017，复用登录码 412 / 1039，均保留启用状态。OIDC 412 / 1021 | `lifecycle`、`check` |
| 349 | 真实验证码激活，撤销已有两条会话与设备登录，之后登录需要第二因素 | 无效验证码 412 / 1017，保留原有会话和未启用草稿。OIDC 412 / 1021 | `enroll`、`check` |
| 350 | 密码确认后登记可由另一端读取的草稿，登记地址可解析且密钥一致 | 错误密码 403，数据库无残留，重复登记 412 / 1015，OIDC 412 / 1021 | `enroll`、`check` |
| 351 | 未启用草稿返回完整 JPEG，另有 [300 像素实码解码单测](../../server/crates/identity/src/mfa.rs)与[超长 Unicode 用户名互通](../../tools/rewrite/qr_legacy.py) | 未登记 412 / 1016，激活后 403 / 1037，OIDC 412 / 1021。真实手机扫描仍待验 | `enroll`、`lifecycle`、`check` |
| 364 | 轮换两条 HttpOnly Cookie，保留原会话。会话过期则删除记录并清 Cookie | 缺失 16005，失效 16002，过期 16003，均为 401。两份 Rust 进程同时刷新只成功一次，失败响应不下发任何 Set-Cookie，胜出者仍能再刷新 | `identity_contract.rotation`、`race` |

## 迁移差异与保留条件

- 旧端[本人改密](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/user_settings.go)删除登录会话。双向测试额外放置一条合成的旧重设令牌，旧端改密后剩余 1 条，Rust 的[改密事务](../../server/crates/identity/src/credentials.rs)剩余 0 条。保留 Rust 更严格的撤销，已修改密码的用户若仍需要重设须重新申请。此检查核对的是持久化记录数量，没有将数据库中的合成标识当作可用凭据。
- 旧进程可短时缓存已验证的 SID。测到撤销立即反映在共享数据库、设备列表和刷新操作，不推断旧进程对已热身 JWT 同样零延时拒绝。切换前停止旧进程并排空缓存，回退还需满足 [TOTP 迁移约束](IDENTITY.md)。
- 设备和因素脚本仅为同一轮集中创建合成登录而调高临时匿名与刷新速率上限。限速单独由[请求预算测试](../../tools/rewrite/traffic_http.py)验证。真实跨节点部署还需检查代理信任边界与二次认证预算，双因素集群需按 [跨进程复验](../../server/crates/identity/tests/replay.py)验证共享状态与降级保护。
- Android WebView、分区 Cookie、系统验证器扫码、正式代理、真实提供商、多人邮件收件与长稳运行仍须按部署条件单独验证。合成环境不会向真实收件人发信。

## 密码复核与账号锁定

沿用 [.81 的本人复核上限](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/user/reauth.go)。已登录的本地账号改密、换邮箱、登记或变更 TOTP、申请或取消注销、申请或下载个人导出时，按账号共用 15 分钟 10 次额度。v1 和 v2、不同会话、不同 IP 均不能另领额度。达到上限后返回 HTTP 429、业务码 1041 和 `Retry-After`，账号仍可登录。登录入口用独立的来源限额。

[复核流程](../../server/crates/identity/src/credentials.rs)在 bcrypt 前预占一次，密码和动态码合并校验只占一次。错误密码 1011、无效动态码 1017 保留该次计数。成功、已使用的动态码 1039、数据库错误等归还本次预占，不重置此前累计的失败。请求在校验中中断可能留下预占，最迟随该窗口过期。变更前再次核对已加锁的密码摘要和会话。

- 复核使用[请求限流配置](../../server/crates/app/src/traffic/README.md)。内存模式限单进程，重启清空。多进程应使用相同部署密钥、Redis 实例和逻辑库。键前缀为 `astering:limits:v1:reauth:`，后缀为 HMAC 标签，值只含次数和到期时间。预占失败返回 503，不回退到本地计数。提交后归还失败时保留已提交的结果，不自动重试。
- [动态码验证](../../server/crates/identity/src/mfa.rs)按数据库锁定行的启用状态决定是否累计账号锁定次数。未启用的草稿验证失败时，.81 的启用流程只复核密码，Rust 另计短期复核额度。两端都应保留草稿和会话。已启用因素的连续十次非空错误码仍触发锁定与会话撤销。多进程需另行[执行迁移 0007](../../server/migrations/README.md#0007-跨进程-totp-验证)并启用 `ASTERING_AUTH_TOTP_REQUIRE_SHARED=true`。
- 新旧端使用独立计数。切换、回退或更换计数存储时，应停止原入口并预留至少一个完整复核窗口，另行满足动态码回退条件。不要同时开放新旧入口。

隔离基线 `gate57-identity-draft-before.log` 复现了误锁。同一固定无效值提交十次后，.81 的账号状态为 0、保留 1 条会话，修复前的 Rust 状态为 3、剩余 0 条会话。

[密码复核脚本](../../tools/rewrite/identity_budget.py)在 `gate58` 完成 10 组检查，二进制 SHA-256 为 `94de150ca42b2350c2b23a949c470f93a24ea80bacf76ea3c5ea0f21f14304f9`。首轮 `gate58-identity-budget.log` 在第九组因集中注册和登录触发来源 IP 限额。改用独立的模拟新设备 IP，保留 Redis 组的默认匿名限额，复验见 `gate58-identity-budget-2.log`。

| 场景 | 实测结果 |
| --- | --- |
| .81 与 Rust 单进程内存 | 10 次草稿错误后账号和会话保留，无重置令牌。继续登记时 .81 返回 1015，Rust 短期拒绝并返回 1041。两端各用两条会话同时争用最后一次额度，各出现一次 403 和一次 429。 |
| Rust 内存与双进程 Redis | 交替使用 v1 和 v2、两个会话和两个可信来源 IP。改密、换邮箱、登记 TOTP、取消注销与下载导出均返回 1041，同一重置时间和零剩余额度，无敏感信息或新 Cookie。内存组启用全局限额时仍保留复核响应头。 |
| Redis 与 PostgreSQL 0007 | 清除临时 Redis 脚本缓存后，最后一次仍只有一个请求进入校验。新进程继续拒绝，另一个用户正常登记。检查专用库的键与字段，默认逻辑库保持空。无效草稿码不累计登录失败。 |
| 事务异常与撤销 | 人为拒绝临时库的启用写入后，动态码消费回滚、额度归还、两份会话保留。解除约束后用同一动态码重试，仅禁止临时 Redis 的归还命令，启用仍返回成功，两份旧会话、刷新凭据和记住的登录均失效。 |
| 有效因素与服务中断 | 等待下一枚真实时间动态码登录。关闭时重放返回 1039 且归还复核额度。一次登录错误加九次跨进程关闭错误后，已启用因素累计十次，状态变为 3，原登录失效。停止临时 Redis 后，独立用户的改密请求返回 503，本人资料、草稿和会话保留。 |

复核脚本已改用 Python 标准库计算临时登记的动态码。清除 `PYTHONPATH` 后，`gate58-identity-budget-3.log` 和 `gate60-identity-budget.log` 各通过 10 组。需本机已有 `redis:7.4.12-alpine` 镜像。脚本自行建立两份独立临时库，仅在第二份启动进程前执行 0007。所有故障注入只针对临时库和脚本创建的 Redis，结束时销毁。未测试正式节点、Redis 故障转移或完整 15 分钟实时时钟等待。内存窗口起止由合成时间单测核对，Redis 核对过期时间和固定截止值。

## 时区差异与保留规则

[旧版时区接口](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/routes/api/v2/user_settings.go)使用独立目录，[保存设置](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/user/user.go)则调用 Go 的 `time.LoadLocation`。旧端展示和允许写入的名称有差异。Rust 在 v1、v2 共用 [PostgreSQL 目录](../../server/crates/identity/src/profile/preferences.rs)，排除 `posix/`、`right/`、`localtime`、`posixrules`。目录在首次读取时加载，每个进程复用，更新数据库时区数据后应重启候选进程复验。

[时区测试](../../tools/rewrite/identity_timezones.py)使用内部 .81 镜像、隔离 PostgreSQL 和 `gate60`。本轮旧端列出 597 个名称，Rust 列出 598 个，交集 595 个。PostgreSQL 对 Rust 返回的每个名称都能转换 2026 年 1 月和 7 月两个时间点。此项检查覆盖数据库转换能力，未逐项验证端侧运行库和所有历史时段的偏移量。

| 名称 | 两端实际行为 |
| --- | --- |
| `Europe/Uzhhorod`、`Europe/Zaporizhzhia` | 仅 .81 列出。两端新写均返回 400 / 1025。数据库无此名称，Rust 不列出。 |
| `America/Ciudad_Juarez`、`America/Coyhaique`、`Pacific/Kanton` | 仅 Rust 列出。任一端保存都成功，另一端读取原名。 |
| `Europe/Uzhgorod`、`Europe/Zaporozhye`、`Europe/Kiev`、`Europe/Kyiv` | 两端均列出，保存后原样回读，未合并或改写。 |
| `Local` | 两端目录均无。旧端可以保存，依赖运行进程的本地时区。Rust 不接受新写，已有值仍原样返回。 |

旧账户已有 `Local` 或移入的数据库带有当前目录以外的名称时，读取本人资料及常规设置都返回原值。PATCH 其他字段、原值回写、PUT 或 v1 POST 省略不受支持的名称时，保留该账号锁定行的原值。对受支持的名称仍沿用完整替换语义。PATCH 显式提交空串、null 或 JSON Patch 删除字段会恢复站点默认值。数据库原有 NULL 和空串按站点默认值展示，修改其他字段不会把继承状态固化为本轮默认值。用户改选有效时区后，旧表单或另一账号不能再次写入不支持的名称。

`gate60` 保留了资料原值，但部分日期筛选、日历和提醒仍无法使用。`gate62` 已通过[遗留时区运行复验](LEGACY-ZONES.md)。无法解析的个人时区只在计算时继承实例时区。无法计算的共享周期单独隔离，修正前不能打卡。切换前应核对目标数据库目录，提示受影响的用户确认并选取有效名称。不要按服务器所在地或相似拼法推定旧值含义。

`gate58-identity-zones-before.log` 记录五项差异和额外的 `Local` 行为。`gate58-identity-timezones-1.log` 复现在旧端设置 `Local` 后，原 Rust 只更新每周起始日也会返回 400。修复后 `gate60-identity-timezones.log` 的 5 组通过。补充两端 PUT 后，`gate60-identity-timezones-2.log` 的 6 组全部通过，含令牌撤销、失效表单和其他账户的拒绝。

## 接口验收建议与证据索引

以下为对[迁移清单](PARITY.csv)的复核建议，适用于本地合成数据与测试配置。保留各轮独立结果。原始状态码可在本机 `/opt/astering/worklogs/a3/observe-witness56/index.csv` 按 SDK 编号检索，关联套件见同目录的 `identity_contract.json`、`identity_factors.json`、`identity_links.json`、`profile_patch.json`。状态码用于定位请求，实际判断另查[逐项核对](#逐项核对)中的断言与数据库结果。

最新专项使用 `gate60`，SHA-256 为 `cee88710221f7d3a49d84d1df8814ce225742edd35e6364ab3b18a4bd39ca136`。`gate60-identity-tests.log` 的 23 项库测试和 22 项集成测试全部通过，含需隔离 PostgreSQL 的项目，`gate60-identity-clippy.log` 全目标检查通过。下表的建议不改变台账状态。

| SDK | 建议与证据 |
| --- | --- |
| 303 至 307、328、329、364 | 建议按设备与会话接口复核通过。核对 `gate55-identity-identity_contract.log`、五份 `secure-parity-*.log` 和 [Rust 集成测试](../../server/crates/identity/tests/identity.rs)的 `remember_switch_forget_and_revoke`、`browser_session_rotation_and_credential_rechecks`。独立设备访问看板的偶发超时、真机 Cookie 和正式代理继续列为部署条件。 |
| 322、334、347 至 351 | 建议按本地身份 HTTP 行为复核通过。核对 `gate55-identity-identity_factors.log`、`gate55-identity-identity_links.log`、`gate60-identity-budget.log` 及 Rust 的改密、确认与取消、启用和关闭测试。保留改密撤销旧重设令牌、草稿短期计数差异，另验真实邮件和手机扫码。 |
| 331、337 | 建议按本人读取接口复核通过。前述设置及提供商两组覆盖另一主体、无权访问、伪造链接和回滚读取。真实头像分发与外部身份登录另验。 |
| 338、339、362 | 建议将时区目录与设置写入提交专项评审。核对 `gate60-identity-timezones-2.log`、`preferences_lock_merge_and_default_acl` 以及[简写和 JSON Patch 复验](../../tools/rewrite/profile_patch.py)。新增的 PUT 双向正常响应和旧值保留不在 witness56 中。362 可按已列差异评审，338、339 仍需覆盖完整客户端字段编辑、默认项目撤权与移动端交互。 |
| 302、316、320、335 | 本轮只补充本人资料时区回读或耗尽复核额度后的拒绝。保留各自的独立验收项，尤其是非本人身份、导出文件访问和邮件投递。 |

复跑下列两组需准备专用实验室和 Python requests。原有 `identity_factors.py` 继续使用独立 PyOTP 做交叉验证。

```bash
export L=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=gate60 ASTERING_LAB_DIR="$L"
for suite in identity_budget identity_timezones
do
  tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 python3 -Bu "tools/rewrite/$suite.py" || exit 1
done
```

## 本机复跑

先按 [身份验证环境说明](IDENTITY.md) 准备专用隔离网络、`.81` 镜像、合成基线、Python 依赖及构建。以下示例使用本次冻结版本。若已清理快照，改用本轮受测的构建目录名和前端路径，记录各自摘要。不要在 Python 优化模式下运行。

```bash
export L=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=gate55 ASTERING_LAB_DIR="$L"
export PYTHONPATH="$L/totp-bin/usr/lib/python3/dist-packages"
for suite in identity_contract identity_factors identity_links
do
  tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 python3 -Bu "tools/rewrite/$suite.py" || exit 1
done
```

执行浏览器组前确认 Nginx、OpenSSL 和 Playwright 已安装。示例中的 `pw-env`、`pw-gio` 和 `wk-browser` 是本机隔离动态库目录及 WebKit 启动器，在其他设备按本机实际位置设置。

```bash
export A3_WEB="$L/board/bundles/account131"
for spec in chromium-1366-0 firefox-390-0 webkit-320-0 chromium-1366-1 webkit-320-1
do
  (
    IFS=- read -r ENGINE WIDTH NO_CHANNEL <<<"$spec"
    export ENGINE WIDTH NO_CHANNEL
    export GIO_EXTRA_MODULES="$L/pw-gio/unpack/usr/lib/x86_64-linux-gnu/gio/modules"
    export GIO_USE_PROXY_RESOLVER=dummy GSETTINGS_BACKEND=memory
    if [[ "$ENGINE" != chromium ]]; then source "$L/pw-env"; fi
    if [[ "$ENGINE" == webkit ]]; then export BROWSER_PATH="$L/wk-browser"; fi
    tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/browser_accounts.py
  ) || exit 1
done
```

## 17 个身份接口的本机验收

2026-12-27 复核上述 303 至 307、322、328、329、331、334、337、347 至 351、364 共 17 个方法。签收范围限本机 HTTP 接口契约和受控数据副作用。设备 Cookie 与用户 SID 不能互换。查看和撤销会话限定当前账号，设备清除限定当前设备，其他会话保留。设置读取不接受客户端自行填充的服务商链接。重置或取消邮箱操作不影响他人。密码复核、双因素启停、刷新竞争均按实际数据库记录和令牌后续可用性核对。见上方逐项结果和故障注入记录。

`ASTERING_LAB_DIR=/opt/astering/worklogs/a3 python3 -B tools/rewrite/verify_records.py witness56 --extended --identity` 在 18 套校验中要求 539 个方法、服务端和状态码组合，其中身份接口额外要求 139 个组合。验证器核对冻结清单及每份脚本摘要。第 338 项只用于确认只读属性不会被写回，未签收该写入接口。另核对 gate60 的密码预算、Redis 双进程、TOTP 草稿、时区和身份库测试。此处签收不含真实邮件服务、第三方身份提供商、正式代理、实体手机、已热身旧服务进程的内存撤权缓存和持续运行验收。

## 实例公开配置与存活探测

[public_contract.py](../../tools/rewrite/public_contract.py) 在临时恢复的旧库和单独的 PG 18 容器复核 SDK 098/099。public83c 退出 0。对齐注册开关时，两端 v1 与 v2 的 22 个公开字段除版本号外一致。未登录以及带失效登录头均能读取公开启动配置，未签发 Cookie。另测关闭注册、评论、附件和邮件提醒。旧版法律链接保留配置原文，页面通过 [legalLink](../../web/src/core/instance.ts) 只接受无身份信息的 HTTP/HTTPS 链接。初次断言曾误将网页的过滤职责归给配置接口，已按客户端与旧版实现校正。

专用临时 PostgreSQL 启用 pg_stat_statements，24 次并发 HTTP 探测合并为一次 SQL 就绪查询。仅测试数据库结束后，再发 24 次均为 500，未返回连接串或实验密码，公开配置仍可用。OIDC 发行方的可用性另见隔离 TLS 测试。生产中不停止数据库。

## E139 设备内切换与当前标签

此前候选版在其他标签清除旧账号后停在登录页。现在只有用户明确选中已记住的账号，其他普通标签才会在清除会话、路由状态和缓存后，用当前浏览器 Cookie 重新向服务端恢复身份。账号退出、撤销、主动记住账号和旧客户端无法确认的变更通知仍走原有清理行为。新通知只包含随机标记和切换意图，两个通知通道按同一标记去重。等待中的旧请求和已卸载的表单无法回写新会话。

| 证据 | 范围 |
| --- | --- |
| `account-flow-devices-390-d`、`account-flow-devices-1440-d` | .81 与候选各在独立合成库、真实 HTTPS 和两个标签上通过。第二标签在原文档中清除旧账号并恢复所选账号。切换与续期的 SID 一致。两条兼容路径的 Secure HttpOnly 刷新 Cookie 一致，逐一忘记和全部退出后设备凭证与刷新 Cookie 清除 |
| `account-flow-devices-race-both-a`、`account-flow-devices-race-storage-a` | 候选常规通道及仅 storage 的两次验证。第二标签禁用 Web Locks 以实际构造晚到的资料响应。连续切换期间清除旧资料和未保存表单，重读失败时保持旧资料不可见，主动重试只请求一次。未产生表单写入 |

`account-flow-switch-c` 构建和类型检查成功，Svelte 为零错误、零警告。两个针对性单测文件共 27 项通过，覆盖同一通知的两种到达顺序、过时的切换通知及认证请求失效。前缀为 `account-flow-devices-390-c` 的试跑触发了临时服务按来源 IP 的 429。最终为同一回环 IP 的高频实验使用既有合成凭据速率配置。原有失败、退避与重试场景仍由上方安全测试覆盖，正式配置没有变更。

```bash
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/account_flow_devices.py account-flow-switch-c account-flow-devices-review 390
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/account_flow_devices.py account-flow-switch-c account-flow-devices-race-review 390 \
    --version candidate --race --channel storage
```

## 2026-12-29　快速返回、第二标签页和旧浏览器

[HTTPS 延时代理](../../tools/rewrite/resume_browser.py)只在一次可控的登录续期已经由真实服务提交后扣住响应。服务、临时库、证书与空白浏览器配置独立。脚本没有读取服务器的会话机密来伪造登录。例行检查只打印状态码、计数和断言结果。

- gate224 的 `resume-226base2` 在进入关于页面后直接返回原来的模型设置页，续期响应丢失。服务器的第一次续期成功，下一次收到 401。`resume-227first` 与 `resume-227ackff` 单加 keepalive 仍未解决。`resume-229switch2` 另证实，关闭一个仍在续期的标签页后，另一个窗口换号成功，重载却回到原账号。
- pw237 的 `resume-237c`、`resume-237f` 和 `resume-237m` 通过。分别是 Chromium 延时 950 毫秒、Firefox 和 WebKit 延时 420 毫秒，均为 320 × 740 模拟触屏。浏览器按返回后再硬刷新，只发生一次实际登录，私有接口没有进入 Cache Storage。第二次故意关闭仍在续期的页面，扣留响应 1.5 秒，同时发起记住和切换。两次写入均发生在响应放行之后。刷新保留访客的独立账号，打开原有私有看板得不到卡片。数据库在测试结束时有两个会话。后两项关闭了文档的 Web Locks 接口，服务工作线程仍可使用其自身接口。另在离开时释放真实头像提供者响应，旧页没有继续发起下一次图片读取。
- `secure235b` 与 `profile235r-2` 曾在第二标签页出现 WebKit 文档退出期间的网络错误。`secure236b` 将该时序固定下来，令新用户资料在离开时返回，证实即将退出的页面又发起了站点配置请求。修复后 `secure237a` 在 WebKit 390 宽验证该请求为零，`secure237b` 在 Chromium 320 宽真实取消离开提示，原标签成功完成切换。二者还验证忘记账号、退出本浏览器全部账号、另一个浏览器会话保持有效。
- `secure235noany` 仅去掉 [AbortSignal.any](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/any_static) 即可重现登录 POST 200 后看不到当前账号。`secure236a` 的 Chromium 320、`secure236c` 的 Firefox 390 及上述 `secure237b` 均已通过相同缺失条件。兼容函数仅在浏览器没有原生实现时安装。Node 24 独立检查组合 5000 份请求信号，保留其中一份，强制回收后父信号监听数从 5000 降到 1，注销后为 0。该实验说明引用可释放，不能据此推算真实手机的内存曲线或回收时机。支持范围仍需 ES2022、WeakRef、FinalizationRegistry 等基础能力。
- `w235u` 的客户端、导航和登录协作四组共 43 项，`ab236u` 三项，均已通过。不能将浏览器模拟当成实体手机验收。私密模式禁用服务工作线程、系统杀死浏览器、代理截断响应仍可能需要重新登录。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/resume_browser.py "$A3_WEB" webkit --delay 420 --switch --no-locks --avatar-race
PROFILE_ON_EXIT=1 ENGINE=webkit WIDTH=390 tools/rewrite/lab run python3 -Bu tools/rewrite/browser_accounts.py
PROFILE_ON_EXIT=stay ENGINE=chromium NO_CHANNEL=1 NO_SIGNAL_ANY=1 WIDTH=320 tools/rewrite/lab run python3 -Bu tools/rewrite/browser_accounts.py
```

运行全套前端单测时，`vit237-all` 的 1420 个断言用例虽通过，但模拟窗口因空闲期卸载未注册的事件处理器产生了 16 个未捕获异常，退出码 1。按实际订阅状态清理后，`vit237-all2` 为 128 个文件、1420 个用例、退出码 0。`install237a` 另用 Chromium 1366／390 检查安装更新、旧页草稿和回到 .81，确认缓存继续只命中公开静态资源。
