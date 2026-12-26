# .81 地址兼容核对

[地址快照](ROUTES.csv) 来自 [Vue 的入口定义](../../frontend/src/router/index.ts) 与 [Svelte 的解析测试](../../web/src/core/routes.test.ts)。共 85 条路径字面量，包括两个通配兜底、`/admin` 与空子路径、`/lists` 旧别名。快照保留源行号、旧路径、合成样例路径与实际解析结果。参数、示例开放授权回调和片段不进入快照。相对路径归到 `/admin`，两个兜底进入缺页，其他样例均有目标。

```bash
cd web
pnpm exec vitest run src/core/routes.test.ts
# 调整了路由后，单独复核生成的差异
ASTERING_REGENERATE_ROUTES=1 pnpm exec vitest run src/core/routes.test.ts
git diff -- ../docs/rewrite/ROUTES.csv
```

测试调用会话入口、分享邀请和普通路由的实际解析函数。`/p/` 另检查公开页拆包入口，真实匿名访问与 Cookie 边界见 [公开页](SHOWCASE.md)。登录、管理和外部服务仍受部署、角色与许可控制。识别地址只验证第一层，不计入产品功能、后端权限或业务操作通过数。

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
| 仅新版 | 16 |
| 仅旧版 | 6 |
| 两端都无直接引用 | 36 |

旧版独有的 6 项中，`SDK-056` 的 `useRunAI` 在旧版只有封装声明，没有调用组件。新版对话通过会话和运行接口处理。另 5 项是全量更新。前端保存筛选、标签、项目、视图、评论分别调用 `SDK-096`、`105`、`158`、`203`、`261` 的 PATCH 路径。旧客户端仍需要 `097`、`106`、`159`、`204`、`262` 的 PUT 兼容。36 个两端无引用的方法覆盖安卓通知与片段导入、外部 OAuth、Atom、健康检查、工时和其他读写变体，继续按台账验证。新增的 16 项直接引用包括自动化运行结果、阿罗娜以外的普通笔记片段追加、按编号取任务、机器人账户单读、评论更新等。

```bash
cd web
node --input-type=module < ../tools/rewrite/routes/sdk-usage.mjs
# 修改 SDK 调用后重新生成并审查差异
ASTERING_REGENERATE_SDK_USAGE=1 node --input-type=module < ../tools/rewrite/routes/sdk-usage.mjs
git diff -- ../docs/rewrite/SDK-USAGE.csv
```

- `SDK-269` 在任务详情真实数据抵达、抽屉可见且该任务未读时才回执。遮罩、访客、隐藏页面和列表预取均不自动标记。失败显示重试，成功后只更新当前账号缓存的任务状态，保持其他编辑字段和缓存时间。
- `SDK-304` 额外提供“退出此浏览器全部账号”，需要在确认框再次确认。原来的“退出登录”“记住此账号并切换”仍独立。全部退出依次撤销当前登录与浏览器记住的其他登录，因为当前账号可能从未选择记住。清除其余会话未确认时，登录页明确提示并允许二次确认后重试。其他设备不受影响。星图草稿仍仅在选择对应复选框时清除本机当前账号的草稿。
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
