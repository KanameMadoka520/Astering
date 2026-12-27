# Web 通用事件订阅

候选前端使用与 .81 相同的 [普通会话 WS 协议](../../server/crates/app/src/realtime/README.md)。Svelte 仅将其作为数据变更提示。通知标题、正文、连接和计时数据仍从当前账户获授权的 SDK 查询读取。不会把事件内容直接写进页面或缓存，不会自动重复执行写操作。

- 登录后的私人页面延迟加载 [监听器](../../web/src/core/events.ts)，不阻塞首屏。公开页、分享身份不发起订阅。连接固定使用当前站点的 `/api/v2/ws`，JWT 在打开后的鉴权帧中发送。正常登录和 Android 续期后都在原连接更新授权。
- 仅在 `auth.success` 后逐条订阅。通知编号最多保留 64 个，短时间同类变更合并刷新。共享连接变更必须匹配当前用户，只刷新助手候选连接和笔记模型。打开模型编辑、测试、删除、分享弹窗时延后刷新，避免丢失输入。仅在当前站点确实许可工时功能时订阅计时器。
- 隐藏页面、离线、离开、换号时关闭连接。恢复前台后重订阅并补读数据。网络错误退避带随机抖动，首次连接连续三次未成功后暂停至可见性或网络切换。认证拒绝和 1008 关闭等待真正的新凭据，不应反复用旧登录重试。收件箱保留 HTTP 校准，已连接时每 5 分钟，断线时普通模式 60 秒、省流量模式 180 秒，后台不轮询。
- 后端未安装 0004 时保留 REST 体验，不自行安装或回滚数据库迁移。Web 订阅是页面可见时的数据更新机制，设备通知继续依赖 Android 专用快照。

## 验证

```bash
cd web
L="$ASTERING_LAB_DIR"
flock "$L/web.lock" nice -n15 pnpm exec vitest run src/core/events.test.ts
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py node --input-type=module < ../tools/rewrite/events/test.mjs
```

[单测](../../web/src/core/events.test.ts) 覆盖异常帧、SID 续期顺序、事件合并、工时许可、离线、后台、退避和撤销。候选 Web 通过 typecheck 与 787 项前端测试，见 `$L/board/alerts23-{types,units}.log`。 [浏览器回归](../../tools/rewrite/events/test.mjs) 使用临时个人账号、真实 Rust 收件箱、设置和会话刷新，Playwright 接管 WS 以精确注入重复、断线和错误帧。验证 60 次重复仅补读一次、令牌更新不新开连接、断线补拉、1008 回退和共享设置账户隔离，见 `$L/board/events-23-replay.log`。实际数据库通知与跨进程派发独立由 [Rust 互操作测试](../../server/crates/app/src/realtime/interop.py) 验收。

### 握手退避与前后台切换

浏览器的 WebSocket API 无法读取握手失败的 HTTP 状态码和 Retry-After。客户端在获得认证前的意外断开按失败探测处理，首次等待 36 至 60 秒，接下来逐步增加到最多 150 秒。快速切换标签页不能绕过等待时间。未建立过连接时仍只安排两次自动探测，之后仅恢复前台或网络时再检查。曾经认证成功的连接正常断开仍能快速恢复，明确拒绝认证时等待令牌换新。浏览器隐藏时停止定时器。通知的 HTTP 回退持续可用。

验证见 `$L/board/entry68-events.log` 和 `web/src/core/events.test.ts`，含握手遭拒后连续 40 次标签切换、网络重连、拒绝后转 HTTP 和授权更新。
