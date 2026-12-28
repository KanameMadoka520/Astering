# 个人 API 令牌与 CalDAV 账户连接

[个人令牌](../../web/src/settings/tokens/Keys.svelte) 的入口为 `/user/settings/api-tokens`。签发、撤销、授权和密钥处理沿用 [API 令牌契约](../../server/crates/app/src/tokens/README.md)。

- 个人目录按页读取。列表只采用公开字段。令牌原文不写入本地存储或查询缓存，也不会自动复制。创建成功后默认遮盖，只有手动点击显示或复制时才呈现密钥。关闭、离开、页面被浏览器冻结或切换账户后清除原文。丢失明文需要撤销并重新申请。撤销前确认名称与编号。
- [授权面板](../../web/src/settings/tokens/Grant.svelte) 从当前服务器的 `/routes` 发现可选范围，显示实际 HTTP 方法和路径。权限模板包含只读、任务、项目、通知订阅和全部权限。可清空、搜索、按可见组勾选与逐项选择。模板只采用服务器已公开的范围。
- 兼容 `?title=…&scopes=group:action,group:action`。打开链接时只载入草稿，权限提示会说明来源，未知权限不参与签发。核对时展开所有已选权限。只为当前账户创建，不接受 URL 中的所有者参数。令牌按 30、60、90 天或账户时区中的自定义时间到期。无法唯一确定的本地时间、已经过期的时间和空授权均无法提交。
- `/user/settings/caldav` 只在服务声明 `caldav_enabled` 时开放凭据列表、签发和撤销。支持可信站点子目录，用户名称按单个地址段编码。CalDAV 令牌和 API 令牌独立。此页面不能证明远端日历客户端已经同步成功。

## 验证

```bash
cd web
flock "$L/web.lock" nice -n15 pnpm exec vitest run src/settings/tokens --maxWorkers=2
ASTERING_LAB_DIR="$L" API_KEYS_EVIDENCE="$L/board/keys" \
  flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
  node --input-type=module < ../tools/rewrite/settings/tokens.mjs
```

[浏览器验收](../../tools/rewrite/settings/tokens.mjs) 创建单独测试账户。从 Atom 跳转签发，再读取本机候选实例的订阅并撤销。禁止将密钥保存到截图、日志和测试输出中。六项单测验证动态权限过滤、模板、授权合并、目录脱敏、日期转换与地址构造。

2026-12-27 `$L/board/keys3-replay.log` 记录了 Chromium 在 1366、320、390、768、900、2048 六种宽度的实操，目录 `$L/board/keys3/` 留存 28 张无密钥截图。实测签发需要二次确认，通知专用令牌可读取 Atom，关闭后不再显示，刷新后只读目录仍可查看授权，撤销后读取被拒绝。候选实例 `caldav_enabled=false`，本轮仅验收关闭状态，不计入 DAV 同步通过项。复跑时脚本会根据实际开关选择相应验收分支。机器人授权另见[集成设置](INTEGRATIONS.md)。

后续 `$L/board/keys-9-replay.log` 已在候选 DAV 接口开启后复测。六种宽度共 28 张截图，1366 和 320 覆盖 CalDAV 服务地址、专用令牌创建与关闭后不可回读、撤销及列表刷新。该组覆盖设置和授权界面，日历发现、实际协议和第三方客户端应分别验收。

## 让外部客户端连接 Astering

`/user/settings/mcp` 读取 SDK 109 的实际服务端地址、权限目录与预设。这个入口允许外部客户端以当前账户的授权调用本站工具。阿罗娜在其他 MCP 服务器上可用的工具，仍从阿罗娜的连接设置单独管理。

- 接入地址要求为同源 HTTPS，开发环境额外允许回环 HTTP。地址无法验证时不会自动改成推测值，仍允许撤销旧令牌。指引提供通用 HTTP、Codex、Claude Code、Claude Desktop、Mistral 和仅支持 OAuth 时的提示。示例用环境变量或占位符，不拼接新密钥，避免将令牌写入历史或截图。
- 目录按实际注册的工具与权限取交集。保留 `mcp:access`，支持服务端常用、只读、全部、仅连接四类选择。签发前再次核验勾选项，不能从地址栏注入权限。列表从个人 API 令牌中独立筛选，翻页扫描失败会提示重新加载。
- 2026-12-27 本机候选服务，三项 MCP 单测通过。Chromium 六种宽度实测实际 MCP 接口，签发只读令牌后完成 initialize 握手，撤销后同一凭据拒绝。额外通过浏览器模拟异常跨站地址，只允许撤销。证据在 `$L/board/mcp-11-replay.log` 和 `$L/board/mcp11/` 共 32 张截图。没有使用外部客户端实测。

```bash
cd web
ASTERING_LAB_DIR="$L" MCP_EVIDENCE="$L/board/mcp" \
  flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
  node --input-type=module < ../tools/rewrite/settings/mcp.mjs
```

### 机器人的标签与项目授权

以 .81 的 SameBotIdentityCond 为依据。查找标签时，正数账户可以看到自己创建的标签、直属机器人的标签。机器人还可看到所属用户和该用户的其他机器人创建的标签。用户能修改直属机器人的标签，反向修改和横向修改均拒绝。共同的零号所有者不能将两个普通用户关联。共享项目的参与者另按当前可读任务判断标签可见性。

隔离库重放命令为 `tools/rewrite/lab run python3 -B tools/rewrite/bot_records.py`。首次把所有者的写权限判断错了，第二次发现新服务误拒机器人读取同一所有者的标签。修正后，gate50 的 bot-records3 在 .81 建立记录、新服务读写、.81 重启后回读均通过。分别核验两个机器人、普通账户、其他所有者，以及项目未授权、只读、可写、撤权和销毁密钥后的状态。评论作者和公告在重启后保留。附加测试 bot50 的标签、讨论、跨版共享记录 3 组全通过。该测试只操作一次性测试库。

## 2026-12-27　凭据互认与撤销

[临时库往返脚本](../../tools/rewrite/credential_pairs.py)在 .81、Rust、.81 三次独立启动间保留同一个临时数据库。每次签发两枚任务只读令牌和两个日历应用密码。在 HTTP 层检查 SDK-297～301 与 344～346。每个实现都需接受另一端签发的凭据、撤销、立即拒绝使用，另一端重启时仍需拒绝。复验命令为 `ASTERING_TEST_PROFILE=gate69 tools/rewrite/lab run python3 -B tools/rewrite/credential_pairs.py`。

- pairs68a 发现撤销分享后，候选令牌测试接口使用专门错误 400 / 13003。pairs69c 证实 .81 对已撤销的分享仍在该测试接口返回 200。pairs69d 分别核验两个方法上的这处差异。候选会查当前分享记录。旧版的探测结果不代表它允许访问对应的项目。
- pairs69d 在两端分别检查匿名、已登录本人、他人、任务只读 API 令牌、日历应用密码和分享登录的边界。个人 API 令牌通过测试时不返回密钥。日历应用密码不能用作普通 HTTP Bearer。新建时允许查看一次，分页检查两页与空页，不能从列表或他人目录取得凭据。SQL 对照 API 摘要及日历专用密码记录的类型和用户，无凭据输出。
- 他人尝试删除 API 令牌时返回 403，尝试删除日历令牌虽为 204，数据库行和版本保持不变。本人跨版本撤销后，SQL 无残行，旧凭据的 HTTP 测试与日历访问均被拒绝。
- [事务与审计脚本](../../tools/rewrite/credential_audit.py)的 ca68 共八组通过。注入提交阶段错误后未签发可用的新凭据，失败的撤销不使原凭据失效。手机通知专用令牌、机器人、导出与 MCP 也分别核对。另以 credential_audit113 核对审计写盘与提交回滚。
