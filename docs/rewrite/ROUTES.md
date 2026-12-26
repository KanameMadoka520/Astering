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

- 旧组件层的全局快速操作与搜索、可重播引导、负载仪表和版本提示没有独立路由，地址表无法发现它们缺失。同步检查 [旧首页组件](../../frontend/src/components/home/) 和 [新外壳](../../web/src/shell/)。
- 快照无法验证实际持有授权的工时成功路径、有效第三方认证、真实外部迁移或安卓设备。没有开启的能力要保持隐藏或明确不可用。
- 页面内的筛选范围、批量与键盘操作、个人偏好、历史锚点和分享身份的数据边界按模块另行验收。一个数字参数样例不代表所有正负项目、超长参数和非法路径都已经通过。
