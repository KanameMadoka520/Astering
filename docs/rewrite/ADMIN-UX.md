# 团队与账号管理交互复验

2026-12-27。对照 [旧版账号页验收场景](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/views/user/settings/SiteAccounts.test.ts)、[多用户隔离说明](../multi-user-isolation.md)、[团队接口互读](TEAMS-CHECKS.md) 和 [管理授权清单](MANAGEMENT.md)。本轮使用独立生产构建与临时合成数据，覆盖成员加入、撤权后的可见范围、表单确认和错误恢复。

## 复现及修复

改动前，在 320 像素英文界面上测得四项回归。重新核对权限期间，停用按钮仍可提交。提交中的输入框变为禁用并失去焦点。服务器写入成功、列表尚未返回时，原停用入口仍留在页面，焦点落在页面主体。读取审计记录收到 403 后，标题仍显示目标用户名。基线记录见隔离实验目录中的 `admin-ux-probe-chromium.log`，当时脚本打印的是缺陷观测值。

| 场景 | 页面行为和判定 |
| --- | --- |
| 公开团队与加入 | 本站启用公开名录后，用户勾选包含公开团队，展开加入说明，可以选择自己的用户名、辨认管理员。管理员按用户名添加，默认角色为成员。新成员刷新名录后可打开团队。公开名录只用于发现，非成员打开资料链接收到 403，页面没有资料正文。沿用现有权限和接口，未增加自助入组或申请接口。 |
| 成员管理 | 选择成员时搜索失败可直接重试，查询词和输入焦点保留。选中用户后焦点转至当前角色。取消回到原入口，成功添加后清空原名单筛选。管理员降回普通成员时，重新读取权限后关闭管理弹窗、撤下管理操作并说明角色变化。移出团队后再读取，旧名册和资料消失。 |
| 账号确认 | 首次进入账号页先取得本次授权。权限复查保留输入及选区，暂停提交。提交中的字段只读，回车、取消键和重复操作不会再次发起请求。断网导致结果不明时保留草稿，返回清单核实状态后才能重新操作。写入回执到达即关闭弹窗，移除旧操作入口，聚焦仍在的原按钮或搜索框。慢读完成后不再抢焦点。 |
| 审计与拒绝 | 为测试翻页，先用正式接口生成 22 条合成记录。换页期间只保留数量和分页控件，上一页正文不可见。翻到末页仍保留按钮焦点。账号清单或审计返回 403 时撤下管理面板、目标用户名、回执、草稿和记录。普通读失败只隐藏旧快照，允许原地重试。 |
| 账号与角色 | 停用前同一个测试账号保留两个独立浏览器会话。停用回执显示已撤销两个会话。其一再次检查权限收到 401，其二直接刷新，两者都回到登录页。启用及撤销访问均产生审计记录。仅有用量权限的账号看不到账号管理入口。普通人访问受限直链无私有表单，未发起账号清单请求。未通过核验的注册邀请不展示团队或注册字段，重新核验保持键盘焦点。 |

## 隔离方法

[启动器](../../tools/rewrite/admin_ux.py) 在内部实验网络复核环境，复制合成基线到一次性数据库，创建空的临时文件目录，关闭邮件、Webhook。每个引擎单独启动两份回环 Rust 服务。主实例给 `mapper` 部署管理和用量权限，`reader` 仅有用量权限。另一实例使用同一份临时库，未授予这两个部署权限。[浏览器流程](../../tools/rewrite/admin-ux/checks.mjs) 在少数授权检查、清单和审计读取时把请求转给第二实例，检查同一测试登录收到的真实拒绝。团队的创建、加入、升降权和移出均在主实例完成，`editor` 和 `visitor` 使用不同浏览器上下文。

Playwright 暂停部分请求以控制先后顺序，单次中断成员搜索、邀请核验、账号状态提交和清单读取，模拟网络故障。前后台切换用页面可见性事件触发。权限、账号、成员、审计和邀请结果均由本地服务产生。成员权限通过重新读取同步，页面切回前台、主动刷新或前台周期检查后生效。

已准备好的隔离实验室中，从仓库根执行以下命令。每次启动器运行释放临时库和进程，保留截图。用独立的空输出目录开始构建。

```bash
source ../tools/env.sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate74 A3_WEB="$L/admin-ux-web"
(cd web && flock "$L/heavy.lock" nice -n15 node_modules/.bin/vite build --outDir "$A3_WEB")
for engine in chromium firefox webkit; do
  (
    if [[ "$engine" != chromium ]]; then source "$L/pw-env"; fi
    export GIO_USE_PROXY_RESOLVER=dummy GSETTINGS_BACKEND=memory
    tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/admin_ux.py "$engine"
  ) || exit $?
done
```

## 结果

独立 Vite 构建、格式检查和 TypeScript / Svelte 检查退出码均为 0。Svelte 检查无错误和警告。全量前端单测在单工作进程中通过 99 个文件、1,141 个测试。Chromium、Firefox、WebKit 各通过一次独立的四身份完整流程。对应目录下 `admin-ux-gate-{build,check,types,test,chromium,firefox,webkit}.log` 和同名 `.exit` 文件可查。构建仍提示公共 Three.js 包超过 500 kB。

核对 WebKit 时发现，停用账号后从原页面发起权限复查，旧请求可能在整个页面卸载后才返回。修复前日志 `admin-ux-run2-webkit.log` 记录了读取旧会话的异常。现已将查询绑定到发起时的会话，异步复查完成后先确认会话和栏目仍有效，再更新页面。

早期浏览器脚本模拟标签页回到前台后，仍把页面可见性固定为前台。随后强制刷新时 WebKit 报告六个请求加载失败。模拟切换结束后恢复原生可见性，补测双会话撤销与真实刷新。三个引擎均通过，记录在 `admin-ux-dual-{check,chromium,firefox,webkit}.log` 和同名 `.exit` 中。所有脚本保留对未处理异常的检查。

320 像素 WebKit 截图还显示，成功后虽然焦点回到搜索框，回执却落在视口下边缘。现在仅在关闭确认框时把回执滚入可见区域。测试在列表仍未返回时要求至少 95% 的回执可见，搜索框保持焦点。

2026-12-28 复核最终版本。上述源码和脚本均未晚于 12 月 27 日的独立构建。实验目录 `admin-ux-ux-{build,check,types,test,chromium,firefox,webkit}.log` 同名 `.exit` 全部为 0。类型检查为零错误、零警告，全量前端单测 99 个文件、1,141 个测试通过。三引擎均通过双会话、回执可见性、拒绝及焦点检查。每个引擎留存 21 张截图，共 63 张，各日志首行给出截图目录。

## 适用范围

本批视口与触控模拟覆盖 320 像素英文星辰主题、390 像素中文、1366 像素英文用量页。此次未在实体移动设备、软键盘或读屏器上验证。独立站点模块的正向注册与发放邀请见[管理复验](MANAGEMENT.md)。外部身份同步、跨租户部署配置和长期运行需另行验收。

## E173 / W017 站点用量追加对照

只读用量的刷新先核对当前会话的授权，获准后才读取快照。核验、读取或断线期间隐藏上一份私有汇总和账号。页面可见时每 60 秒重新读取，后台暂停，重新可见或恢复网络时重查。查询与显式刷新共用各自进行中的读取。刷新遇到普通读取错误可原地重试，撤权时从页面撤下旧数据与入口。

| 对照项 | 验证方式 |
| --- | --- |
| 桌面及移动快照 | 1440 像素英文和 390 像素中文。创建项目和任务后，核对 UI 数量与真实 API，展开各账号明细。查找不到匹配项时保留搜索焦点。用量授权的账号没有账号管理入口，直接请求管理清单返回 403。API 带 `no-store`，快照不含邮箱、密码与连接配置 |
| 定时、可见性和网络 | Chromium 推进浏览器定时器并派发可冒泡的合成可见性事件。前台到时读取一次，后台时钟推进不读，返回前台读取一次。候选补验浏览器离线时隐藏结果、重连后重新读取 |
| 权限变化和读取失败 | 一次 500 由测试注入，旧快照收起，重试后恢复。独立本机实例使用同一个临时数据库且撤回用量授权。手动刷新等待该实例的真实权限结果，结果拒绝后浏览器发零次快照请求。无用量授权的第二账号通过直达 URL 也不会触发请求。独立 API 探针确认该实例的快照接口返回 403 |

`account-flow-usage-f` 的双版 Chromium 流程通过，日志旁退出码为 0。构建及类型检查见 `account-flow-usage-build-d`、`account-flow-usage-types-d`，Svelte 为零错误、零警告。早期 `account-flow-usage-d` 一次未加载旧版文档，`account-flow-usage-e` 的旧版测试曾在合成事件未冒泡时等待超时。最终脚本把事件派发给浏览器正常传播路径，并只对明确记下的网络变化重试初始读取。

使用 [account_flow_usage.py](../../tools/rewrite/account_flow_usage.py) 和 [account-flow-usage.mjs](../../web/tests/account-flow-usage.mjs) 复验。先从当前源码在隔离目录生成独立 Web 构建，再将构建目录名和新的证据名传给脚本。每版使用独立临时库。实物设备、读屏、跨租户部署和外部计费未在本轮复验。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_usage.py \
  account-flow-usage-release-d account-flow-usage-review
```

## E172 / W016 真实 .81 浏览器补验

`account-flow-site-390-b` 和 `account-flow-site-1440-b` 均退出 0。Chromium 在 390 像素中文与 1440 像素英文视口上，分别操作 .81 与候选的独立测试库。通过实际页面停用、启用和撤销合成账号。停用后旧会话和重新登录均被拒绝，启用后所有者能继续打开既有私有项目，部署管理员读取这个未共享项目仍返回 403，撤销后刚签发的会话也失效。权限不足的第二身份在真实界面与接口均无法读取管理数据或提交变更。快照核对了账号状态、会话数和敏感字段边界，审计回读包含提交的原因。

390 像素复验另缩短可视区至 480 像素，逐一滚动并检查确认和取消两个按钮。截图保存在两次运行下按版本分组的目录。旧版在首轮 `account-flow-site-390-a` 的行定位阶段因组件相邻文字拼接而停止，改用行内用户名后通过。八组旧断言中的权限复查、受控请求停顿和审计分页等交互细节沿用本页既有隔离测试，追加运行集中覆盖真实双版写入和私有数据边界。

```bash
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/account_flow_site.py labels-flow-fix2 account-flow-site-review 390
```

`account-flow-site-races-final-1440` 和 `account-flow-site-races-final-390` 在 .81 与 gate138 通过真实冲突、翻页与撤权补验。保留一笔用户表单请求，由同一实验服务中的第二次操作先变更状态，放行后第一笔收到 409。等待期间重复回车和 Escape 均未发起第二笔请求，返回后用户名、说明和键盘焦点仍在原处。重新读取后通过页面真正启用账户并显示回执，停用前已有的会话仍返回 401。

两版分别以 25 条和 20 条审计记录为一页。等待第二页真实响应时隐藏旧记录并保留翻页键焦点，最后一页继续保留焦点。从末页返回时请求发往同一临时库的独立非管理员实例，实际 403 清除列表、审计和成功回执。权限由服务端判断，浏览器只控制请求时序。最终四次浏览器运行通过，日志为 `site-notes-final-a.log`。截图包括每个版本的 `01-stale-write.png`、`02-audit-read-pending.png`、`03-audit-last-page.png` 和 `04-audit-real-denial.png`。早期桌面轮的 .81 初始列表加载超时一次，选择器及两种语言的拒绝文案先后校正后，最终两种视口均完整通过。旧断言中的 500 注入、可见性恢复、拒绝列表读取和保留光标沿用本页已有候选验收。

```bash
ASTERING_TEST_PROFILE=gate138 flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/account_flow_site.py caldav-last-page account-flow-site-races-local 1440 --suite races
```
