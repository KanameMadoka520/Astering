# .81 地址兼容核对

[地址快照](ROUTES.csv) 来自 [Vue 的入口定义](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/router/index.ts) 与 [Svelte 的解析测试](../../web/src/core/routes.test.ts)。共 85 条路径字面量，包括两个通配兜底、`/admin` 与空子路径、`/lists` 旧别名。快照保留源行号、旧路径、合成样例路径与实际解析结果。参数、示例开放授权回调和片段不进入快照。相对路径归到 `/admin`，两个兜底进入缺页，其他样例均有目标。

```bash
cd web
pnpm exec vitest run src/core/routes.test.ts
# 调整了路由后，单独复核生成的差异
ASTERING_REGENERATE_ROUTES=1 pnpm exec vitest run src/core/routes.test.ts
git diff -- ../docs/rewrite/ROUTES.csv
```

测试调用会话入口、分享邀请和普通路由的实际解析函数。`/p/` 另检查公开页拆包入口，真实匿名访问与 Cookie 边界见 [公开页](SHOWCASE.md)。登录、管理和外部服务仍受部署、角色与模块开关控制。识别地址只验证第一层，不计入产品功能、后端权限或业务操作通过数。

## 项目与关于页面

新建、在父项目下新建、修改、说明、复制、归档与恢复、删除均兼容 .81 项目深链。`/lists` 别名在首次打开、前进后退、站内跳转时转为 `/projects`，保留视图、任务和滚动锚点。正数与负数项目分开解析，个人筛选条件的编辑与删除保持独立。共享链接身份不进入项目管理表单。仅可读用户可查看说明和发起向自己的可写目标复制。归档、恢复、删除限项目管理员。直接访问地址不会执行写入。

项目说明支持富文本。未修改时原样保留旧说明，缺少编辑器或存在不支持的内容时有明确回退。离开未保存表单时需确认。账号菜单的「关于」显示当前客户端与服务端版本、项目来源、许可、第三方素材署名和仓库入口。

```bash
cd web
ASTERING_LAB_DIR="$L" ROUTES_EVIDENCE="$L/board/routes" \
  flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
  node --input-type=module < ../tools/rewrite/routes/test.mjs
```

2026-12-27 候选库 Chromium 记录 `$L/board/routes24/`，六种宽度 320、390、768、900、1366、2048，共 33 张截图。实操覆盖旧链接、说明富文本、未保存确认、父子层级、归档恢复、复制和删除确认窗以及只读和写入者准入。示例可查看 `routes-1366-info.png`、`routes-320-edit.png` 和 `routes-320-about.png`。移动端仅验证浏览器仿真。

## 仍需单独跟踪

- 旧组件层的全局快速操作与搜索、可重播引导、负载仪表和版本提示没有独立路由，地址表无法发现它们缺失。新版在全站外壳中加载这些入口，实测与限制见 [查找、入门和运行状态](DISCOVERY.md)。
- 快照无法验证实际持有授权的工时成功路径、有效第三方认证、真实外部迁移或安卓设备。没有开启的能力要保持隐藏或明确不可用。
- 页面内的筛选范围、批量与键盘操作、个人偏好、历史锚点和分享身份的数据边界按模块另行验收。一个数字参数样例不代表所有正负项目、超长参数和非法路径都已经通过。

## 生成客户端源码引用与访问边界

[SDK 引用快照](SDK-USAGE.csv) 按 [兼容性台账](PARITY.csv) 的 369 个 SDK 名称列出两端源文件。脚本扫描 Vue 与 Svelte 脚本区、TypeScript 模块，排除测试、声明和生成物，在语法树中识别命名导入、别名、命名空间成员及传入查询封装的引用。列出源码位置供人工追踪，不能证明模板按钮实际可见、动态调用可达或后端已通过验收。工作流、原生应用、外部客户端、WebSocket 及非 SDK 路径另行检查。

| 直接引用范围 | 数量 |
| --- | ---: |
| 两端都有 | 311 |
| 仅新版 | 18 |
| 仅旧版 | 6 |
| 两端都无直接引用 | 34 |

旧版独有的 6 项中，`SDK-056` 的 `useRunAI` 在旧版只有封装声明，没有调用组件。新版对话通过会话和运行接口处理。另 5 项是全量更新。前端保存筛选、标签、项目、视图、评论分别调用 `SDK-096`、`105`、`158`、`203`、`261` 的 PATCH 路径。旧客户端仍需要 `097`、`106`、`159`、`204`、`262` 的 PUT 兼容。35 个两端无引用的方法覆盖安卓通知与片段导入、外部 OAuth、Atom、健康检查、工时和其他读写变体，继续按台账验证。新增的 17 项直接引用包括自动化运行结果、阿罗娜以外的普通笔记片段追加、按编号取任务、机器人账户单读、原评论定位、评论更新等。

```bash
cd web
node --input-type=module < ../tools/rewrite/routes/sdk-usage.mjs
# 修改 SDK 调用后重新生成并审查差异
ASTERING_REGENERATE_SDK_USAGE=1 node --input-type=module < ../tools/rewrite/routes/sdk-usage.mjs
git diff -- ../docs/rewrite/SDK-USAGE.csv
```

- `SDK-269` 在任务详情真实数据抵达、抽屉可见且该任务未读时才回执。遮罩、访客、隐藏页面和列表预取均不自动标记。失败显示重试，成功后只更新当前账号缓存的任务状态，保持其他编辑字段和缓存时间。
- `SDK-304` 额外提供“退出此浏览器全部账号”，需要在确认框再次确认。原来的“退出登录”“记住此账号并切换”仍独立。全部退出依次撤销当前登录与浏览器记住的其他登录，因为当前账号可能从未选择记住。清除其余会话未确认时，登录页明确提示并允许二次确认后重试。其他设备不受影响。任务和星图草稿各有独立的清除复选框，只有勾选后才清理当前账号的对应草稿。
- `SDK-363` 只给分享访问票据续期。它携带当前分享凭据，强制 `credentials: omit`，不得改用个人刷新 Cookie。续期响应核对分享、项目和凭据类型，服务端持续检查撤销与权限。客户端用签发到过期的时长调度，隐藏或离线不轮询。短暂错误退避，失效后提示重新打开原链接。

2026-12-27 本地 Chromium 候选版实操记录在 `$L/board/check57-{account,small,guest}.log` 和 `$L/board/inspect-check57/`。两名合成用户在真实共享项目里通过评论提及产生未读。1366 和 320 宽覆盖隐藏切回、注入单次 HTTP 503、回执重试、服务端复核、保留其余会话、取消退出、确认全部退出、跨标签清退和另一独立登录仍然有效。320 另模拟一次清理未确认并成功重试。1440、390、320 在浏览器中已有个人 Cookie 的前提下，将测试页客户端时间向前推进，分享续期返回 200 且请求没有 Cookie，刷新页面不会复用分享密钥。

```bash
cd web
export ASTERING_LAB_DIR="$L" PROFILE_BOARD="$L/board/access"
for width in 1366 320; do
  ACCOUNTS_WIDTH="$width" flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run \
    python3 -B ../tools/rewrite/preview.py node --input-type=module < ../tools/rewrite/routes/accounts.mjs
done
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run \
  python3 -B ../tools/rewrite/preview.py env ASTERING_LAB_DIR="$L/board/access" node tests/guest.mjs
```

## 账户请求的等待与重试

登录、记住账号、切换、清除记住的账号、邀请验证、注册、密码找回和邮箱确认共享一组限流提示。会话刷新和普通退出分别独立。HTTP 429 响应优先采用 Retry-After 的剩余秒数或 HTTP 日期，缺少时可读取 X-RateLimit-Reset。日期使用响应的 Date 对齐服务器时钟。没有有效时限时仅显示手动重试提示。计时采用截止时间，应用回到前台立即校准，隐藏时不运行计时器。读屏只播报一次限流原因，秒数可按需读取。

倒计时结束只重新启用按钮，不重新发送登录、退出或清除操作。当前会话已注销而设备会话清除失败时，保留明确的部分完成提示。选择再次清除仍须二次确认。在其他标签页切换或退出时，本页销毁当前登录表单和旧的账号名称，可手动重新加载记住的账号，避免多个标签页同时请求同一设备清单。

在候选端运行 `tools/rewrite/routes/accounts.mjs` 的命令见上节。另可重放两种限流情形，只发送合成请求并在浏览器内拦截全部写操作。

```bash
cd web
export ASTERING_LAB_DIR="$L"
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run \
  python3 -B ../tools/rewrite/preview.py node --input-type=module < ../tools/rewrite/routes/cooldown.mjs
```

2026-12-27，Chromium、WebKit 和 Firefox 的 320 宽中文、1366 宽英文浏览器均通过刷新与登录各自冷却、表单保留、到期不自动提交和手动重试，见 `$L/board/{th,wkth,ffth}68-throttle.log`。首次问题复现使用了默认限流，未放宽服务端额度。客户端另增加[握手退避](EVENTS.md)。

候选浏览器使用未修改的限流配置和新的 WS 预算，在 `auth69-account.log` 中以 1366 宽度为普通退出注入 HTTP 429，核对“记住此账号并切换”按钮仍可用，待倒计时结束由用户重新选择全部退出。320 宽 `auth69-small.log` 先为清理记住的账号注入 HTTP 503，再注入带两秒等待的 HTTP 429，核对期间保留账号、不自动提交、再次确认后真实清除。无关设备的会话仍可使用。前端 `alerts69-types.log` 0 个错误、0 个警告，`alerts69-units.log` 927 项单测通过。

- `SDK-260` 在打开 `/tasks/:id#comment-:id` 或引用的原评论不在本页时，对对应的任务与评论发起只读请求。见[任务编辑与讨论](TASK-EDITOR.md)。

## 2026-12-28 · 已登录账户的失效链接

单级旧书签与多级旧路径均保留访问地址，提供工作台和搜索两个出口。页面标题、正文和画面不回显查询参数或锚点。关闭搜索时仅在原按钮仍在、焦点空闲且没有其他弹窗时恢复焦点。只读公开访问仍按原分享范围处理。

`tools/rewrite/browser_apps.py missing` 使用两份临时数据库分别启动 .81 与 Rust。pw128、gate123 在 dual-lost128d-chromium、dual-lost128c-firefox、dual-lost128c-webkit 均完成 1366 英文和 390、320 中文触屏测试。检查键盘与触屏打开搜索、Esc 退出、返回工作台，再在新版断言焦点落回、浏览器返回、窄屏无横向溢出和单页导航无重载。早期 Chromium 版本关闭弹窗会丢焦点，修复后复测通过。另一次旧版资源请求遭遇网络切换，已保留原始失败日志并重跑两版。

## 2026-12-29 · 带分享信息的旧列表书签

邀请初始化先复用项目路由规范化，再取得项目、视图及任务目标。仅在授权项目一致时进入书签指定的视图与任务。项目不符时沿用分享项目默认视图，清掉原任务定位。地址清理、临时访客身份和原账号恢复分别验证。

同一个 opt324 服务上，旧网页 pw332aqa 的 `share-check-333old2-chromium` 把指定的列表 33 打开成默认看板 36。pw333c 的 `share-check-333c4-{chromium,firefox,webkit}` 均通过两种地址、只读限制、撤销、返回工作台和再进入私有项目。在进入私有项目前先断言本人近期列表返回 200、包含本人的任务且不含刚退出的访客项目。

早一轮 WebKit 在退出访客后立刻整页导航时报告一次近期列表请求被取消。另做 `hop-334wkb`、`hop-334ggb`，先完成列表、请求进行中整页导航、请求中站内切换三种时序均未复现页面异常。切页时已过时的查询允许取消。单次异常保留原始记录。
