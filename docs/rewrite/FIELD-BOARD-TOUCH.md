# 看板触屏和鼠标拖动录像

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


## 桌面鼠标移动与连接恢复复跑

桌面场景使用简体中文、`1366×850` 和工作台标准画质。从项目地图进入看板后，用鼠标按住卡片手柄，移动到目标栏的插入线再松开。首次松手时只中断该操作的精确 `PUT`，浏览器连接错误前后均通过独立 API 确认任务仍在原栏目，再检查页面的未收到回执提示。连接中断后源栏应该仍然活动。恢复请求后，重新用鼠标拖动同一卡片，校对唯一一条真实 `200`、目标栏的卡片顺序和同一任务 ID。目标栏应该切为活动栏，整张卡片在视口内。直接点开卡片，关闭详情后返回工作台，再核对服务端记录。

`field-board-touch310e` 以 `opt304 + pw310field` 通过了中断、重拖和后端单次保存的断言，但第二次松手后「待复核」已有完整任务卡片，顶部仍高亮「准备巡检」。退出 `1`，详见 `$L/field-board-touch310e.log` 和 `$L/field-board-touch310e/1366/failure.png`。此前的 `310d` 在实际拖动前遇到测试定位器超时。两次均保留原始失败产物。

修复包 `opt304 + pw312drop` 的 `field-board-touch312a` 命令和场内检查均退出 `0`。首次中断的浏览器报 `ERR_INTERNET_DISCONNECTED`，真实 Rust 服务保持原栏目与原任务，页面显示「未收到保存回执，请先核对结果，避免重复提交」，仍高亮源栏。第二次鼠标拖动收到唯一的真实 `200`。目标栏成为活动栏，滚动位置保持 `0px`，卡片完整可见 `304.5×71.39px`。直接点击卡片后正确显示原任务详情与目标栏目，关闭详情再返回工作台，独立 API 仍确认该任务只出现一次，排在目标栏原有卡片之前。浏览器播放器回读到的视频尺寸为 `1366×850`，时长 `29.04s`。

| 证据 | 文件 |
| --- | --- |
| 连续静音录像和中文字幕 | `$L/field-board-touch312a/1366/board-touch.webm`、`board-touch.zh-CN.vtt` |
| 移动失败提示、成功目标栏和返回工作台 | 同目录的 `05a-first-request-failed.png`、`06-dropped.png`、`09-return-to-workspace.png` |
| 实际结果与毫秒时间线 | 同目录的 `result.json`、`desktop-timeline.json` |

时间线中，第二次保存回执在 `16330ms`，源卡拖动按钮于 `16436ms` 触发以该按钮为目标的 `blur`。随后于 `16598ms` 读到活动栏由 `10` 变成 `11`，焦点转到目标栏原任务的标题按钮。全程使用隔离 Chromium、Rust 和一次性合成数据库。

旧包的短观察 `field-board-touch312b` 记录了相同的按钮级 `blur`。回执在 `3810ms`，按钮失焦在 `3855ms`，`3955ms` 时活动栏仍为 `10`，焦点回落到 `BODY`，目标卡片仍然完整可见。返回工作台的截图已保存，最后被一次浏览器页面错误判为退出 `1`。同一旧包的 `313b`、`313d` 复查定位为第二次拖动松手附近的 Svelte `state_unsafe_mutation`。`313d` 的栈指向窗口捕获按钮的 `blur` 后，同步写入 `BoardDrag.landing` 的回调。采用窗口非捕获监听的 `pw312drop` 在无录像停留的严格对照 `313c` 中同样通过，内外退出 `0`。旧包的焦点与错误证据见 `$L/field-board-touch312b/1366/desktop-timeline.json` 和 `$L/field-board-touch313d/1366/browser-errors.json`，修复包短对照见 `$L/field-board-touch313c/1366/result.json`。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/field_board_touch.py field-board-touch312z --bundle pw312drop --profile opt304 --scenario desktop
```

脚本将运行时的 Rust 与 Vite 清单 SHA-256 写入 `build.json`。复跑同一冻结组合时可以传入该文件中已核验的两项摘要，分别使用 `--app-sha256` 和 `--manifest-sha256`，在创建临时数据库前比对。每次更换证据编号。`--smoke` 保留业务断言，省略录像和停留。

`desktop-timeline.json` 记录每次松手前后、连接失败前后和真实回执到达时的毫秒顺序，以及活动栏、焦点节点、相关 ID 和滚动位置。用 `--scenario desktop-observe --smoke` 可在旧候选上继续通过直接点击校验几何和记录焦点变化。这个观察模式专用于定位活动栏问题。正式 `desktop` 会把活动栏停在原栏判为失败。

## 合并后复查

`opt304 + pw312drop` 的 `field-board-touch312a`、`312i`、`312j` 覆盖同一构建的 1366 鼠标、390 与 320 触摸、390 迟到回执，内外层均退出 0。390 和 320 正向录像为 22.12、24.08 秒，迟到场景为 27.24 秒。原 `312g/h` 触屏探针误用浏览器上下文外的 desktop 标志；明确传递参数后原严格断言通过。所有端都要求成功跨栏时活动站与任务同栏。窗口失焦仅监听窗口本身，子按钮卸载时触发的 blur 不再撤销定位。


## 已保存但回执丢失

`desktop-reconcile` 仍从工作台进入标准画质看板，只进行一次真实鼠标拖动。驱动把原始移动请求转发给 Rust，核对真实 `200` 和目标栏目中的同一任务 ID 与顺序，再中断传给浏览器的原始回执。独立核对使用浏览器页面外的 API 请求。页面的第一次主动看板 GET 单独计时，测试还检查无第二次写入、显示服务器读回位置的提示，以及目标卡片、标题按钮焦点、直接打开任务详情和刷新后的服务器记录。

`field-board-touch313a` 用 `opt304 + pw312drop` 复现了先前行为。唯一的移动请求在 `2350ms` 发起，`2412ms` 时已独立确认 Rust 保存成功，`2415ms` 浏览器报连接错误。在随后的八秒等候窗口内未观测到页面主动读看板，界面仍显示源栏目和未收到回执提示，源卡的拖动按钮保有焦点。严格用例内外均退出 `1`。证据见 `$L/field-board-touch313a/1366/desktop-timeline.json`、`$L/field-board-touch313a/1366/failure.png` 和 `$L/field-board-touch313a.log`。

`field-board-touch313e` 用 `opt304 + pw313board` 通过，内外均退出 `0`。一次移动在 `9887ms` 已经真实保存，`9905ms` 浏览器报连接错误，当时主动发出看板 GET，于 `9924ms` 收到真实 `200`。浏览器未收到移动 PUT 响应，界面显示「服务器显示任务已在目标位置。」，全程未使用「已移动」提示。目标卡片完整可见，活动栏目和键盘焦点迁移到目标栏原任务的标题按钮。直接点开并关闭详情、刷新看板后，还是同一任务 ID 和目标中的原有顺序。浏览器复读录像为 `1366×850`、`25.80s`。同一组合的 `313f` 也通过了原有的首次请求未送达、源栏保留、用户重拖、唯一真实回执和返回工作台流程，内外均退出 `0`。对照见 `$L/field-board-touch313f/1366/result.json`。

| 证据 | 文件 |
| --- | --- |
| 连续静音录像和中文字幕 | `$L/field-board-touch313e/1366/board-touch.webm`、`board-touch.zh-CN.vtt` |
| 独立读回的提示和刷新后的目标位置 | 同目录的 `05a-readback.png`、`09-reload-persisted.png` |
| 单次 PUT、浏览器零 PUT 回执、自动 GET 和焦点 | 同目录的 `result.json`、`desktop-timeline.json` |

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/field_board_touch.py field-board-touch313z --bundle pw313board --profile opt304 --scenario desktop-reconcile
```

最终的 `opt304 + pw313read` 通过桌面两组复验。该候选的读回校验忽略仅由本地缓存写回产生的变化。网络实测仍监听真实请求和回执，缓存边界另有独立单测。

| 证据 | 实际结果 |
| --- | --- |
| `field-board-touch314c` 已写入但回执丢失 | 内外均退出 `0`。一次 PUT 于 `10303ms` 已真实保存，`10309ms` 浏览器报连接错误，`10313ms` 主动发出看板 GET，`10331ms` 收到真实 `200`。目标栏、标题焦点、直达详情及刷新持久均通过。静音录像为 `1366×850`、`26.32s`，和中文字幕、截图、结果与时间线一起保存在 `$L/field-board-touch314c/1366/` |
| `field-board-touch314d` 请求未送达与明确重拖 | 内外均退出 `0`。首次仍提示未确认且保留源卡和活动栏目，用户重拖才实际落库一次。关闭详情并返回工作台，独立 API 确认保存。结果和时间线位于 `$L/field-board-touch314d/1366/` |

将上例的 `--bundle pw313board` 替换为 `--bundle pw313read` 即可复跑最终录像。断网重拖的短复验改用 `--scenario desktop --smoke`。两轮均校验冻结的 Rust 和 Vite 清单 SHA-256。

同包手机 `field-board-touch314i` 在 390×844 与 320×640 的正常拖动、目标标题焦点、打开详情及刷新持久化都通过。`field-board-touch314j` 在 390×844 收到延迟回执时保留后续手动选择的栏目。以上主进程均退出 0。三份字幕和录像已分别核对。底层测试 `pw313neg-unit` 保留了仅依赖数据更新计数时的本地写入误判。修正后 `pw313b-unit` 的 7 个文件共 46 项通过，覆盖未挂载的目录、部分加载栏、同栏排序、相邻任务改变、读取失败、切号与不可信的本地回写。最终 `pw313read` 产物、Worker 和 Svelte 检查均退出 0。
