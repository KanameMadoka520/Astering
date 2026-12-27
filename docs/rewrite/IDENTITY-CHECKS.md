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

- 旧端[本人改密](../../pkg/models/user_settings.go)删除登录会话。双向测试额外放置一条合成的旧重设令牌，旧端改密后剩余 1 条，Rust 的[改密事务](../../server/crates/identity/src/credentials.rs)剩余 0 条。保留 Rust 更严格的撤销，已修改密码的用户若仍需要重设须重新申请。此检查核对的是持久化记录数量，没有将数据库中的合成标识当作可用凭据。
- 旧进程可短时缓存已验证的 SID。测到撤销立即反映在共享数据库、设备列表和刷新操作，不推断旧进程对已热身 JWT 同样零延时拒绝。切换前停止旧进程并排空缓存，回退还需满足 [TOTP 迁移约束](IDENTITY.md)。
- 设备和因素脚本仅为同一轮集中创建合成登录而调高临时匿名与刷新速率上限。限速单独由[请求预算测试](../../tools/rewrite/traffic_http.py)验证。真实跨节点部署还需检查代理信任边界与二次认证预算，双因素集群需按 [跨进程复验](../../server/crates/identity/tests/replay.py)验证共享状态与降级保护。
- Android WebView、分区 Cookie、系统验证器扫码、正式代理、真实提供商、多人邮件收件与长稳运行仍须按部署条件单独验证。合成环境不会向真实收件人发信。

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
