# 私人筛选的视图管理

同一个私人筛选可以收集多个项目的任务。筛选所有者可以在筛选内选择「管理视图」，新建、命名、排序和删除自己的列表、表格、看板或甘特视图。已知的 `/lists/<负值>/settings/views` 链接仍可打开同一页面。返回筛选时优先恢复进入管理页前的视图。该视图已删除时，返回可用的默认视图。

| 对照 | 浏览器与服务端证据 |
| --- | --- |
| .81 原流程 | 1440 桌面与 390 触屏从项目目录卡片的「Views」进入管理页，实际新建表格。经 API 回读同一视图，在表格看到两个项目各自匹配的任务，已完成的任务被排除。 |
| 修复前 | `pw274e-web`／`gate274` 的筛选没有管理入口，原管理地址显示 `Page not found`。同一账号直接调用既有 API 可以新建并打开表格。 |
| 修复后 | 1440 与 390 从筛选原地进入管理页，真写新建、排序、改名和确认删除共四次，取消删除零写入。打开视图、返回、冷刷新继续保留选中视图，删除后原任务仍可查看。 |
| 权限 | 真实第二账号拥有来源项目，仍被服务端拒绝读取或修改第一个账号的私人筛选视图。第二账号浏览器直接打开管理页也没有视图名称和写入入口。筛选所有者对自有来源任务可操作完成状态，共享只读来源的完成操作仍禁用。 |
| 脱敏 | 已脱敏的筛选通过浏览器前进进入管理页时只显示通用标题及退出脱敏按钮。页面标题保留为 `Astering`，视图名、表单字段和删除入口不进入 DOM。退出脱敏后恢复原选中视图。 |

`$ASTERING_LAB_DIR/filter-layout-final274b.log` 对应 390，`filter-layout-final274c.log` 对应 1440，退出码均为 0。两个证据目录下均有双版管理页、新表格及脱敏截图。修复前的截图位于 `filter-layout-observe274b/candidate/candidate-filter-views-missing.png`，该轮候选段通过，旧版自动化步骤缺少表单失焦。`filter-layout-observe274c.log` 记录补足真实失焦操作后的旧版通过。最终冻结网页 `filter-layout-build274c-web`，`filter-layout-build274c.log` 的 Svelte 检查为零错误、零告警，导航和视图单测共 23 项通过。

在已初始化的隔离实验环境用下列命令复验。证据名每次使用新值。用原静态包 `pw274e-web` 与 `--observe` 运行修复前对照。独立数据库和回环网络仅使用合成账号。已实测 Chromium 桌面及模拟触屏。

```bash
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/filter_layout_flow.py \
  "$ASTERING_LAB_DIR/filter-layout-build274c-web" filter-layout-review --width 390
```
