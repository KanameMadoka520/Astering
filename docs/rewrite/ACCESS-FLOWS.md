# 登录、注册与会话浏览器验收

对照隔离的 `.81` 和 `gate126`。候选基线为 `pw129`，后续分别使用 `access-flow-b` 验证令牌、`access-flow-c` 验证 OpenID、`access-flow-d` 验证注册后登录和 `access-flow-e` 验证受限的续期判定。每次运行从参考数据恢复新库，浏览器访问回环入口。账号、项目、邮箱、授权客户端和回调均为合成数据，邮件投递到本机 SMTP 接收器。浏览器记录只包含流程阶段与必要的状态码，截图会遮盖已填写的密码控件。授权凭证、邮件凭证和动态验证码仅在进程间临时传递。

| 矩阵 | 已验证的路径 | 证据与边界 |
| --- | --- | --- |
| E140 / W031 | 两版从 URL 预填名称及 `tasks:read_all`，真实签发后能读任务，访问其他范围被拒绝。刷新后的列表和浏览器存储均无新签发的密钥。注入撤销 500 后确认框保持开启，原令牌尚可用，明确重试后真实撤销。第二页经刷新保留，列表请求失败时显示错误状态 | `access-flow-tokens-h`。旧版桌面 1366 px，候选 320 px。失败响应由测试注入，签发、使用、翻页与撤销重试由真实服务处理 |
| E141 / W009 | 两版各在浏览器时钟领先和落后 20 分钟时重新登录，并在每种偏差下连续重载三次。每次都能取得对应账户的个人资料。旧版的新鲜 JWT 连续重载时续期 0 次，3.0 每个新文档从 HttpOnly Cookie 建立内存会话，3 次续期均返回 200 | `access-flow-login-f`。只移动浏览器时钟，服务器时钟保持真实 |
| E142 / W002 | 上一轮双版验证同名原件独立回收、恢复、末页保留处理结果、丢失回执后无自动重放。密集网盘专项覆盖同页切换视图保留选择、翻页与筛选清空选择 | `drive-flow-batch-review`、`drive-flow-network-d`、[密集网盘验收](DRIVE-DENSE.md)。六种旧版场景中的批量分类、置顶、修改并发与部分成功组合仍需逐项对照 |
| E143 / W012 | 双版创建账号后实际发出确认邮件，未确认时正确口令返回 412。打开合成收件箱中的链接激活，重复使用返回 412，随后正确登录 | `access-flow-registration-j`。候选还验证 320 px 两次密码不一致的表单校验与地址中凭证清理 |
| E144 / W009 | 无会话打开受保护项目显示入口；错误用户名和密码均返回 403/1011；正确登录后回到原项目。候选空表单无登录请求，成功后登录表单退出 | `access-flow-login-f`。缺少续期 Cookie 的过期迁移由下方会话专项覆盖 |
| E145 / W009 | 两版普通退出撤销当前登录并清理浏览器项目历史。第二账号在同一浏览器登录后，服务器拒绝读取主账号私有项目，页面及本地缓存无该项目。候选额外走完记住账号、跨标签切换、移除与独立设备存续 | `access-flow-logout-i`、`access-flow-remembered-c`。记住账号专项用 390 px 浏览器和本机 HTTPS，验证两个 Secure HttpOnly Cookie |
| E147 / W078 | 匿名直达授权和已登录后粘贴入口两种路径，双版真实授权本机回环客户端，核对授权状态并用 PKCE 换得该用户的令牌。候选在用户主动同意前保持本机回调为空 | `access-flow-authorize-e`、`access-flow-authorize-j`。后者记录旧版匿名入口因 `ERR_NETWORK_CHANGED` 的安全读取重试。本机回环监听器接收回调 |
| E148 / W077 | `.81` 与候选通过同一受控 HTTPS 发行方使用实际回调接口。候选沿用 `.81` 的 SID、用户和团队，回滚仍可用候选凭证，发行方撤回组后旧版移除团队授权。修复后 Chromium、Firefox 和 WebKit 均完成 TOTP 重启，并回到原日历日期和视图 | `access-flow-oidc-legacy-a`、`access-flow-oidc-pw129-c`、`access-flow-oidc-access-flow-c-c`。修复前 Chromium 在回到原页面的断言失败。旧版对照为真实 HTTPS 回调接口，候选浏览器的发行方页面由测试桥接，本机 Dex 实例未测 |
| E149 / W010、W011 | 双版从真实本机 SMTP 邮件设置新密码、拒绝凭证重用并撤销此前会话。候选空凭证回登录，畸形凭证显示明确错误 | `account-flow-recovery-e`、`account-flow-recovery-final`，详见[个人设置与认证验收](ACCOUNT-FLOWS.md) |
| E150 / W012 | 双版无邮件环境重复用户名被拒，合成用户完成注册后自动进入已登录状态。候选从原生授权入口打开注册，成功后继续停在原应用的确认授权页面。既有专项验证公共注册关闭和团队邀请注册 | `access-flow-public-signup-i` 记录修复前候选须再次手输同一口令，`access-flow-public-signup-j` 验证修复。每种配置对一次有效注册发一个注册请求、一次登录尝试。关闭和邀请参见[注册契约](ENTRY-CHECKS.md)与[团队邀请](MANAGEMENT.md) |
| E151 / W009 | 服务端 14 秒真实 JWT 验证双版过期和独立会话撤销均返回 401/11，过期可续期，撤销后续期返回 401/16002。候选真实过期时列表请求出现 401 后 200。模拟普通 401/1002 在改动前读两次并续期一次，改动后只读一次且不续期。续期判定限 JSON 且最多解码 4 KiB | `access-flow-sessions-b`、`access-flow-sessions-h` 和最终的 `access-flow-sessions-k`。`access-flow-unit-e` 核实并发拒绝共用一次续期、HTML 与超限 JSON 沿原错误路径、写入无透明重发、判断结束后尊重中止信号、关闭旧会话中止未完成重读 |

OpenID 在进入合成发行方前保存站内目标。保存的是原页面的路径、普通查询和已知锚点，清除登录凭证参数，拒绝协议相对和含反斜线的目标。设备授权参数仅经本应用的授权入口处理。需要再次发起授权以完成两步验证码时，保留这份目标。

个人令牌撤销遇到未知回执时保留同一确认对话框，用户可以核对列表或明确重试。服务端确认令牌已不存在时，对话框结束并显示对应结果。

注册响应当前仅返回用户记录，没有提示是否需确认邮箱。注册完成后尝试一次登录，收到 1012 时在成功状态中提示查收确认邮件。登录请求未完成时保留返回入口。浏览器表单在首次注册成功后清除两处密码字段。

`access-flow-types-e` 为 0 错误、0 警告，`access-flow-unit-c` 的 54 项测试通过，补充上限和中止后 `access-flow-unit-e` 的 30 项针对性测试通过。`access-flow-login-j` 受实验主机网络变化影响，候选通过两种时钟偏差，旧版落后流程等待超时。上表 `access-flow-login-f` 已完成双版全部对照。双文档切换的追加脚本 `access-flow-cutover-c` 准备静态资源时停止，桥接白名单缺少现代包中已哈希的表情 JSON。`access-flow-cutover-e` 实测旧版 446 个和候选 233 个经过校验的合并资源，表情 JSON 的 MIME、未压缩与 gzip 响应字节、`Vary`、`nosniff` 与缺失 404 均通过。该脚本随后在 `.81` 初始项目 `reference-tasks` 停止，尚未进入迁移阶段。

## 复验入口

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/access_flow.py access-flow-e access-flow-review chromium login
tools/rewrite/lab run python3 -Bu tools/rewrite/access_flow.py access-flow-e access-flow-mail-review chromium registration
```

同一驱动可选 `sessions`、`tokens`、`logout`、`authorize` 与 `public-signup`，并可用 `--version` 指定一版。每次使用新的证据目录。浏览器锁与当前实验环境按仓库验收说明配置。主机网络重建期间记录 `ERR_NETWORK_CHANGED`，仅重试无凭证的初始读取。涉及一次性凭证的访问与写入保持由使用者明确执行。

## 保留旧标签页时切换与回退

在 gate127 与 pw135 的合并静态目录上重跑 [expired_browser.py](../../tools/rewrite/expired_browser.py)，`revive135`、`revive135-f`、`revive135-w` 退出 0。Chromium、Firefox、WebKit 中三组真实 .81 标签以及第四组即将过期的会话均进入了独立 Rust 站点。匿名、服务不可用的 503、验证途中切回前台、主动撤销、启动时已撤销、过期、待删除账号取消和停用八段均通过。首次 `access-flow-cutover-e` 在旧版项目页的超时没有稳定复现。

[跨版写入](../../tools/rewrite/browser_cutover.py)在临时 PostgreSQL 库、同一回环 Nginx、两个页面与独立文件根下进行。保留 .81 前端连接新版，写入第一条任务并原地转到日历，随后保留新版前端连接 .81，再写一条并转日历。服务切换期间确认 GET、POST 都返回不可缓存的 503 及 Retry-After。检查两个标签同步注销、服务端两笔任务只各出现一次且位于预期栏目。pw137 与 gate127 的 `move137r`、`move137s`、`move137t` 和 `move137u` 均退出 0，覆盖 Firefox、WebKit、Chromium、两端主动退出、启用和禁用 Service Worker。该流程复用同一临时库验证跨版 API 兼容；[独立副本与数据库回退](ISOLATED-RECOVERY.md)另行验证。

`move136a` 与 `move137e` 记录了 Chromium 日历 GET 已返回 200 后的 `net::ERR_ABORTED`。首次推测与 .81 Worker 有关，禁用后 `move137q` 仍出现。为区分已读完的响应与真实中断，[脚本](../../web/tests/cutover.mjs)只对 Chromium 向 .81 读取日历的 200 响应逐页核对。实际 SDK 解析结果为 94 页、4,677 条，页码连续，每页只请求一次，任务 ID 唯一，页面计数完全一致。禁用 Worker 时有 8 条此类告警，经 Worker 时有 21 条，两组都满足完整性判定。Firefox 和 WebKit 均为 0。没有更改正式页面的网络处理。其他中断、非 200、缺页、重发、重复或计数不符仍判失败。早先 `move136b` 一次项目读取中断单独保留为失败。

## W077 / E148 发行方真实浏览器跳转

Chromium 实际离开站点，到达隔离 HTTPS 发行方的登录表单。错误口令由发行方的真实表单拒绝。正确提交产生 HTTP 303，随后的应用回调完成一次换码，并创建一个合成账号。320 像素的候选版还返回原先带日期与视图参数的日历。浏览器按各自的公钥固定应用和发行方证书，服务端独立校验发行方的信任链。登录入口、发行方表单和回调均由真实服务返回。

| 证据 | 范围 |
| --- | --- |
| `account-flow-openid-320-c` 与 `account-flow-openid-320-candidate-c` | .81 和候选各用一份实验库在 320 像素通过，分别保留真实发行方及认证后的截图 |
| `account-flow-openid-1440-c` | 1440 像素双版通过，账号资料与换码回执来自真实站点 |

早期 `a`、`b` 记录保留旧版登录入口检测失败。最终驱动在启动浏览器前读取服务公开配置，并通过按钮的可访问名称寻找合成发行方。外部 Dex 部署与生产身份源仍需独立验收。登录时的两步验证补充见已有 `oidc_browser.py` 三引擎证据。

```bash
export PYTHONPATH="$L/totp-bin/usr/lib/python3/dist-packages"
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/account_flow_openid.py labels-flow-fix2 account-flow-openid-review 1440
```

## 拒绝授权后的续登录

`openid-denied-legacy-b.log` 记录 `.81` 从真实 HTTPS 发行方收到 303 授权拒绝，展示 `access_denied`，回到登录页后可重新发起授权。`openid-denied-candidate-b.log` 记录同一真实回调在改前候选被归为无效链接。改后的候选以原发行方、一次性状态和有效期核对拒绝。只显示本站文案，去掉地址中的回调字段，不把发行方的说明或目标带入登录页，也不发任何换码请求。320 像素时焦点移到拒绝提示，发行方按钮同时进入视口。重新选择发行方后，新的授权只换码一次。候选回到原日历的日期与视图，另外一次由本地账号密码进入原日历，发行方不收到换码，数据库也没有因此创建外部账号。

`account-flow-openid-denied-f/{legacy,candidate}/00-access-declined.png` 和 `account-flow-openid-fallback-f/candidate/02-authenticated-local-calendar.png` 记录双版及候选本地登录，退出码分别见 `account-openid-focus-f-denied.exit` 和 `account-openid-focus-f-fallback.exit`。单测覆盖重复参数、错误发行方、错误状态、过期、一次使用和外部说明不可见。`account-openid-totp-c.log` 用 gate193 在 Chromium、Firefox 和 WebKit 重跑真正的 TOTP 挑战、重新授权与同账号回读，均通过。

E167 的 360 像素登录子场景在 `.81` 与 gate138 的 Chromium 上操作实际登录表单。输入框和提交按钮均在视口内，触屏提交得到 200，服务端账号与登录结果一致，工作台不再出现登录表单。屏幕记录在 `access-flow-mobile-login-c/{legacy,candidate}/360-login-{form-filled,workspace}.png`，输入的口令已遮盖。未改动模型选择、Worker 更新或 Android。

```bash
export ASTERING_TEST_PROFILE=gate193
export PYTHONPATH="$L/totp-bin/usr/lib/python3/dist-packages"
tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_openid.py account-openid-focus-f account-flow-openid-denial-repro 320 --denied
tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_openid.py account-openid-focus-f account-flow-openid-fallback-repro 320 --denied --version candidate --local-after-decline
export ASTERING_TEST_PROFILE=gate138
tools/rewrite/lab run python3 -Bu tools/rewrite/access_flow.py account-openid-mobile-c access-flow-mobile-repro chromium mobile-login
```

## 2026-12-29　外部登录恢复旧书签

用 `.81` 路由源文件中 85 个字面量与现有样本核对，直接导航原本均可识别。登录另用前缀清单，导致 8 个旧入口返回首页，包括两种导入、自动化、三个团队入口、关于和工时。额外覆盖通知、无编号自动化、带尾斜杠的工时。修复后按照现有站内路由判断，只接受明确支持的工作区页面。公开展示、访客片段、账户回调使用各自入口，原先的参数清理、受限锚点和原生授权请求解析保持不变。

- 初次运行漏设上文的测试依赖目录，没有发起登录。`oidc-bookmark-332oldb-team` 在 `pw332aqa` 与内部 TLS 发行方上实证从团队页登录后回到工作台。
- `pw333red-unit` 复现，共 11 个样例丢失。`pw333greenall-unit` 3 个文件、38 项通过。改版 `pw333b` 中团队目录与顶栏各有一个 identity 元素。测试改为精确定位顶栏按钮，并兼容原账户的中文目录名称。早期失败日志保留。
- `oidc-bookmark-333bc-team` 验证 320 宽真实发行方登录，`oidc-bookmark-333b-retry` 验证 1440 宽拒绝授权后重试返回自动化，`oidc-bookmark-333bd-local` 验证拒绝后本地登录回到团队，`oidc-bookmark-333b-calendar` 验证原日历日期和视图。均退出 0。

复跑使用上面的 `PYTHONPATH`、独立候选与新的证据目录。给 `account_flow_openid.py` 附加 `--version candidate --bookmark teams` 或 `--version candidate --bookmark automations --denied`。本地登录回退另附加 `--denied --local-after-decline` 并选择 320 宽。
