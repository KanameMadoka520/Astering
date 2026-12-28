# 站点模块开启和关闭的对照

将 Rust 的 `ASTERING_MODULES=none` 与 .81 未启用对应功能的服务对照，再用 Astering 默认模块验证实际操作。这两套测试各自创建合成实例。旧版的授权状态和遗留数据库记录不变。客户端读 `astering_modules`，旧版字段 `enabled_pro_features` 的值为空数组。以下 24 个 SDK 操作都要求有关闭对照、正常路径和权限测试。

| SDK | 范围 | 关闭时的边界 | 启用后的独立证据 |
| --- | --- | --- | --- |
| 001–003、007 | 管理邀请及团队选择 | 不提供入口。无权访问或未登录都无法读写 | [签发和领取](../../tools/rewrite/management_contract.py)检查团队权限、有效期、上限、最后一个名额竞争、撤销、角色变化 |
| 004–006、008–014 | 站点概览、项目归属、用户管理 | 列表和写操作均不返回业务内容。持有项目所有权不能获得管理权限 | [站点管理](MANAGEMENT.md)含归属、角色、账号状态、改密、回环邮件、操作记录 |
| 100 | 公开邀请核验 | 失效、空或未知值返回 404 和 2005。关闭或开放普通注册都不能用无效邀请创建账号 | [独立访客](../../tools/rewrite/management_browser.py)预览、注册、加入团队、链接撤销后保留成员 |
| 160、243、290–296 | 项目与任务工时、个人工时、计时器 | 统计和记录均不可见，项目分享不授予管理权限，旧计时记录保持原样 | [工时](TIME-CHECKS.md)覆盖起停、修订、删除、并发、个人范围、权限收回及计时事件 |

## 复跑与隔离

从仓库根目录使用准备好的实验室。入口为 [feature_gates_contract.py](../../tools/rewrite/feature_gates_contract.py) 和 [浏览器脚本](../../tools/rewrite/feature-gates/test.mjs)。`A3_WEB` 指向实验室中有构建清单的独立前端目录，`GATES_EVIDENCE` 须在实验室内。浏览器测试使用回环端口 13456。

```bash
source ../tools/env.sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate107
export A3_WEB="$L/pw105-web" GATES_EVIDENCE="$L/feature-gates-local"
tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/feature_gates_contract.py http
tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/feature_gates_contract.py browser
```

HTTP 测试仅使用合成参考库的一份一次性副本及本轮私有文件目录。每端各自通过公开注册创建两名普通用户，再创建私有项目、任务、只读分享和只能读取令牌权限目录的 API 令牌。脚本仅为本轮用户和任务写入一行无结束时间的历史工时样本，用于验证拒绝请求没有泄漏、结束或删除该记录。所有会话注销、分享及令牌撤销均通过常规 HTTP 操作完成。比较请求前后所有业务表的完整行摘要、序列状态与文件内容。

两端的批量 HTTP 和浏览器复验沿用 [注册契约](ENTRY-CHECKS.md) 的一次性进程选项。匿名请求计数预算设为 90，关闭邮件发送，未调整共享配置。部署默认值的限流和代理来源检查由 [traffic_http.py](../../tools/rewrite/traffic_http.py) 单独覆盖。

## 响应矩阵

每个服务执行 8 × 24 个正常格式请求和 2 × 24 个参数错误请求。公开邀请检查、附加注册和功能关闭请求另计。两端没有返回受限数据。以下数字均为 HTTP 状态码，斜杠后为业务错误码。

| 请求身份 | .81 管理 | Rust 管理 | .81 工时 | Rust 工时 |
| --- | --- | --- | --- | --- |
| 匿名、已注销会话、权限范围不符的令牌、已撤销的令牌 | 401 / 11 | 401 / 11 | 401 / 11 | 401 / 11 |
| 本人和另一名普通用户 | 404 | 404 | 404 | 404 |
| 只读项目分享访客 | 404 | 401 / 11 | 404 | 404 |
| 已撤销的项目分享 | 404 | 401 / 11 | 404 | 400 / 13003 |

上述分享差异保留。Rust 的管理接口要求真人会话，工时请求还会验证分享当前是否有效。这里的撤销是应用会话、API 令牌和分享链接的撤销。

[邀请处理器](../../server/crates/identity/src/invites.rs) 此前会在身份检查前返回分页或路径编号解析失败。首轮 `feature-gates-probe1.log` 中 SDK-001、003、007 对这类请求返回 400。修复仅延后提取错误的返回时机，沿用原有的登录、模块和角色校验。错误 JSON 的公开邀请核验维持 400。

## 客户端观察

- 浏览器使用 .81 内置 Vue 与独立 Svelte 构建，分别连接 .81、Rust。先在 .81 的临时库公开注册两个普通账号，再把这份合成库还原到新的 Rust 专用临时库。各自绑定独立文件目录。浏览器访问 .81 时普通注册开放，访问 Rust 时关闭。回环代理转发真实 HTTP 和 WebSocket，阻断非同源请求，没有模拟接口返回。
- 1366×860 使用英文账号，320×680 使用中文账号。浏览器语言与账号偏好一致，按语言断言提示。手机端实际点开和关闭导航抽屉。旧端点开账户菜单，新端从账户菜单进入设置。要求能看到普通入口，且页面中没有管理和工时链接。
- 每组检查五个深链，覆盖 `/admin`、`/admin/users`、`/admin/projects`、`/admin/invite-links`、`/time-tracking`。Vue 展示页面不存在，Svelte 提示账号或站点不可用。均不应发起受限管理与计时请求。
- 无效邀请片段会从地址栏移除，也不能出现在请求地址和 Referer。浏览器不应展示密码表单。Svelte 另用 Enter 键重试邀请和站点权限检查。新旧客户端只在 Chromium 实测，触屏为模拟视口。截图暂停动画，检查页面无横向溢出。
- 仅在加载脚本明确收到 `net::ERR_NETWORK_CHANGED` 且未发现脚本 HTTP 错误、页面异常、受限请求或邀请片段外泄时，允许对应前后端组合整体重跑一次。日志写入组合、视口、路由和中断的脚本数量。断言失败、业务接口报错和普通超时不重试。

## 本轮证据

2026-12-28 在实验室的 `astering:v2.7.1-aster.81` 和冻结的 `gate107` 上执行。日志与退出码均位于 `$L`。HTTP 对照中每端的正常请求和参数异常请求合计 240 次。另有普通注册开放时 4 次邀请拒绝、关闭后 5 次注册或邀请拒绝。两端共 498 次。每次快照涵盖 120 个数据库表和序列对象以及一份临时文件，四轮前后摘要均相同。

| 项目 | 证据 |
| --- | --- |
| 普通构建和静态检查 | `gate107-build.exit`、`gate107-clippy.exit`、`gate107-test.exit`、`feature-gates-checks4.exit` 均为 0 |
| 双端 HTTP | `feature-gates-gate107c-http.exit` 为 0，SDK-001、003、007 的错误分页或编号在匿名请求返回 401，普通用户返回 404 |
| 浏览器 | `feature-gates-gate107d-browser.exit` 与 `feature-gates-gate107d.exit` 为 0。4 个前后端组合共 8 组、40 次深链访问，在独立时段完成，未触发重试 |
| 结果明细 | `feature-gates-gate107c.log`、`feature-gates-gate107d.log`、`feature-gates-gate107d/` 中的 36 张截图。两份日志中二进制、邀请处理器、两个脚本、构建清单的 SHA-256 一致 |
| 证据核对 | `feature-gates-evidence1.exit` 为 0，核对构建及测试退出码、输入哈希、四轮持久化检查记录、组别和截图尺寸 |
| 后端二进制 | `ad5c4b38c035f84cf5710eda4a25cc7c45b02fcb4a1c7e2645789fd00a6ffabe` |
| 前端构建清单 | `18f73722d2d1c25224a2882f04cf17f7099d8793dd38fde4be286aef7e7790e1` |

测试脚本于北京时间 16:34:31 冻结。HTTP 和浏览器分别采用上述单项结果。保留调试轮次的退出码，以下浏览器轮次退出 1，均未计为浏览器通过。

- `feature-gates-ui2` 在浏览器结束后未关闭代理上游连接。停止该轮私有代理，增加双端套接字清理，并对复用连接仅登记一次清理回调。
- `feature-gates-gate107a` 与 `feature-gates-gate107b` 在 Vue 连接 .81 时等待拒绝页面超时。第二轮截图显示启动模块加载失败。后续诊断 `feature-gates-ui4` 记录了 39 次脚本 `net::ERR_NETWORK_CHANGED`，前两轮未记录具体的浏览器网络错误码。
- `feature-gates-ui5` 在 Svelte 访问 Rust 手机端的邀请重试时收到 429。该轮 Rust 临时实例使用默认匿名请求预算。之后对齐本轮两个临时服务的测试预算，并分别准备英文和中文账号，避免同一账号的语言偏好覆盖浏览器语言。
- `feature-gates-gate107c-http.exit` 单项通过。同轮浏览器的 Vue 与 .81 组合连续两次发生网络变化，分别有 3 和 12 个脚本请求被中断，`feature-gates-gate107c-browser.exit` 和总退出码均为 1。

## 其他证据与限制

[原管理互通](../../server/crates/app/src/admin/interop.py)和[工时互通](../../server/crates/app/src/time_entries/interop.py)通过关闭模块复现历史拒绝响应。开启的检查使用真实 Rust 服务和独立合成数据，按原请求方式与状态码记录。复跑索引加 `--group modules`，不能只把管理后台加载或未授权的响应视为通过。旧端的付费服务没有参与新模块实现或验收。
