# 时间线与版本对照的可读性

本轮按执行书 §06 和 §12 复核年度轨迹、归档事件、版本差异和恢复确认。已有的日期边界及真实恢复验收见[历史操作验收](HISTORY-JOURNEY.md)和[项目保存点](VERSIONS.md)。本轮使用 gate263 独立合成数据，在浏览器打开和取消恢复确认，恢复提交路径由测试主动拦截。

## 同一套真实 API 夹具

- 2024-12-29 至 2025-01-03 的安排在 2025 年从 1 月 1 日画起。与 10 月 13–17 日的第二段合计 8 天，图上保留空档。只有结束日的任务计为日期不全，无日期任务单独列举，两项均不增加排期。归档项目只有 12 月 31 日的真实截止，仍可看到截止点和归档状态，排期为零。切 10 月后只显示当月区间，再用 Enter 按日筛选。
- 归档项目保留真实归档里程碑和改名前的保存点。服务端不给恢复许可，版本页说明须先取消归档。另一项目保存后改了中文任务标题、优先级和正文，也加了一条真实评论。预检能读取有变化的恢复范围和保留的评论、权限。关闭确认后任务名仍为修改后的内容。

## 调整与画面对照

- 放大到 200% 后，320 宽年度轨迹的最后两个月会互相覆盖，月份数字及 10 月日标也会压到图条。标注区现随字号增高，空间不足时在年度轨迹标出季度起点，每个月的刻度线留在图区。切入单月后保留逐周日标，尾部日期向内对齐。
- 原版本对照把每个字段限制在独立的滚动区。320 宽、200% 字号时，保存正文还需在字段内部额外滚动 6,836 像素。现按同一字段组织当前值与保存值，宽屏左右对照，窄屏相邻叠排，先显示标题与优先级等短字段。打开对照后使用页面滚动即可读完正文两侧。变更入口将类型和操作放在标题上方，在这一场景把长标题的可用宽度恢复到 270 像素，原来为 106 像素。
- 窄屏确认框的长保存点名称原先把恢复影响推到首屏下方。现在将名称压缩到一行，按 Enter 可以展开完整名称，服务端的更新或移除计划紧跟其后，打开确认框就能看到。

## 浏览器结果

同一套夹具覆盖 320×640（200%）、390×844（150%）、1440×900（125%）和 2048×1070（100%）。Chromium 153.0.8010.12、Firefox 155.0 和 WebKit 26.6 各通过八组浏览器检查，布局异常和业务写入均为零。320 宽的 Chromium 复测中，日期字形最低至标注区第 25 像素，图区与刻度线均从第 32 像素开始。恢复影响由窗内约第 885 像素上移到第 254 像素，固定按钮从第 548 像素开始。

在 `/opt/astering/worklogs/a3` 下，`history-reading-before-d` 保存基线，`history-reading-d-{chromium,firefox,webkit}` 分别保存候选截图和 `summary.json`。重点对照 `320-200-year.png`、`320-200-changed-task.png`、`320-200-restore-review.png` 和 `2048-100-comparison.png`。两份长正文的真实末段分别留档为 `*-body-end-1.png` 和 `*-body-end-2.png`。构建、Worker 类型检查、Svelte 检查和 17 项单元用例记录在 `history-reading-d-build.log`，各次退出状态保存为同名 `.exit`。

## 隔离复跑

准备仓库现有的隔离数据库和 Playwright，并设 `ASTERING_TEST_PROFILE=gate263`。账户时区为上海，浏览器时区为巴黎。每次保存新的证据目录。使用 `calendar-reading-a` 加 `--mode record` 保留改动前的截图与裁剪测量。`history-reading-before-d` 为同夹具的 Chromium 基线，记录了 13 项布局差异。

```bash
for engine in chromium firefox webkit; do
  run="history-reading-repeat-$engine"
  result=0
  flock "$L/interactive.lock" nice -n15 python3 -B tools/rewrite/history_reading.py \
    history-reading-d "$run" "$engine" > "$L/$run.log" 2>&1 || result=$?
  printf '%s\n' "$result" > "$L/$run.exit"
done
```

浏览器验证根字号放大、时间轴从年度切到月份，以及桌面与触屏模拟视口。实体手机、系统字体放大、浏览器菜单缩放、Android WebView 和本轮实际恢复提交未验证。[启动器](../../tools/rewrite/history_reading.py) · [浏览器脚本](../../web/tests/history-reading.mjs)
