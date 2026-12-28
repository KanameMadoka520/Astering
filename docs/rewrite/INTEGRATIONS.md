# 项目事件、个人事件与机器人账户

个人设置的 Webhook 和项目操作菜单的 Webhook 使用两套列表与事件目录。仅在站点通过 `/info.webhooks_enabled` 开放、用户已登录且非共享访客时加载。项目额外要求有写权限且未归档。地址、凭据与事件列表在提交前分开确认。默认只显示来源域名，完整地址展开由用户触发。新目标建议 HTTPS。已有 HTTP 服务需显式承认明文风险。用户主动保存后，服务端决定最终可访问的目标与网络限制。

- 创建时签名密钥和基本认证仅在该弹窗内编辑，不从记录回填，不进入查询缓存。更换地址或凭据要另建订阅。编辑只允许更新事件，并附带原 URL 兼容 .81 的请求校验。保存时明确列出将移除的已下线事件。删除提示无法撤销已发出的内容。异常后的不确定结果通过重读核对。
- 机器人依赖独立项目授权和独立 API 令牌。列表与详情只展示服务器核实过归属的机器人。支持创建、搜索、改名、停用、恢复、删除、令牌签发和撤销。先比较最新快照，再传回 ETag。停用不销毁令牌，重新启用会恢复尚未过期的凭据。删除前要求输入准确用户名，遇到旧版机器人持有独立资产或唯一管理权时保留账户，并提示先停用和处理移交。
- 机器人令牌复用[令牌授权](TOKENS.md)组件。只有成功向服务器读取所有者本人名下的机器人，才能选择令牌所有者。链接参数不能修改令牌归属。机器人页忽略 URL 中的权限和标题提示。与个人令牌、CalDAV 密钥分别缓存目录，只读响应白名单，密钥仅创建时临时显示一次。
- 个人订阅沿用 `/user/settings/webhooks`，项目为 `/projects/:id/settings/webhooks`，机器人为 `/user/settings/bots`，机器人令牌入口使用 `?bot=:id`。切换账号会销毁旧会话的缓存。未授权用户不展示相关设置。

## 验收

```bash
cd web
flock "$L/web.lock" nice -n15 pnpm exec vitest run src/integrations --maxWorkers=1
ASTERING_LAB_DIR="$L" INTEGRATIONS_EVIDENCE="$L/board/relay" \
  flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
  node --input-type=module < ../tools/rewrite/integrations/test.mjs
```

2026-12-27 本机候选 Rust 实例，两个独立合成账户。`$L/board/relay-6-replay.log` 记录真实接口通过，`$L/board/relay6/` 保留 28 张无凭据截图。1366、320、390、768、900、2048 六种宽度验证机器人增删和布局。1366 和 320 额外覆盖独立项目权限、令牌归属及停用后撤销、其他人的机器人链接拒绝、并发改名、项目可写非管理员和个人订阅分别创建修改删除、只读项目拒绝。目的地址使用保留域 `.invalid`，实验室无外部投递，测试期间未触发业务事件。七项单测覆盖输入校验、旧响应隐私字段、目录净化、跨账户保护、失效判断与停用保护。

外部实际投递、跨进程任务重放和移动真机仍应在单独的受控环境验证。此处未将订阅配置成功视为送达凭据。

## 以离线服务检验迁移与数据归属

执行 `tools/rewrite/lab run python3 -Bu tools/rewrite/provider_http.py`。工具先以锁定依赖编译单测，启动一次性 PostgreSQL 18.7。原版镜像初始化后停止，原库的 169 条迁移作为模板，创建两个仅供这一轮测试使用的数据库。测试退出销毁内存盘。需要的锁文件、运行环境与镜像见 [迁移](MIGRATION.md)。

2026-12-27，prov37a 通过 7 组测试。SDK-115、122、125 通过实际应用路由、所有者与其他登录账号、提供商授权往返、异步任务和 PostgreSQL。只在 Rust 单测构建中把提供商 HTTP 交给 127.0.0.1 的独立数据源，正式构建继续使用限定 HTTPS 出站的客户端。逐步核对如下。

- 一次性凭据只属于发起者，其他用户提交无出站请求，消费后重复提交失败。核对回调授权码、PKCE、认证头与每个提供商的调用次数。状态响应没有夹具密钥，另一个用户读不到进度。
- Microsoft To Do 的非原域分页在发送前拒绝，没有写项目。合法续页去重并保留完成状态。Trello 列表与 Todoist 分区分别形成正确的任务栏目。从真实任务 API 回读四项记录，所有者可读，另一账号被拒绝。
- 同一轮还验证 Unsplash 图片检索及历史引用、文件导入事务、听写和跨账号分享、语音控制、长文整理。模型、照片和三方数据均来自合成夹具。外部生产服务和真实授权尚未验证。这些进程内路由测试独立于 SDK 网络观测统计。

## Webhook 投递与顺序

开启 `webhooks.enabled` 且完成 `0003_webhooks` 迁移后，可用 `ASTERING_WEBHOOKS_CAPTURE=1` 只记录事件，或 `ASTERING_JOBS_WEBHOOKS=1` 同时启用记录与投递。没有显式启用作业时不自动发出通知。第一次切换应先核对旧进程的投递和队列状态，避免出现两个发送方。

- 单进程一个轮询器，最多四个投递任务。数据库中只领取每个订阅最早的未完成事件。单个接收端迟迟不回复不再阻塞全部订阅，等待期间不持有数据库连接或事务。多个进程共用 PostgreSQL 的行锁和租约，不共享内存计数。
- 失败后以同一投递编号及原始字节重试。接收方应按 `X-Astering-Delivery` 去重。队列传输和对方业务提交无法合并为一次事务。停机可能在接收端已成功但确认尚未落库时中断，后续会复投。
- 每次投递都核对用户、项目与订阅。服务器错误、超时及部分可重试的状态会延后重试，最多 8 次且限 24 小时。已取消订阅及不再可见的记录不重发。收件地址和密钥只保留在订阅配置中，更新订阅只变更事件种类。与 .81 相同，更新请求也必须携带合法地址。
- 复验使用 `tools/rewrite/lab run python3 -Bu tools/rewrite/shared_records.py`、`webhooks_http.py`、`webhooks_queue.py` 和 `project_keys.py`。专用的 [投递测试](../../server/crates/app/src/webhooks/dispatch/delivery.rs) 使用合成库、真实 HTTP 回环接收器和普通投递代码。测试端口只可由单元测试编译时注入，未开放配置入口。与旧版一样使用 `X-Vikunja-Signature`，签名只覆盖发出的原始 JSON 字节。

```bash
tools/rewrite/lab run bash -eu -c '
  export ASTERING_TEST_PG="${DATABASE_URL%/candidate}/conversations"
  cd server
  cargo test --locked -j1 -p astering --lib fifo_retry_and_independent_delivery -- --ignored --nocapture
'
```

gate49 使用 `hook-deliver1` 通过了以下过程。先挂起首条请求，确认不同订阅先收到请求并完成。首条响应 503 后验证实际延迟，再在合成库中提前到期，重启工作循环，逐字比对重试内容与编号。接收成功后才出现同订阅第二条。400 不重发，撤销事件后不再收到回调。公网第三方接收端仍需部署方核对。

## 2026-12-28 · 目录与订阅的真实浏览器联测

[目录用例](../../web/tests/integration-directory.mjs)通过[双版驱动](../../tools/rewrite/browser_apps.py)分别启动 .81 和 Rust 应用。每次恢复临时数据库，浏览器只允许访问本机地址。订阅使用保留测试域，不向真实接收人发送消息。

- **W034 / E155**　旧应用按站点上限每页显示 50 个机器人，3.0 请求每页 20 个且服从服务端上限。填满首页后再提交一次，旧版自动翻页，改版前的 `dual-dir131red-chromium` 记录 3.0 已写入但仍停在第一页。已改为读取实际总页数，显示含用户名的回执并定位末页。直接打开 99 页、刷新、后退、前进和删掉末项后都回到有效页。搜索词不进地址栏。独立的 `ireal134` 验证了专属令牌、本人令牌隔离、异账号拒绝、停用与过期数据防护。
- **W033 / W062 / E097**　个人与项目 Webhook 分开创建，验证无效地址、未选事件、保存、重载、超长地址、分页与删除。候选版还拒绝 URL 内嵌身份凭据。默认隐藏路径和查询，点按才显示完整地址，浏览器后退再前进后重新隐藏。项目第 2 页最后一项删除后回到有效页，重载并查询实际数量。
- `dual-dir135a-chromium` 1366 比较两版，`dual-dir135a-firefox` 320、`dual-dir135a-webkit` 390 复验 3.0。三组和 `pw135` 类型、Worker、Vite 构建全部退出 0。三引擎都核对创建机器人只发一次 POST。`ireal134` 是 1366、320、390、768、900、2048 六种宽度的额外 Chromium 用例，使用真实候选端点，保存 28 张截图。`guest133` 五个文件合计 18 个单元测试通过。
- 首次复跑旧版时发现其正式包没有开发选择器，需要先展开创建框、使用对话框真实按钮，并等待旧 URL 失焦校验完成后再点击。旧版允许页码写作 1，因此以回到有效首页判定。保留各轮独立结果。未以浏览器管理成功代替真实外部投递或原生设备验收。

```sh
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate127
tools/rewrite/lab run python3 -B tools/rewrite/browser_apps.py directory pw135 dual-dir-fresh chromium
```
