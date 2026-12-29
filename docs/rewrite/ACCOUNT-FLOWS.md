# 个人设置和认证浏览器对照

测试对象为 .81 的生产构建与 3.0 候选。每次恢复同一个合成快照到独立临时库，再启动本机回环服务和隔离的浏览器上下文。找回密码与邮箱变更通过本地 SMTP 接收实际发送的邮件。截图使用合成图片和地址，凭证、动态码和二维码只留在当前测试进程中。

## 浏览器差异

- 头像上传默认保留所选原件，其中可能包含 EXIF 和拍摄位置等元数据。裁剪与转换为 WebP 可独立选择。文件选择器显示当前动作与所选文件，保留原生文件控件和键盘焦点。顶栏在保存后更新当前会话头像，请求 64 像素档。默认头像与加载失败显示首字母，访客沿用独立的共享顶栏，截图脱敏显示匿名符号。脱敏或切换账号会释放先前头像的对象地址。
- 新地址确认前继续显示当前邮箱。确认邮件在另一个标签页处理后，返回设置会重新读取当前账号，保留正在编辑的地址草稿并移除过时的待确认提示。重发到达冷却限制时，页面提示等待一分钟。
- 直接打开不带凭证的 `/password-reset` 会回到 `/login`。显式提供的畸形凭证显示无效链接状态，有效凭证仍由原有流程消费并从可见地址移除。
- 两步验证的原生输入格式改为正确的六位数字。此前 Svelte 将输入的量词 `{6}` 当作模板表达式，浏览器据此阻断启用和关闭动作。五位输入由表单阻止，错误六位码提交后被服务拒绝，正确动态码可完成启用与关闭。

## 复验方式

`tools/rewrite/account_flow.py` 支持 `avatar`、`email`、`password`、`recovery`、`general`、`general-retry`、`privacy`、`factor` 和 `bark-form`，每个场景均可指定一个版本。浏览器测试代码位于 [account-flow.mjs](../../web/tests/account-flow.mjs)。

```bash
ASTERING_TEST_PROFILE=gate116 tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow.py account-flow-i account-flow-local chromium avatar
```

日志与按版本归档的合成截图在 `$ASTERING_LAB_DIR`。同名 `.exit` 记录退出码。实验主机创建旧版容器时偶发 `ERR_NETWORK_CHANGED`。只有没有凭证的只读页面导航会因此重试。

| 对照项 | 浏览器场景与证据 | 范围 |
| --- | --- | --- |
| W010、W011 / E149 | `account-flow-recovery-a` 记录修复前 3.0 的空路径差异。`account-flow-recovery-e` 双版验证真实邮件链接重置、拒绝重复凭证及旧会话撤销。3.0 另验证清除地址中的凭证和畸形链接状态 | 本机 SMTP 只接收合成域名 |
| W021 / E152 | `account-flow-avatar-before-b` 复现候选默认裁剪。`account-flow-avatar-j` 双版验证原件字节、显式裁剪生成的 WebP、同页顶栏更新。候选另验证访客、截图脱敏、头像读取 503 和切换账号。`account-flow-avatar-firefox-j` 与 `account-flow-avatar-webkit-j` 通过原件、WebP 与顶栏显示复验 | 503 由浏览器测试注入。WebKit 的原件字节通过下载网盘原件核实。外部头像服务与实体 Android WebView 未接入 |
| W027 / E159 | `account-flow-email-b` 复现候选确认成功后原设置页仍显示旧地址。`account-flow-email-e` 双版验证错误密码、待确认旧地址、重发冷却、取消和新地址确认 | 候选通过真实服务重新读取，Chromium 由测试触发前台事件。旧版刷新页面后核对当前地址 |
| W028 / E043、E152、E174 | `account-flow-general-d` 双版验证名称、周首日、星辰主题、语言以及保留另一会话并发写入的偏好。`account-flow-general-clients-a` 另验证有未保存内容时保留编辑或放弃，切至登录设备，再通过浏览器返回已保存的常规设置 | 320 和 1440 视口以及放弃修改确认。旧版在主机网络变化时重试一次初始只读导航。项目背景与实体手机未包含在本场景 |
| W028 / E152 | `account-flow-general-retry-b` 在 320 像素验证保存被 503 拒绝时保留草稿，手动重试成功而随后的账户读取失败。另一设备再保存同一名称与周首日，旧版刷新、候选点击「重新读取设置」都只读取新值。 | 两版各有一次受阻请求和一次真实成功 PATCH。候选改前把成功后的读取失败当作保存失败，仍可重复提交。改前 `account-general-retry-a.log` 的候选断言失败，改后 `account-general-retry-b.log` 双版通过。 |
| W028 / E152 | `settings-receipts-general-reread.log` 双版通过 320 与 1440 两个独立会话。第一端实际提交名称，浏览器代理用 HTML 408 替换成功回执。第二端再保存新名称与周首日。新版锁住当前草稿并提供「重新读取设置」。首个读取遭遇 503 后仍可读，成功后显示另一端的新值。旧版通过刷新读回。 | 两版各从第一端只发出最初的一次 PATCH。改前 `settings-receipts-general-base2.log` 证实再次点击保存会覆盖另一端的名称。截图在 `settings-receipts-general-reread/{legacy,candidate}/`。8 项偏好单测见 `settings-receipts-unit.log`，涵盖已确认输入、冲突字段和仍可保留的不同字段。 |
| W028 / E152 | `settings-receipts-general-gateway-final.log` 用真实 PATCH 成功后替换为 HTML 503 复验，结果与 HTML 408 一致。改前 `settings-receipts-general-gateway-base.log` 证实反复提交能覆盖另一端的新名称。当前遇到 5xx 先读回。界面仍允许用户调整被服务端明确拒绝的输入。 | `settings-receipts-existing-gateway.log` 另将首个 PATCH 在提交前拦下并返回 JSON 503，候选读回后保留未提交的草稿，用户明确重试才提交。真实提交后的读取再次失败，继续只读回，未重复写入。 |
| W021 / E152 | `account-views-b-avatar-modes.log/.exit` 双版验证原 `settings.spec.ts:5,58` 的两种组合。390 的默认未裁切图像通过显式 WebP 编码保存，独立下载原件为 350 × 210 WebP。320 显式裁为方形，按原格式发送并独立回读 PNG，.81 为 168 × 168，候选为 210 × 210。 | 双版各两次 PUT，核对实际请求编码头及网盘原件字节，并看到顶栏两次更新和冷重载头像。截图在 `account-flow-views-b-avatar-modes/{legacy,candidate}/{390-avatar-uncropped-webp,320-avatar-cropped-png}.png`。默认保留相片形状，裁切明确由用户选定。 |
| W028 / E152 | `account-views-b-general.log/.exit` 原名称、周首日和并发偏好流程双版再验。修改名称后保留同文档，顶栏立即显示新名称；切换到登录设备再返回以及整页重载后均保留。 | 候选和旧版的截图在 `account-flow-views-b-general/{legacy,candidate}/general-{display-name-same-page-1200,starlight-1440}.png`。原样保存另一会话设定的侧栏宽 422，周首日回读为周三。 |
| W029 / E161 | `account-flow-password-b` 双版实测错误当前密码、两台会话凭证失效、旧密码拒绝及新密码登录，另一账号仍可访问 | 两个独立浏览器会话和合成口令 |
| W030 / E170 | `account-flow-factor-before-pattern` 记录候选 DOM 中的错误输入格式。`account-flow-factor-f` 双版走完真实表单绑定、错误六位码、正确动态码、重新登录与关闭，候选还验证五位码不能提交、离开页后重新进入不显示密钥或二维码 | 用现有 TOTP 库模拟独立认证器，实体扫码未实测 |

`account-flow-build-i.exit` 与 `account-flow-types-i.exit` 均为 0。Svelte 类型检查为 0 错误、0 警告，入口、路由和个人设置的 53 项单测通过。

## 协议客户端、账号注销和设备

浏览器使用两版真实页面与 HTTP 接口。CalDAV 和 Atom 使用无浏览器会话的独立 HTTP 客户端，注销信只在实验室回环中继投递到 `example.test`。设备场景用不同浏览器上下文实际登录两次，另在同一临时库植入五条不会签发凭证的分页记录。日志中的写入失败为明确的浏览器注入，账户、授权和撤销使用实际服务。截图仅使用合成内容，且在令牌展示前或清除后采集。

```bash
ASTERING_TEST_PROFILE=gate126 tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_clients.py account-flow-clients-g account-flow-caldav-local chromium caldav
```

可将最后一个参数换成 `feeds`、`deletion` 或 `sessions`，并为证据目录选择同名功能前缀。临时库网关、邮件中继与 Chromium 以外的客户端边界沿用[协议互通记录](DAV-CLIENT.md)和[注销服务联测](RETIREMENT-CHECKS.md)。

| 对照项 | 浏览器与协议证据 | 范围 |
| --- | --- | --- |
| W022 / E156 | `account-flow-caldav-b` 记录 3.0 服务实际接收 `caldav:access` 与页面文案矛盾。`account-flow-caldav-e` 双版验证专用令牌及范围受限的 API 令牌，实际 PROPFIND 207、错误账号 401、撤销后 401。共享项目真实 VTODO 在授权后允许读取，移除用户权限后普通和带 ETag 的请求都返回 404，拥有者仍可读 | 3.0 的有权条件读取返回 304，.81 返回 200。两版跨账号撤销专用令牌均返回幂等 204，令牌所属人的权限仍有效。未接实体日历应用 |
| W025 | `account-flow-feeds-e` 双版验证 Atom 地址、`feeds:access` 预选、真实私有条目及订阅读取不标记已读。另一用户以自己的有效凭证读取时看不到该条目。错误用户名或账户口令返回 401，撤销订阅令牌后返回 401 | W025 是 Atom 通知订阅。日历任务见上方 CalDAV 行。未接第三方阅读器 |
| W026 / E158 | `account-flow-deletion-d` 复现 3.0 同页打开真实邮件链接后仍停在撤销视图。`account-flow-deletion-f` 双版验证空或错误密码、回环邮件、跨账号拒绝、确认后的 72 小时计划、首页含年份提示、取消与重载。`account-flow-deletion-g` 验证 3.0 在 390 视口首屏展示计划时间和撤销入口，顶栏与账户菜单提示使用账号时区。确认前要求独立同意，确认后清理一次性凭证，取消已成功但状态 GET 失败时仅刷新状态 | 申请、确认、撤销用真实服务。状态 GET 的 500 由浏览器注入。未等待实际到期，保留数据与到期清理由注销服务联测见证 |
| E162 / W032 | `account-flow-sessions-g` 双版验证当前登录不可撤销、其他账号撤销无效、失败保留设备信息与确认框、手动重试撤销成功、原设备访问与续期均返回 401，且当前设备仍可读。第 2 页可通过地址、后退与刷新复现，撤销末页唯一会话后自动退回第 1 页 | 3.0 将首页规范为省略页码，.81 退回 `?page=1`。一次写入 500 由浏览器注入，两个实际登录会话位于隔离浏览器上下文。未使用实体设备 |

`account-flow-clients-build-g.exit`、`account-flow-clients-types-g.exit` 和 `account-flow-clients-unit-g.exit` 均为 0，Svelte 类型检查为 0 错误、0 警告，分页、个人设置、令牌及管理模型 21 项单测通过。

E156 末页复验在 .81 与 gate138 各用六枚实际签发的 CalDAV 令牌和五条的服务端分页限制。390 像素 Chromium 验证键盘翻页、浏览器后退与刷新，撤销末页唯一令牌只发送一次 DELETE。两版都会退回第一页，重新打开已经失效的第二页地址也能回到有效列表。保留令牌的实际 PROPFIND 返回 207，被撤销的令牌返回 401。候选撤销后将留在消失按钮上的焦点移到列表标题。修复前 `caldav-stale-before.log` 记录了候选停在空的 `2 / 1` 页。修复后的 `caldav-last-page-b.exit` 为 0，日志为 `caldav-site-browser-b.log`，两版的 `caldav-page-two-390.png` 和 `caldav-return-page-one-390.png` 保存在 `account-flow-caldav-last-page-b`。

```bash
ASTERING_TEST_PROFILE=gate138 flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/account_flow_clients.py caldav-last-page account-flow-caldav-page-local chromium caldav-page
```

## 账号注销的回执与故障

- `account-flow-deletion-151before-chromium` 复现普通网关的 503 被误报成邮件异常。现在仅当申请接口返回明确的投递失败才提示检查邮件。确认或取消时遭遇不明确的传输错误，客户端单独读回注销计划，不会重放写入。若读回仍失败，用户可再次查询。尚未确认邮件时没有公开计划可用于判断链接已撤销，不据此宣称成功。
- `account-flow-deletion-153-chromium` 对照旧版和新版，使用隔离邮箱真实投递。新增 `--lose-receipts` 在服务端完成确认与撤销后将回执替换成 503，另在撤销后的首次读取注入 500。验证计划及主页提示、密码与链接清理、跨账号拒绝、手动读回及写入次数。Chromium 的 `153drop`、Firefox 和 WebKit 的 `154drop` 退出码均为 0，宽度 390。153 首次类型检查的联合类型问题已在 154 修正，154 和 155 构建及类型检查均通过。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_clients.py pw154 account-flow-deletion-154drop-webkit webkit deletion --version candidate --lose-receipts
```

## E152 身份服务头像补验

`account-flow-openid-avatar-320-e` 和 `account-flow-openid-avatar-1440-e` 在真实 Chromium 内从合成目录完成 HTTPS 登录。候选设置页显示目录头像及管理来源，浏览器核对头像中心像素并确认图像来自本站的对象 URL。匿名读取返回 401，合成目录只收到一次来自后端的头像请求，请求未携带 Authorization。数据库中只出现一条归属该账号的 PNG 原件。320 和 1440 证据各含 `candidate/03-issuer-avatar.png`。

```sh
export PYTHONPATH="$L/totp-bin/usr/lib/python3/dist-packages"
tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_openid.py pw168 account-flow-openid-avatar-local 320 --version candidate --avatar
```

该场景使用候选版私有身份服务的显式地址、路径和 CA 配置。.81 的头像上传及用户偏好已有前表双版证据。外部 Gravatar、真实企业目录及 Android 设备未接入。

## W028 / E152 目录可见性

`account-flow-directory-b/{legacy,candidate}/320-directory-visibility.png` 保留 320 英文常规设置。两版各用另一个合成账号调实际目录接口。允许时能按显示名称和完整邮箱找到该成员，邮箱截断后查不到，命中响应也没有返回邮箱或待确认邮箱。分别关闭两个选项后，每次 PATCH 的设置能独立读回，目录立即遵守新可见性。两个选项都关闭后，另一个合成账户仍能按已知用户名找到该成员。重新打开此页，两项设置都保持关闭。候选明确写出「完整邮箱地址」和用户名查找的边界。原始验证和改文案后的复验均退出 0，见 `account-directory-a.log` 和 `account-privacy-push-b-directory.log`。

本场景沿用隔离站点已启用的目录策略。站点限制与项目成员范围的 HTTP 对照见 `tools/rewrite/directory_contract.py`。没有关联外部目录，也未改变用户名查找规则。

```bash
export ASTERING_TEST_PROFILE=gate138
tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow.py account-privacy-push-b account-flow-directory-repro chromium privacy
```
