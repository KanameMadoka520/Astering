# 管理和个人注销

[管理入口](../../web/src/management/Management.svelte) 的每个栏目独立授权。设置菜单只展示当前角色可以访问的入口，进入页面重新检查真人会话以及服务端资格，服务器再校验每个请求。管理查询在组件离开后立即从该账号的内存查询缓存回收。密码和邀请链接不进入持久化存储或列表查询。

| 深链接 | 判断依据 | 操作和边界 |
|---|---|---|
| /user/settings/accounts | systemAccountsAccess，获准的有效真人 | 账号、角色、用量、预警、历史。启用、停用与撤销访问时核对用户名、影响范围及预期状态，明确当前用户、管理员和机器人的限制 |
| /user/settings/usage | systemUsageAccess | 数据口径、快照时间和未完成提示，按用量、近期新项目等筛选排序。无密码、邮箱、会话或修改入口 |
| /user/settings/mail-server | systemSettingsAccess | SMTP 地址、认证和 TLS 参数，原密码留空保留，切换主机或用户名需重输。提交携带服务器版本号。冲突时需要核对并重新加载 |
| /user/settings/deletion | user_deletion_enabled，已安排注销时仍允许撤销 | 明确提示作用范围与备份入口。邮件链接只在登录交接中短暂使用片段，展示前立即清除，必须手动确认。外部认证不要求本地密码 |
| /admin、/admin/users、/admin/projects | 已开启 administration 的站点管理员 | 按需加载实例概览、用户与角色、登录状态、重置密码、预约或立即注销及所有权转交。避免通过管理工具停用自己 |
| /admin/invite-links | 站点管理员，还需开启 invitations | 选择团队、有效期和次数，邀请链接只展示一次，撤销前确认对现有成员的影响 |

部署运维、用量查看、邮件设置和站点管理员是分别授权的职责。管理授权的服务端约束参见[账号与协作](../../server/crates/app/src/collaboration/README.md)、[实例管理](../../server/crates/app/src/admin/README.md)、[注销清理](../../server/crates/app/src/retirement/README.md)。有权访问部署界面并不自动获得用户项目、会话内容或站点管理角色。

## 站点模块和角色

Astering 启动时读取 `ASTERING_MODULES`。不设置时三个模块全部启用。指定 `none` 可全部关闭，或用逗号分隔 `administration`、`invitations`、`time_tracking`。成员邀请需要同时启用站点管理。重复、未知条目或缺少前置模块会中止启动。关闭模块不会删除已记录的工时或已加入的成员。多进程部署应统一配置后重启。操作日志走独立开关 `ASTERING_AUDIT_ENABLED`，默认关闭。生产部署如需记录操作，请准备[独占日志目录](../../server/crates/app/src/admin/README.md#管理审计)。

通过本机维护命令 `astering user set-admin USER --admin` 授予站点角色，`USER` 为目标用户名。撤回使用 `--no-admin`。站点管理需要有效真人会话。已有角色从用户表保留，迁移不会根据用户名或系统运维配置暗中提升身份。切换前显式核对维护者与站点管理员名单，避免丢失必要权限。管理员查看项目归属时不会得到正文、封面或成员私有会话。移交前核实原所有者，目标不能为机器人、无效账号或受保护的运维账号。默认项目应先由所属成员重新指定。阿罗娜工具、分享访客和 API 令牌不继承管理入口。

### 正向与关闭对照

- 本地执行 `tools/rewrite/lab run python3 -B tools/rewrite/management_contract.py`。本轮在 gate113、gate114 独立合成库通过九组检查。包括管理员授予和撤销后的原会话、重置与改密邮件回环、目标保护、拒绝失效的原所有者、并发领取一次邀请、团队授权撤回、注册事务回滚、提交时出错不发送改密邮件、不产生成功操作记录。
- 浏览器使用 `tools/rewrite/lab run python3 -B tools/rewrite/management_browser.py`，提供当前构建目录 `A3_WEB`、实验目录内的证据子目录 `ADMIN_EVIDENCE` 和浏览器 `ENGINE`。使用随机合成账号，在仅允许回环服务来源的管理和访客两个浏览器上下文中完成全程，最后核对团队成员和已撤销链接。脚本不保留注册链接截图。
- 关闭实例使用 [24 个 SDK 操作的对照](FEATURE-GATES-CHECKS.md)，工时的独立证据见 [TIME-CHECKS](TIME-CHECKS.md)。

## 早期部署管理复跑证据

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

本轮管理单元测试 6 个，Svelte 类型检查 0 错误、0 警告。Chromium、WebKit、Firefox 在 1366、390、320 像素均通过真实账号搜索、禁用、启用、凭据撤销、审核、用量明细、邮件设置保存和横向溢出检查。另验证了英文只读角色、注销确认和撤销、无权直链隐藏且不请求管理数据。证据为实验目录中的 mgmt-type5.log、mgmt-unit2.log、mgmt2-{chromium,webkit,firefox}.log 和 management/ 截图。上述记录对应早期部署管理入口。独立站点模块另行验证。旧接口没有原子版本条件的用户和项目写入，前端立即复读并比较用户、角色、所有者与更新时间，仍有读写间并发窗口。真实移动设备、投递服务和长期浏览器运行另行验收。

## 原生站点管理复验

`mgui114c-{chromium,webkit,firefox}` 各以 gate114 和 pw114c 完成 1366 中文、390 英文、320 中文三个视口，退出码均为 0。单个引擎使用一份独立库和目录。以不同站点管理员检查三个启用模块和关闭的日志，搜索到受保护的部署运维账号时，页面不显示管理入口。320 像素宽时把排序和所有者收进可展开筛选，首条项目可见。先以无效编号触发错误，之后修订、排除默认项目、重置。初次测试发现输入校验结果改变会引起表单重新初始化，修复后复测通过。另核对单次邀请、会话隔离、注册成功、撤回链接与团队成员留存。上述均使用临时用户、回环地址与浏览器模拟视口。

## 搜索所有者、身份确认与旧邀请响应

在站点的项目列表，按用户名、邮箱或编号筛选所有者。名字搜索防抖 220 毫秒，中文输入法尚未完成时等候。输入一串数字直接按编号处理，也可以给用户名加 @。只从管理员可见的账户列表查询，列出前 20 个匹配项。筛选后显示当前用户标签，点重置可恢复整表。项目转交仍需单独选择接收人并确认其用户名。

邀请链接的凭据会从地址栏移除。在同一标签页、同一注册表单内打开第二个邀请时，需要识别清理过的根路径。只有正在处理邀请的表单接受这个相对片段，新打开的首页不会消费它。测试延后旧响应，验证更新的表单不受其覆盖。

以 gate116 和 pw117 在 1366 中文、390 英文、320 中文验收旧版 E001 至 E004 的操作。附加脚本见 [actions.mjs](../../tools/rewrite/admin-ux/actions.mjs) 和 [隔离重启核对](../../tools/rewrite/management_browser.py)。

- 真实临时站点和独立会话修改密码、停用和启用，刷新后核对状态。标题和用户组合搜索，核对升降序、错误确认不得提交、一次仅转交指定的项目，服务重启后用新凭据分别核对新旧所有者和保留的另一个项目。
- 用第二个链接完成注册，核对消耗次数、撤销、团队普通成员关系。浏览器测试禁用服务工作线程以独立验证 Web 端。没有访问真实邮箱。
- `mgui117c-chromium`、`mgui117d-webkit`、`mgui117d-firefox` 退出码 0。首次准备遇到合成登录速率限制，提高测试进程的匿名限额。改掉仅匹配禁用选项的断言，改查禁用状态提示和选择框。WebKit 的 `mgui117c` 已撤销链接，但在收尾时报告页面异常，添加脱敏阶段记录后同一产物完整重跑未复现。保留该失败日志。
