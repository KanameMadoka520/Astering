# 通知中心与个人推送

## 收件箱

[通知铃](../../web/src/notifications/Bell.svelte) 在登录后的主界面延后加载首批通知。切入后台、离线或开启看板截图脱敏时停止轮询，正常前台每分钟刷新一次，浏览器启用节省流量时每三分钟刷新一次。主动打开、回到页面和手动刷新均可更新。接口只通过当前会话访问，访客不挂载此入口。

[收件箱](../../web/src/notifications/Inbox.svelte) 在紧凑抽屉和 `/notifications` 独立页面之间复用。每页 20 条，支持查看本页未读、逐条标记已读或未读、全部标为已读，清空前说明操作覆盖账户所有页面并再次确认。只在路由跳转被接受后标记已读。如果编辑器因未保存内容阻止跳转，不改变未读状态。清空不会删除任务或订阅。

- 响应头 `X-Astering-Unread` 表示服务端按权限计算的未读总数。旧服务器缺少该字段时仅按本页统计，并提示可能还有其他页。权限失效时刷新列表后受限内容消失。请求出错时不继续展示过期的行。
- 按事件显示评论、提及、任务创建和删除、指派、提醒、项目创建、团队成员、API 令牌到期与自动化结果。标题、名称、提醒内容一律渲染为纯文本。只根据有效的站内编号或自动化 UUID 生成目标。已删除任务和未知类型不提供链接。未知结构不回显原始对象。
- 项目操作菜单与任务详情均提供[订阅](../../web/src/notifications/Subscribe.svelte)，包括可读的共享项目。上层项目的订阅会传递到子项目和任务。取消继承的订阅只静音当前范围。重新订阅、取消、发生并发冲突后使用服务器的实际状态刷新。权限规则见[后端验收](../../server/crates/app/src/notifications/README.md)。

## 投递

- [手机推送](../../web/src/notifications/Push.svelte) 使用原路由 `/user/settings/push`，支持 Bark 地址与设备密钥、范围、时效性、语言、隐私预览、主动测试、最近投递与下次尝试。未保存的编辑保留，后台轮询不重置表单，检测到其他设备已修改时要求重读。保存沿用服务端版本号。设备密钥只作为写入字段，服务响应不会用于回填该字段。已受理只代表推送服务接受请求，不能推断手机已经展示。
- [Atom](../../web/src/notifications/Feeds.svelte) 使用 `/user/settings/feeds`。展示当前站点的 `/api/v2/notifications.atom` 与账户用户名。订阅使用独立的 `feeds:access` API 令牌。复制操作只包含地址，不含任何凭据。跳转创建页只预选权限和用途，人工核对后才会签发。
- 邮件提醒和逾期提醒仍由[个人设置](PROFILE.md)保存。Android 原生后台和 Bark 是独立的投递途径。

## 隔离验收

在隔离环境设好 `L` 和浏览器路径，使用实际构建的 web/dist 与本机候选服务。

```bash
cd web
flock "$L/web.lock" nice -n15 pnpm exec vitest run src/notifications --maxWorkers=2
ASTERING_LAB_DIR="$L" NOTIFICATIONS_EVIDENCE="$L/board/alerts" \
  flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
  node --input-type=module < ../tools/rewrite/notifications/test.mjs
```

[浏览器脚本](../../tools/rewrite/notifications/test.mjs) 使用两名合成用户、私有候选库、只读项目授权和实际通知记录。Bark 在浏览器边界使用合成配置与投递结果，禁止向外部服务发送测试。十项单测覆盖不可信载荷、站内路由、未读计数、继承订阅、推送地址和密钥隔离。

2026-12-27 `$L/board/alerts-10-replay.log` 通过，`$L/board/alerts10/` 共 29 张截图。Chromium 宽度为 1366、320、390、768、900、2048。实际接口覆盖通知菜单与收件箱、项目继承订阅和任务订阅、已读与未读、翻页、全部清空，以及项目权限撤销后刷新不再展示原数据。手机窄屏检查离线状态、语音、菜单、公告、通知与账户入口的可用性。浏览器内的 Bark 合成回执核对密钥清理、只有用户主动点击才测试以及陈旧版本冲突，未进行真实推送。
