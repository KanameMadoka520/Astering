# 管理和个人注销

[管理入口](../../web/src/management/Management.svelte) 的每个栏目独立授权。设置菜单只展示当前角色可以访问的入口，进入页面重新检查真人会话以及服务端资格，服务器再校验每个请求。管理查询在组件离开后立即从该账号的内存查询缓存回收。密码和邀请链接不进入持久化存储或列表查询。

| 深链接 | 判断依据 | 操作和边界 |
|---|---|---|
| /user/settings/accounts | systemAccountsAccess，获准的有效真人 | 账号、角色、用量、预警、历史。启用、停用与撤销访问时核对用户名、影响范围及预期状态，明确当前用户、管理员和机器人的限制 |
| /user/settings/usage | systemUsageAccess | 数据口径、快照时间和未完成提示，按用量、近期新项目等筛选排序。无密码、邮箱、会话或修改入口 |
| /user/settings/mail-server | systemSettingsAccess | SMTP 地址、认证和 TLS 参数，原密码留空保留，切换主机或用户名需重输。提交携带服务器版本号。冲突时需要核对并重新加载 |
| /user/settings/deletion | user_deletion_enabled，已安排注销时仍允许撤销 | 明确提示作用范围与备份入口。邮件链接只在登录交接中短暂使用片段，展示前立即清除，必须手动确认。外部认证不要求本地密码 |
| /admin、/admin/users、/admin/projects | 站点管理员和正式 admin_panel 许可 | 按需加载实例概览、用户与角色、登录状态、重置密码、预约或立即注销及所有权转交。避免通过管理工具停用自己 |
| /admin/invite-links | 同时需要正式 user_invites 许可 | 选择团队、有效期和次数，邀请链接只展示一次，撤销前确认对现有成员的影响 |

自研部署管理和许可功能相互独立。管理授权的服务端约束参见[账号与协作](../../server/crates/app/src/collaboration/README.md)、[实例管理](../../server/crates/app/src/admin/README.md)、[注销清理](../../server/crates/app/src/retirement/README.md)。有权访问部署界面并不自动获得用户项目、会话内容或实例许可。

## 可复跑证据

在已有的隔离实验网络和安装 .81 基线的 identity 合成库执行。浏览器测试脚本单独启动临时 Rust 实例，合成凭据通过匿名管道传递，浏览器只允许其回环地址。发信服务保持关闭，注销时使用合成邮箱证明。不会删除真实数据，也不访问任何许可服务器。

```bash
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L"
source /opt/astering/tools/env.sh
(cd server && cargo build --locked -p astering)
(cd web && pnpm typecheck && pnpm exec vitest run src/management && pnpm exec vite build --outDir "$L/management/dist" --emptyOutDir)
if test -f "$L/pw-env"; then source "$L/pw-env"; fi
for engine in chromium webkit firefox; do
  unset BROWSER_PATH
  if test "$engine" = webkit && test -x "$L/wk-browser"; then export BROWSER_PATH="$L/wk-browser"; fi
  ENGINE="$engine" tools/rewrite/lab run python3 -Bu tools/rewrite/management_ui.py
done
```

本轮管理单元测试 6 个，Svelte 类型检查 0 错误、0 警告。Chromium、WebKit、Firefox 在 1366、390、320 像素均通过真实账号搜索、禁用、启用、凭据撤销、审核、用量明细、邮件设置保存和横向溢出检查。另验证了英文只读角色、注销确认和撤销、无权直链隐藏且不请求许可数据。证据为实验目录中的 mgmt-type5.log、mgmt-unit2.log、mgmt2-{chromium,webkit,firefox}.log 和 management/ 截图。没有用真实授权或模拟许可，受限功能的成功路径必须在有权环境另行验证。旧接口没有原子版本条件的用户和项目写入，前端立即复读并比较用户、角色、所有者与更新时间，仍有读写间并发窗口。真实移动设备、投递服务和长期浏览器运行另行验收。
