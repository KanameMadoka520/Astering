# 时间轴大字与短事项的阅读

## 对照

`shortagenda282d` 的真实合成项目在 320 宽、200% 根字号下仍能出现右缘裁字。视口保留固定时间刻度，而日列宽 240 px。日期对齐后，原标签盒仍伸出视口 37 px。向右平移 18 px 后，标签首字又比固定时间栏右缘靠左 4 px。Chromium 的 `$L/calendar-timeline-text-shortagenda282d-chromium/summary.json` 记录了 14 处几何断言。`320-200-14-timeline-meter-reading.png` 和 `320-200-14-partial-pan.png` 保留前图。

长日程另有可读空间未使用。390 宽、200% 字号的 14:30–18:00 检验，原题名三行就显示省略号，时间下方仍留着可以容纳完整题名的空白。对照图为 `390-200-7-long-inspection-of-the-laboratory-ventilation-controls.png`。

## 调整

当一个事件或事件组独占本日一列，且列宽超过固定刻度右方的视口，标签在可读宽度内换行或显示省略号。横向平移时标签可跟随它所在的事件范围。事件矩形、可点击区域、时间位置与并排布局维持原算式。CSS 处理标签限宽与移动，沿用现有滚动和缩放状态。

较窄日列仅在卡片本身能容纳时使用最多五行题名，时间仍使用原先的行数预算，短事项保留完整时刻。中文年月通过匹配分段，浏览器无需支持正则后顾。

## 复验方式

专项使用 gate282 隔离项目。320 英文测试 14 日，390 中文和 2048 桌面英文测试当周。隔离浏览器时钟固定到项目日历的当周。00:00–00:07、05:00–05:01、12:00–12:05 均从实际日程数据回读，核对首字、时间、卡片边界和阅读框。另检查 14:30–18:00 长事项、同一列小幅平移、平移到次日、缩放对当前位置的影响，以及四个重叠短事项的摘要与详情。浏览器记录真实列表读取与零任务写入。

## 结果

`timeline282b` 在 Chromium、Firefox 和 WebKit 各通过三组。320 的标签右缘在视口内留出 7 px。平移 18 px 后题名首字距固定刻度栏 4 px，平移到次日时日列停在 240 px。两处的真实时间仍完整可读。平移后触屏打开详情可查看完整题名，关闭后停留在原位置。100% 调至 105% 后横向位置仍为 240 px，纵向时间锚点实测偏差 5–11 分钟。

390 的长事项在三引擎用三至五行完整显示题名和 `14:30–18:00`。320 与 390 的四个重叠短事项进入同一组，可从摘要进入日视图阅读。2048 上一个独立卡片与三个事项的分组摘要相邻，矩形没有交叠。Chromium 中三种布局的五个单项共 15 个卡片，前后宽高逐项一致。

同一候选下，既有 Chromium `short-events` 九例通过，覆盖 320、390、1440、2048 和 25% 至 250% 的时间尺度，日志为 `$L/calendar-flow-timeline-text-282b.log`。WebKit 的短横屏专项五例通过，保留了 390 中文日期分段的实际断言，日志为 `$L/calendar-short-agenda-timeline282b-webkit.log`。Svelte 检查零告警，80 项日历单测通过。

结果目录为 `$L/calendar-timeline-text-282b-{chromium,firefox,webkit}`。`320-200-14-partial-pan.png` 记录部分平移，`320-200-14-midnight-intake.png`、`320-200-14-pump-reset.png`、`320-200-14-noon-alignment.png` 记录原反馈时间，`390-200-7-long-inspection-of-the-laboratory-ventilation-controls.png` 和 `2048-100-7-overlap.png` 记录长事项与桌面并排。角标、滚动与字体来自隔离浏览器。Chromium 与 WebKit 用浏览器滚轮横移，Firefox 用原生滚动定位。未测实体手机帧率。

在已配置 gate282 的隔离实验环境用新的证据目录名称重跑。

```bash
flock "$L/interactive.lock" tools/rewrite/lab run python3 -Bu \
  tools/rewrite/calendar_timeline_text.py timeline282b calendar-timeline-text-recheck-webkit webkit
```
