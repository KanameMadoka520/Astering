# 标签目录与任务标签

| 路径 | .81 和候选版的浏览器断言 | 证据 |
| --- | --- | --- |
| W074 标签目录 | 从目录直接打开指定标签的待办，筛选仅显示附有该标签的任务。两版校验同文档跳转。候选版额外检查搜索命中 25 项时以键盘翻到第 2 页，再返回第 1 页。 | `labels-flow-index-recheck3`（320 像素）、`labels-flow-index-wide-fix2`（1440 像素） |
| W075 新建标签 | 桌面进入表单后聚焦名称，320 像素上打开表单不自动唤出软键盘。已有名称通过 Enter 提交一次并回到目录。服务器回读确认标题及六位颜色值。候选版使用色板中的蓝色作为默认颜色。 | 同上，截图以 `01-new-label` 开头 |
| 任务标签的连续选择 | 390 像素连续选择两项已有标签并新建一项。ArrowDown 聚焦结果，Enter 提交后回到搜索框。真实服务记录三次不同标签的关联，任务回读三项且无重复。候选额外检查结果间移动及用 Escape 回到输入。 | `labels-flow-keyboard-recheck3`，对照 `labels-flow-keyboard-b.log` |

浏览器使用 Chromium 和减少动态设置。320 与 390 像素使用触控和移动视口；所有截图检查文档横向边界。测试使用各自的合成库、账号、项目和标签，页面和 API 均走同一个回环地址。这轮覆盖了三项连续关联，整组替换仍由 [标签 API 合同](../../tools/rewrite/labels_http.py) 覆盖。

回归前的 `pw163` 在 `labels-flow-keyboard-b.log` 记录了六个差异，三个选项不能由搜索框用 ArrowDown 聚焦，完成后搜索框也未恢复焦点。320 像素初次观察记录于 `labels-flow-index-b.log`，候选当时无法从键盘提交创建，保存时无默认色，目录缺少待办链接。随后校正了 Vue 的移动焦点预期与首页不同的任务锚点。旧版在两次复验中未出现预期入口，另一次第三项结果出现与实际焦点尚未同步，保留于同名前缀的 `fix1`、`fix2` 日志。最终入口核对使用实际 API 初始化，等待浏览器确认焦点。

在仓库根目录加载实验环境后可复验。每次使用一个尚未存在的证据目录名。截图与日志在 `$L`。

```bash
for suite in index index-wide keyboard; do
  flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
    tools/rewrite/labels_flow.py labels-flow-fix2 "labels-flow-${suite}-recheck" "$suite"
done
```

## 目录编辑与删除 · W074

- `tools/rewrite/labels_flow.py pw208 labels-flow-edit-209b edit` 320 触屏和 `pw208 labels-flow-edit-209d edit-wide --isolated` 1440 桌面均通过。gate196 和 .81 各自使用空白隔离库的合成样本。
- 实际打开一项已用于任务的标签并编辑名称与富文本，保留原本的颜色，重新读取详情和任务均得到新名。重载后取消一次删除，再确定一次。记录内只有一次编辑及一次删除，任务仍在且不含已删除标签。209a 初版脚本跳过了旧富文本编辑按钮。209c 旧页面重载遇到浏览器网络改变，209d 仅为功能复验使用独立浏览器回环。
- 此处不包含两个用户同时改名时的冲突解决，也未将内网回环用于网络性能计时。
