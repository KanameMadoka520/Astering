# 手机端看板触屏拖动录像

从工作台的项目地图选择「海岸站巡检」，打开该项目的看板。在「准备巡检」栏目长按「复核北塔防水接缝」卡片的拖动手柄，保持接触向右拖动，等看板滚向「待复核」并出现插入线后松手。点开已移动的卡片、查看详情并关闭详情返回。最后刷新页面，重新进入目标栏目并与真实服务端记录核对。

两个画面分别为 `390×844` 和 `320×640` CSS 像素，界面使用简体中文，录像为连续的静音 WebM，并附单独的中文字幕文件。`320×640` 另外在工作台的「地图设置」中选择「雪线观测」和「静态」，验证无三维画布时仍可选点进入项目。录制前用合成账号完成登录，画面只记录产品界面和真实操作。

## 修复前实测

`field-board-touch307c` 的命令和场内检查均退出 `0`。浏览器播放器回读了录像的尺寸与时长，两个尺寸均经看板界面执行唯一的真实移动 `PUT`，返回 `200`。服务器按目标栏目返回相同任务，位于原有卡片之前。打开和关闭任务详情后，目标栏仍显示该任务。刷新并重新选中目标栏后，任务和顺序再次与服务器记录一致。

| 尺寸 | 触屏按住至首次移动 | 录像 | 落卡回执后约 500ms 的页面 |
| --- | ---: | ---: | --- |
| `390×844` | `626ms` | `21.72s` | 看板吸附回「准备巡检」，目标卡片的标题按钮可见宽度 `0px`。真实点选「待复核」后出现 |
| `320×640` | `631ms` | `24.16s` | 工作台已选静态雪线场景。落卡后「待复核」活动，目标卡片的标题按钮可见 `178px`。再点栏目导航后对齐该栏 |

两次松手后焦点都仍在源栏导航按钮。现版 `BoardDrag.release` 在移动保存成功后，仅当焦点是 `document.body` 才调用 `locateAfterMove`。移动尺寸的横向强制吸附在拖动结束后恢复。录像保留了点击目标栏查看完整卡片的正常操作。

证据目录为 `$L/field-board-touch307c/`。各尺寸目录内含 `board-touch.webm`、`board-touch.zh-CN.vtt`、`result.json` 和关键步骤截图。`390/05-drag-marker.png` 和 `320/05-drag-marker.png` 为松手前的真实插入线，`320/02-map-static-setting.png` 为静态设置。早期 `307a` 保留了 390 原视口回到源栏时的超时和截图，`307b` 保留了早期静态设置选择器不匹配的日志。这两轮不计入最终两宽证据。

## 修复版实测

`field-board-touch309a` 的命令和场内检查均退出 `0`。两宽移动均只发出一个 `PUT`，返回真实 `200`，服务器确认同一任务位于目标栏首位。目标栏自动成为活动栏，两宽松手后均直接点卡片原处打开详情，关闭与刷新后仍读回同一任务和顺序。`320×640` 保留了显式切换静态雪线地图的步骤。

| 尺寸 | 松手后整卡可见宽度 | 整卡可见高度 | 静音录像 |
| --- | ---: | ---: | ---: |
| `390×844` | `351/351px` | `98/98px` | `22.44s` |
| `320×640` | `281/281px` | `98/98px` | `24.16s` |

两个尺寸的 `board-touch.webm`、`board-touch.zh-CN.vtt`、`result.json` 和关键步骤截图位于 `$L/field-board-touch309a/` 下的 `390/` 与 `320/`。`06-dropped.png` 显示松手后的完整目标卡片，`07-task-detail.png` 是直接触屏打开的任务详情。

延迟回执的 `field-board-touch309b` 也双退出 `0`。真实 Rust 服务接收原始移动请求并返回 `200`。测试在将该响应交给页面前，通过独立 API 确认任务已排入「待复核」首位，再用触屏切到「等待排班」。释放回执后，活动栏始终是「等待排班」，横向滚动位置保持 `1083px`，该栏的卡片仍可见。最后人工回到「待复核」，刷新后仍读回移动记录。证据见 `$L/field-board-touch309b/390/` 的 `result.json`、27.12 秒录像及 `05a-user-selected-station.png`、`05b-held-station-after-receipt.png`。

## 修复版复跑

修复版使用 `opt304` 和 `$L/board/bundles/pw309touch`，要求 Vite 打包退出 `0` 并记录实际产物校验值。两个录制尺寸分别确定目标栏目已活动，且整张卡片在看板和手机窗口的可见区域内，最多允许 `2px` 的坐标误差。点击详情使用屏幕上的真实触点，没有在落卡和打开详情之间点栏目导航或滚动对齐。

延迟回执用例另起合成库。浏览器测试将原始 `PUT` 转发给真实 Rust 服务，先确认服务端已保存新栏目和相对顺序，暂时扣住传给页面的原始 `200` 响应。用户在等待时点第三栏，随后释放响应。测试检查活动栏目、当前卡片和横向滚动位置，确认迟到回执到达后仍停留在用户选的栏位。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/field_board_touch.py field-board-touch309x --bundle pw309touch --scenario fixed
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/field_board_touch.py field-board-touch309y --bundle pw309touch --scenario delayed
```

修复版正向录像默认覆盖两个尺寸，延迟回执默认单跑 `390×844`。可用 `--width 390` 或 `--width 320` 单独复验，`--smoke` 保留断言并省略录像停留。每轮使用新的证据编号。

## 修复前对照复跑

组合固定为 `opt297` 和 `$L/board/bundles/pw305f`。脚本要求冻结组合的 Vite 与 Worker 退出码均为 `0`，并记录二进制和前端清单的 SHA-256。每个尺寸使用独立 PostgreSQL 临时数据库、独立账号和真实任务。Chromium 通过私有网络提交触屏事件，检查浏览器分发的可信触点、按住的时间、插入线、唯一的跨栏 `PUT` 和任务顺序。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=opt297
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/field_board_touch.py field-board-touch307z
```

每次更换证据编号。两个尺寸依次运行。验收使用 Chromium 的触屏模拟，真实手机和 Android WebView 留作实机验收。
