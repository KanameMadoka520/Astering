# 窄列时间、长标题与旋转后的日期

本轮针对执行书 §06 和 §12 的时间轴可读性。普通字号的三引擎、时区、全天、缩放和新建流程见[日历复核](CALENDAR-CHECKS.md)，同一范围的 500 条真实安排、密集区、详情返回和历史短项对照见[移动与密集日历](CALENDAR-UX.md)。

## 两个可复现缺口

- 320 宽三日视图中，100% 时间轴的实际卡宽约 75 像素。候选基线在此让长标题使用两行，却按一行时钟计算剩余空间。时间 `05:01`、`08:49`、`24:00` 和 `10:52` 的真实字形因此被裁掉。25% 和 250% 各有同类案例。现在按每张卡片的实际排布列数预留时钟行，起止时刻可在两端之间换行，标题只占余下的完整行。详情和当天安排提供完整标题。密集时仍可展开对应组和当天列表。
- 320 × 640、200% 根字号下，第二个日期完整可见 194 像素。转到 844 × 390 后三列都放得下，横向偏移被浏览器归零。再转回时，所选日期可见宽度变成零。横向恢复现在沿用已挂载日历记录的日期列中心，保留用户最近平移的位置。放得下所有列时浏览器仍显示全部日期，回窄屏时恢复原先的可见日期。

基线使用 `board-backdrop-resume` 候选构建、gate263 隔离库和 Chromium 153，证据为 `calendar-reading-before-d-chromium/{summary.json,320-100-timeline-100.png,320-200-return-from-rotation.png}`。专用脚本以 `record` 模式记下八处裁字与两种转屏丢列。浏览器轨迹、报告与截图均使用本地合成项目和真实 API。

## 候选构建验收

| 浏览器 | 阅读场景 | 证据目录 |
| --- | --- | --- |
| Chromium 153.0.8010.12 | 13 项通过 | `calendar-reading-a-chromium-repeat` |
| Firefox 155.0 | 13 项通过 | `calendar-reading-a-firefox` |
| WebKit 26.6 | 13 项通过 | `calendar-reading-a-webkit` |
| Chromium 的桌面标签页缩放 | 125%、150%、200%，以及恢复 100% | `calendar-reading-a-chromium-zoom` |

320、390 和 1366 宽下测试了 100%–200% 根字号与 25%、100%、250% 时间轴倍率。三个引擎均无裁字或页面横向溢出。短安排保留两端时刻，午夜和深夜的独立截止可单独读到或从当天安排查回。另验证了跨日箭头、纽约回拨时同一小时的两种 GMT 偏移，以及 19 条重叠安排。密集组先打开对应分组，再展开全天可读清单。转屏和展开零额外范围读取。

Chromium 转屏后恢复所选列的 194 像素可见宽度。手动滑到最右列后，转前和转后都保留 179 像素可见宽度。Firefox 和 WebKit 的对应日期可见宽度均为 209 像素，两次读数一致。各目录的 `summary.json` 保存测量，首屏 `320-100-timeline-100.png` 可与基线对照，`844-dense-full-day.png` 记录横屏的密集安排清单。

真实桌面缩放从 1440 物理像素宽开始。切到 125%、150% 和 200% 时，页面 CSS 宽为 1152、960 和 720，设备像素比同步变化。恢复 100% 后回到 1440，期间零额外日历范围读取。每组的 `.log` 和 `.exit` 保存在 `$L`，上述四组均退出 0。构建、类型检查和 1,487 项单测退出 0。Svelte 检查在本轮日历文件中没有诊断，同一检出目录的 `showcase/Custom.svelte` 有两条响应式绑定警告。

## 复跑

准备仓库现有的隔离数据库和 Playwright，并设 `ASTERING_TEST_PROFILE=gate263`。每轮使用新的证据目录名。测试中的账户时区为纽约，浏览器时区为巴黎。临时库包含长中英文标题、真实一分钟、独立 00:00 与 23:59 截止、午夜边界、夏令时回拨与 19 条有重叠的安排。测试对显示出的时钟逐字形核对完整性，并在最低缩放时打开真实折叠组查回安排。

```bash
for engine in chromium firefox webkit; do
  run="calendar-reading-repeat-$engine"
  result=0
  flock "$L/interactive.lock" nice -n15 python3 -B tools/rewrite/calendar_reading.py \
    calendar-reading-a "$run" "$engine" > "$L/$run.log" 2>&1 || result=$?
  printf '%s\n' "$result" > "$L/$run.exit"
done

run=calendar-reading-repeat-page-zoom
result=0
flock "$L/interactive.lock" nice -n15 python3 -B tools/rewrite/calendar_reading.py \
  calendar-reading-a "$run" chromium --mode page-zoom > "$L/$run.log" 2>&1 || result=$?
printf '%s\n' "$result" > "$L/$run.exit"
```

桌面缩放使用 Chromium 的标签页缩放接口，验明页面宽度和 `devicePixelRatio` 的变化。窄屏的大字号由 HTML 根字号设置，横竖切换由浏览器视口模拟。实体移动设备、系统级大字号和 Android WebView 留待设备复验。[启动器](../../tools/rewrite/calendar_reading.py) · [浏览器脚本](../../web/tests/calendar-reading.mjs)
