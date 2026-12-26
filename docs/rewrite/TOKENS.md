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
