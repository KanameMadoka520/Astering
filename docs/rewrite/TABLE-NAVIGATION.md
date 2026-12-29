# 任务表格的链接

在私人筛选表格打开「项目」列后，任务行显示实际有权访问的来源项目。任务标题和编号可用浏览器的链接菜单复制地址或开新标签。普通点击与键盘 Enter 继续打开当前筛选内的任务详情，Esc 返回表格并把焦点交给原入口。任务详情同时提供来源项目链接，触屏上可直接进入该项目。缺少来源目录记录时表格显示占位符。

旧 `.81` 的 `ProjectTable.vue` 在项目列、任务标题和任务编号中使用真实链接。修复前的候选表格用按钮打开任务，来源项目在表格和详情中仅显示文字。修复后，普通激活动作走现有侧栏及导航守卫，带修饰键的点击和中键遵循浏览器链接行为。访客继续使用原有链内任务入口。截图脱敏时隐藏任务及来源的文字和 href。

复验使用两个合成账号。来源所有者先给另一账号真实只读授权，后者将任务纳入私人筛选，以 Ctrl 点击和中键分别打开新任务标签，原表格仍在原地址。普通 Enter 打开详情，点击来源进入同一文档内的真实项目。来源所有者撤回授权后，服务端返回 403，筛选冷打开无对应任务和来源链接。桌面浏览器记录项目、任务和筛选对象的导航全程零业务写入。Chromium 在 Linux 上实测 Ctrl 和中键，macOS Cmd 与浏览器原生菜单保留链接语义。

`$ASTERING_LAB_DIR/project-table-links-final274c.log` 记录 .81 和 `gate274` 双版均通过，`candidate/table-links-touch-detail-390.png` 记录候选 390 触屏原地打开只读任务及其来源链接，桌面截图在各版 `table-links-before-click-1440.png`。先前 `project-table-links-diag274a` 记录浏览器收到 Ctrl 点击却未打开新页的单次失败，`project-table-links-diag274b` 在相同初版网页单独通过。冻结版明确把任务链接的默认打开目标设为新标签并保留普通激活动作的侧栏处理，最终用例点击前确认表格所在标签已获得焦点。`project-table-links-build274b.log` 的 Svelte 检查为零错误、零告警，导航和视图共 23 项单测通过。

`project-table-links-observe274b.log` 验证修复前的候选页面仍可开详情，来源与标题链接入口缺失。`project-table-links-table274a.log` 复跑原表格排序、筛选、触摸、键盘与只读路径，双版通过。`project-table-links-view-cache274a.log` 和 `project-table-links-relations274a.log` 在候选 1440 及 390 复跑跨列表、表格、看板的任务改名、完成、删除回读，以及父任务可见性与折叠。阿罗娜顺序用例同步调整了一处表格标题定位，本轮只检查该脚本语法。

在隔离实验环境用下列命令复验，输出目录每次使用新名称。旧网页仍使用实验环境配置的 .81 服务。`--observe` 搭配修复前的 `filter-layout-build274c-web` 验证旧入口缺失。

```bash
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/project_views.py table-links \
  "$ASTERING_LAB_DIR/project-table-links-review" \
  "$ASTERING_LAB_DIR/project-table-links-build274b-web"
```
