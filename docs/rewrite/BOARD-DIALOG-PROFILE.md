# 万卡看板重复打开详情的浏览器诊断

使用 `opt304` 与 `pw319keys`，在只读操作的临时 ATLAS 克隆中打开详情。项目有 30 栏、10,000 张卡。Chromium 153.0.8010.12，禁用 Service Worker。390 × 844 使用触屏输入与四倍 CPU 降速，1366 × 720 使用鼠标与原速。每个变体和宽度各打开三次，计时汇总排除每个新上下文的首开。所有变体均在冻结构建上通过测试注入，产品保留原实现。

初次跟踪中，手机整页有 609 个元素，其中看板 476 个，实际挂载 5 张卡。桌面整页有 1,718 个元素，其中看板 1,463 个，实际挂载 36 张卡。重复打开时，手机的原生 `showModal()` 花费 29.8 ms，其中样式重算 22.5 ms、布局 1.9 ms。桌面分别为 16.3、11.2、0.6 ms。两个宽度在原生调用内均记录到三次样式重算、一次布局。原生调用返回到标题绘出之间，手机另有 23.2 ms 的样式与布局，桌面另有 9.1 ms。补采的热开轨迹中，click 到原生调用前没有同步 Layout。去除全局依赖 `dialog[open]` 的关系选择器后，原生阶段仍有三次样式重算。现场达到的页面元素数量远低于项目任务总数。现有追踪能区分原生调用和正文首帧的成本，尚不能把原生代价归因到某一个 CSS 规则。

## 局部改法筛选

下表为同组两个控制上下文，以及各变体的重复打开至标题和主要操作呈现的中位数，单位 ms。每个单元格只有两次热开，第一行的两个值分别来自组首与组末。第二组另启用了样式失效跟踪，追踪开销与主机调度都会影响结果。两组分别比较。

| 小样 | 390 | 1366 |
| --- | ---: | ---: |
| 第一组控制 | 233.5 / 228.1 | 89.5 / 78.3 |
| 原生自动聚焦明确指定关闭按钮 | 368.7 | 90.6 |
| 原生聚焦对话框后，以 `preventScroll` 聚焦关闭按钮 | 264.1 | 68.4 |
| 轨道加布局、样式与绘制 containment | 258.4 | 89.2 |
| 抽屉内部改 grid 并加布局 containment | 248.0 | 80.3 |
| 移除全局 `dialog[open]` 关系选择器的诊断 | 227.9 | 89.0 |
| 第二组控制 | 302.6 / 235.1 | 76.2 / 92.6 |
| 正文和讨论容器启用 `content-visibility: auto` | 309.1 | 89.5 |
| 将 30 个装饰轨道标记替换为 CSS 伪元素 | 343.5 | 90.2 |

每次仍经真实可信输入，检查详情标题和 URL 对应所点任务、主要操作、正文与讨论容器、唯一任务读取、关闭后的原卡焦点和命中位置。第二组实际减少了 30 个装饰元素，额外注入的样式元素使整页净减 29 个。各局部改法均未显示跨两宽的稳定收益，因此没有进入正式 ABBA，也没有合入改动。小样不用于判断真机性能、编辑行为组合、权限回归或 P95 是否达标。

## 本机复跑

原始证据为 `$L/detail-sol320-base-trace.{log,exit}` 和 `$L/detail-sol320-probe/`。后者保留独立测试、两组日志、退出状态和 `summary.tsv`。首次轨迹使用仓库中的 `board_perf.py trace`。两组筛选分别使用 `probe.py` 与 `invalidation.py`，通过同一隔离后端依次用新浏览器上下文跑不同变体。测试脚本只从现有 Web 依赖读取 Playwright，不需要安装。Rust 二进制 SHA-256 为 `1480bd37adc66f68d9e84e96f04132cec1d342b1423de98dedc9726076cfd648`，Web 构建清单 SHA-256 为 `bcb767560a5bc5e744c2e23e6c4d0dd7c8ada889965d66865fab95c408e8f8ac`。

从仓库根执行。下列日志和目录使用新的时间戳写入，单独记录每条运行的退出状态。

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
export PYTHONPATH="$PWD/tools/rewrite"
umask 077
D="$L/detail-sol320-probe"
B="$L/board/bundles/pw319keys"
R="$L/detail-dialog-review-$(date -u +%Y%m%dT%H%M%SZ)"

flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -B tools/rewrite/board_perf.py \
  trace "$R" "$B" --widths 390,1366 > "$R.trace.log" 2>&1
printf '%s\n' "$?" > "$R.trace.exit"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -B "$D/probe.py" \
  "$B" --rounds 3 base autofocus preventscroll track grid relational base > "$R.screen.log" 2>&1
printf '%s\n' "$?" > "$R.screen.exit"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -B "$D/invalidation.py" \
  "$B" --rounds 3 base islands rail base > "$R.invalidation.log" 2>&1
printf '%s\n' "$?" > "$R.invalidation.exit"
```
