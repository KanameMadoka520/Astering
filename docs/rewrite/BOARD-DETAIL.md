# 一万卡看板的任务详情与返回

2026-12-27，ATLAS 合成项目，gate79 回环服务，Chromium 153.0.8010.12。网络、登录与权限规则沿用[看板已有实现](BOARD.md)。本次最大的可重复改善是手机端关闭详情。手机本机组和限速组的第二次关闭都快了约 20 毫秒。首次打开受样式计算、布局、网络和脚本执行共同影响，尚未稳定达到 100 毫秒的目标。

## 观察与取舍

[CPU 与手势脚本](../../web/tests/board-detail-cpu.mjs)使用 Chromium DevTools Protocol 和 Performance API。手机首屏挂载 6 张任务卡、整页 604 个元素，桌面挂载 37 张、整页 1,707 个元素。手机基线诊断中，首次调用原生 `showModal()` 花费 48.7 ms。首次打开期间累计布局时间 132.1 ms。首次关闭时 `UpdateLayoutTree` 事件累计处理 513 个元素，样式计算 32.1 ms。虚拟列表已经控制住卡片数量，原生模态切换仍会影响背景页面。

- 尝试合并等高线图层和站点标记。第一组手机首次完整内容从 601.4 增至 663.9 ms，桌面从 146.6 增至 175.2 ms。已撤回，记录为 `first.log`。
- 尝试在手机详情覆盖全屏时对背景布局使用 `content-visibility: hidden`。首次正文略快，再次关闭从 109.0 增至 119.3 ms。已撤回，记录为 `cover.log`。
- 保留[原生弹窗](../../web/src/board/Drawer.svelte)。在不超过 600 px 的屏幕上，让正文和操作栏直接以完整不透明度出现，仅对顶部装饰条使用原有入场动画。减少动态效果时不播放动画。第一组只改变动画位置，手机首次标题 239.2 → 218.3 ms，首次正文 643.8 → 589.5 ms，见 `stripe1.log`。
- [触控样式](../../web/src/board/board.css)仅在同一小屏范围和粗指针条件下适用。卡片标题和关闭按钮使用原生按钮的按下态配色，不再让关闭按钮在视图切换时继续变换。保留原生点击、滚动、双指缩放、键盘与焦点恢复。探索版为 `press`，最终版为 `exact`，选择器进一步限定为弹窗直接标题栏下的关闭按钮，排除任务关联、引用评论等内层操作。
- 单独的 CPU 诊断 `profilebase.log` 与 `profilepress.log` 里，手机首次关闭主线程 Paint 累计 28.3 → 12.9 ms，再次关闭 42.6 → 13.6 ms。每版各一次，首次打开的 Paint 耗时分别为 54.3、54.9 ms。按下反馈主要减少关闭成本。没有更改数据加载顺序、权限判断、重试逻辑、服务端或 Service Worker。

## 最终版交叉复测

取同一份冻结源码的两个生产构建。每个条件按最终版、基线、基线、最终版执行，均由 Service Worker 控制。每次独立进入执行两轮打开和关闭，各版本每格有两次观测。表中是基线与最终版的中位数，单位 ms，显示一位小数。样本量不足以估算 P95。没有将探索轮或启动追踪器的诊断轮混入下表。

| 指标 | 390 × 844 本机 | 390 × 844 弱网 | 1366 × 720 本机 |
| --- | ---: | ---: | ---: |
| 详情 GET 发起 | 163.8 → 162.1 | 157.3 → 149.3 | 51.1 → 40.6 |
| 首次标题绘制回执 | 214.6 → 214.1 | 211.6 → 203.2 | 104.1 → 84.2 |
| 首次标题与操作栏 | 236.4 → 236.7 | 215.8 → 230.6 | 83.2 → 63.2 |
| 首次正文与讨论区 | 590.0 → 576.4 | 603.0 → 631.5 | 171.1 → 148.8 |
| 首次关闭 | 128.9 → 98.3 | 113.5 → 114.6 | 37.8 → 44.9 |
| 再次打开正文与讨论区 | 137.7 → 137.0 | 158.3 → 150.8 | 50.3 → 49.3 |
| 再次关闭 | 100.8 → 80.0 | 97.3 → 77.7 | 47.5 → 35.1 |

手机两组首次关闭时布局次数都由 3 降到 1。本机样式计算次数中位数由 8 降至 5，限速组由 7.5 降至 5。桌面保持 3 次布局和 21 次样式计算。桌面首次关闭慢了 7.1 ms，弱网首次正文慢了 28.5 ms。首次标题绘制回执和标题操作栏使用不同测量口径，方向也有差异。数据不足以证明每项均无回退。

较早的 `press1.log` 中，手机后续关闭为 115.3 → 82.2 ms。扩大样本的 `local.log` 按基线、探索、探索、基线、探索、基线、基线、探索顺序测量，每版每种宽度各四次独立进入、各八次同页重开。手机后续关闭 103.3 → 81.8 ms，正文重开 140.8 → 144.8 ms，桌面首次关闭 37.2 → 49.0 ms。另一组 `slowed.log` 各两次独立进入，手机后续关闭 102.7 → 78.2 ms，桌面首次关闭 48.8 → 41.0 ms。保留全部方向不同的结果，桌面的样式条件未改变。最终本机、限速组分别见 `final.log`、`weak.log`。采集期间主机 CPU 等待压力 `some avg10` 分别为 2.44% 至 4.75%、4.08% 至 6.47%。

## 功能与视觉边界

- 320 × 640、390 × 844 和 1366 × 720 在进入看板和打开详情后的静态画面共六对 PNG，逐字节相同。320 宽使用减少动态效果，详情、正文和装饰条均无动画。390 宽仅装饰条有动画。1366 宽仍是原有侧栏动画。任务详情标题、关闭按钮、讨论区域的位置与尺寸保持一致。
- Chromium 模拟触屏按住 70 ms 时，浏览器尚未启用 `:active`。离线报告的黄色截图由 CDP 强制该伪类预览，展示视觉样式。没有把它当作真实按下到反馈的时延测量。截图首轮复用同一登录状态时，第二个浏览器上下文等卡片超时。改为每次单独登录后全部通过，分别见 `ui.log` 与 `ui2.log`。
- 复用[原有断网和授权场景](../../tools/rewrite/board/reopen.mjs)，在临时启动器里只将数据库名称校验限定到当轮临时克隆。Chromium、WebKit、Firefox 各通过三项。取消未结束的读取、断网再重试、同一卡片重开共 3 次详情 GET。模拟 403 后恢复授权并连续触发共 2 次。跨标签退出时取消 1 次。所有场景均无业务写入，取消后返回的标记正文未进入页面。403 为浏览器模拟，服务端真实权限矩阵另行验收。
- 前端类型检查为 0 错误、0 警告，99 个文件共 1,135 项单测通过。代码格式检查通过。生产清单静态入口和看板所需 JS 合计 gzip 188,993 → 188,981 B，仍为 9 个块，低于 250 KiB。另有大于 500 kB 的异步块提示。

## 计时边界

测试在隔离合成库中查验 ATLAS 的 10,000 个任务。页面读取 30 个栏目，每栏首批 25 项，继续使用虚拟列表。每次打开新浏览器上下文，使用当前合成账号的登录态，浏览器侧只允许同源读取和会话续期。卡片可见 360 毫秒后，用触屏或鼠标按第一张可操作卡片，再点弹窗关闭按钮。关闭后必须回到同一任务按钮，且按钮中心仍然可以命中。每个上下文只允许一次详情 GET，重开依赖当前会话的查询缓存。

- 手机为 Chromium 390 × 844、触控模拟、CPU 降速为原来的四分之一。桌面为 1366 × 720、鼠标、CPU 原速。弱网另用 CDP 设置 180 毫秒时延和上、下行各 768 kbit/s。
- 从可信的 `pointerup` 时间戳起算。`request` 取浏览器调用 fetch 的时刻，`wire` 与 `response` 取 Resource Timing 的 startTime 与 responseEnd。标题和按钮对应的 `frame` 要求路由和卡片内容都匹配，再等待动画帧后的计时器。`full` 另要求正文与讨论区的组件出现。两者表示浏览器的一次绘制机会，无法保证所有资源都已完成下载。`text` 使用 Chromium Element Timing，缺少绘制回执的样本不补零。
- CPU 诊断单独开启 DevTools 时间线和采样剖析器。只汇总触发本次 click 的渲染主线程事件。脚本可包含强制样式和布局，时间线各类时长有重叠。正式手势测量关闭这两种追踪，保留 Performance API 和浏览器计数器。每个手势结束后等待 240 毫秒接收迟到的绘制回执，再核对焦点与请求次数。浏览器指标增量包含这段时间发生的后台工作。
- 不保存原始追踪记录、网络内容、卡片文本、调用参数、地址、账户凭据或浏览器状态。未涉及实体手机、生产环境、长时间滚动或真实用户并发。

## 2026-12-29 首绘前的布局分解

在 gate245 从参考库克隆同一个 ATLAS，30 栏、10,000 张卡。对冻结构建 `sol-detail-open-a1` 开启 CDP 跟踪，分别在 390 × 844 的模拟触屏（四倍 CPU 降速）和 1366 × 720 的鼠标视口（CPU 原速）采一轮首次打开和同页再次打开，禁用 Service Worker。源映射移出静态目录。脚本将渲染主线程事件按指针释放、进入点击处理、调用原生模态、标题绘制回执、正文和讨论容器进入绘制帧分段。事件跨越分界时，按时间交集分配。下表来自 `sol-detail-baseline-trace1.log`，单位为毫秒。

| 阶段 | 390 首次／再次 | 1366 首次／再次 |
| --- | ---: | ---: |
| 原生 `showModal()` 调用 | 72.6／28.8 | 18.6／18.5 |
| 调用内样式重算 | 46.3／21.9 | 13.7／14.9 |
| 调用内布局 | 21.1／0.6 | 3.9／0.7 |
| 调用返回至标题绘制的布局 | 36.5／14.6 | 5.8／5.1 |
| 首次标题绘制至正文和讨论容器的布局 | 142.1 | 25.4 |

两种视口的原生焦点切换均触发样式重算。390 首次打开在标题绘制后还有较多布局工作，再次打开则有一部分关联、讨论和附件工作在标题绘制前执行。390 再次打开按最近应用调用者汇总的三个样本分别为 `Links.svelte` 28.9 ms、`Discussion.svelte` 13.7 ms、`Files.svelte` 8.7 ms。1366 再次打开的原生调用内，样式重算多于布局。采样开销和单次手势的波动均计在诊断里，诊断不进入手势分位统计。

### 分帧挂载详情

在同一源码快照 `d2eaa8485` 上，A 为 `sol-detail-open-a1`，B 为 `sol-detail-open-b2`。B 保持原生模态，在标题和主要操作获得一次绘制机会后挂载正文、关联、讨论和时间戳。详情滚动区按抽屉可用高度伸展。单键操作遇到尚未挂载的已加载控件时，立即挂载并继续此次操作。关闭后取消未执行的帧回调。

`sol-detail-flow2` 的双版均通过 390 触屏横滑、切栏、打开末栏任务和关闭回焦，并执行 1366 的切栏、开关和键盘回焦。两种宽度的详情与返回截图逐字节相同。390 首卡截图逐字节相同。1366 首卡仅顶栏坐标 (1189, 5) 至 (1199, 6) 内的 11 个像素不同。B 的 `sol-detail-key-flow2` 在两个视口人为停住延后帧，用可信键盘事件从关闭按钮触发 E 进入正文编辑。快速关闭回到原卡并保持任务请求数。`sol-detail-board-adjacent-2` 覆盖正文草稿、未确认保存、前后项及跨标签退出后的迟到回执。`sol-detail-scroll-2` 及同名 WebKit、Firefox 日志覆盖 1280 桌面长正文、长讨论、短任务及 375 触屏阅读，均退出 0。B 的生产构建与 Svelte 检查退出 0，Svelte 为零错误零警告。

`sol-detail-bench2-{local,slow}` 使用 Chromium 153.0.8010.12，禁用 Service Worker，按 A→B→B→A 各运行两轮。各版各档有 24 次开关和两次重载后的首次打开。390 保持四倍 CPU 降速，弱网为延迟参数 180 ms、上下行各 768 kbit/s。回环和弱网的 CPU 等待压力 `some avg10` 分别为 1.32%–3.60% 与 2.24%–3.37%。以下时间从可信指针释放起算，单位为毫秒。每个 P95 是 24 次排序的第 23 项。标题使用实际绘制回执，其余里程碑取容器和操作进入绘制帧，讨论和附件内容可继续读取。

| 操作，中位／P95 | 390 回环 A→B | 390 弱网 A→B | 1366 回环 A→B |
| --- | ---: | ---: | ---: |
| 标题绘制 | 179.0／224.7 → 140.0／235.5 | 180.1／250.6 → 146.8／238.4 | 77.3／107.9 → 72.6／85.8 |
| 标题与主要操作 | 178.3／230.0 → 197.1／298.9 | 178.3／248.0 → 203.1／263.0 | 57.9／94.8 → 53.9／67.4 |
| 正文和讨论容器 | 178.4／499.2 → 214.1／697.0 | 178.3／1058.2 → 216.0／1038.6 | 57.9／154.0 → 85.3／160.4 |
| 关闭并复原看板 | 115.1／134.9 → 109.5／147.4 | 117.2／150.1 → 113.3／137.7 | 52.3／68.2 → 53.6／67.9 |

独立诊断 `sol-detail-bench2-trace` 的两次热开中，390 从开始原生调用到标题绘制的样式与布局耗时之和为 41.0／57.6 → 42.9／35.8 ms，1366 为 32.9／19.3 → 20.5／22.0 ms。两种视口首次打开的原生调用耗时变化有快有慢。考虑 390 的主要操作及三个条件的正文和讨论容器到达时间，保留现有挂载方式。

追加候选 `sol-detail-open-b3` 在第一个动画帧回调里调度零延时任务，替代等待第二个动画帧。其余差异与上一候选相同。`sol-detail-bench3-local` 用同一基线交错运行，每版每宽度各 20 次开关。P95 是排序的第 19 项。`sol-detail-bench3-slow` 以 390 宽进行筛选，每版各 16 次开关，P95 取最大值。回环和弱网的 CPU 等待压力 `some avg10` 分别为 2.73%–4.37% 与 2.62%–3.44%。

| 操作，中位／P95 | 390 回环 A→B3 | 390 弱网 A→B3 | 1366 回环 A→B3 |
| --- | ---: | ---: | ---: |
| 标题绘制 | 211.4／278.9 → 144.1／241.3 | 190.3／253.5 → 161.1／261.5 | 82.0／111.9 → 74.9／112.5 |
| 标题与主要操作 | 211.4／295.9 → 218.5／332.1 | 188.6／247.4 → 218.9／327.6 | 65.5／89.7 → 64.5／90.8 |
| 正文和讨论容器 | 211.4／610.0 → 220.1／726.5 | 233.9／1052.8 → 277.4／1132.6 | 65.5／195.2 → 75.6／181.7 |
| 关闭并复原看板 | 119.4／162.6 → 123.8／146.5 | 120.0／168.1 → 123.8／178.3 | 54.0／61.6 → 54.5／69.8 |

单帧方案在 390 的回环和弱网都拉长了正文与讨论容器的等待，继续保留基线。390 模拟触屏的标题与主要操作 P95 仍超过 150 ms。真机和生产网络计时待验证。

按[看板交错复跑方式](BOARD.md#重跑方式)用 gate245 重跑 `board_perf.py measure`，候选路径位于 `$L/board/bundles/`。两帧组用 `--passes 12 --stations 4 --round-trip`。单帧组回环用 `--passes 10 --stations 4 --round-trip`，弱网用 `--passes 8 --stations 0`。回环额外指定 `--widths 390,1366 --reenter`，弱网指定 `--widths 390 --slow`。使用 `trace` 单独采集两宽度主线程阶段，源映射组按 [BOARD](BOARD.md#2026-12-29-窄屏延后绘制远处栏对照) 的 `BOARD_CPU_MAPS` 方式运行。

## 复验与证据

本轮本机记录位于 `$L/board/detail.m3LddxRd/`。离线版 `Board-detail-CPU.html` 含中英文、原始数值、选择器收窄前后的各组测量和最终静态图，SHA-256 为 `2f79a7fa3522eadd8d59ed9495d7670f1177a2d8efff05d07f170cb56f4fe2a0`。320、390、1366 宽下共验证 72 种报告组合，图片均成功解码，无外部请求和文档宽度溢出。两个生产清单的 SHA-256 如下。

| 构建 | 清单 |
| --- | --- |
| 基线 `base` | `25e660e520d319e8e5a93050ab93267e53ce7305be824cbf9bb4d430d24ac843` |
| 最终 `exact` | `6130970eff1c6807227459408829c845a1b9416bf64c901b52e07616793fcc81` |

准备好[隔离实验环境](IDENTITY.md#本机复跑)、gate79 程序、Playwright 依赖和两个已冻结的前端生产构建。使用 `pnpm exec vite build --sourcemap hidden --outDir "$D/base"` 和对应的 `"$D/exact"` 分别构建。两版应只相差 `web/src/board/Drawer.svelte` 与 `web/src/board/board.css` 的上述改动。下列命令从仓库根执行。用新的 `D` 目录保存构建和输出，勿覆盖旧证据。

```bash
export ASTERING_TEST_PROFILE=gate79
export D="$ASTERING_LAB_DIR/board/your-new-directory"
export BUILDS=exact,base,base,exact ROUNDS=2 WIDTHS=390,1366 TRACE=0 SLOW=0 WORKER=1
# 弱网使用 WIDTHS=390 SLOW=1。另采 CPU 轨迹时使用 TRACE=1 和单个构建名。
PYTHONPATH=tools/rewrite flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu - <<'PY'
import os,json,tempfile,subprocess,re
from contextlib import ExitStack
from pathlib import Path
from restore import verify_lab,ROOT,database,restore,dump,new,psql,out as sql
verify_lab()
os.umask(0o077)
out=Path(os.environ['D'])
builds=os.environ['BUILDS'].split(',')
with tempfile.TemporaryDirectory() as work, database("a") as db:
    root=Path(work)
    files=root/'files'
    files.mkdir()
    d=root/'dump'
    restore(db,d,dump('reference',d))
    assert int(sql(*psql,db,"-c","select count(*) from tasks t join projects p on p.id=t.project_id where p.identifier='ATLAS'"))==10000
    with ExitStack() as stack:
        urls={}
        for name in set(builds):
            assert re.fullmatch('[a-z0-9]+',name)
            urls[name]=stack.enter_context(new(db,files,web_root=out/name)).removesuffix('/api')
        args=dict(builds=builds,urls=urls,password=os.environ['LAB_LOGIN'],
                  trace=bool(int(os.environ.get('TRACE','0'))),slow=bool(int(os.environ.get('SLOW','0'))),
                  worker=bool(int(os.environ.get('WORKER','1'))),rounds=int(os.environ.get('ROUNDS','2')),
                  widths=[int(w) for w in os.environ.get('WIDTHS','390,1366').split(',')])
        env={k:v for k,v in os.environ.items() if not k.startswith(('LAB_','ASTERING_', 'DATABASE_'))}
        subprocess.run(['node','tests/board-detail-cpu.mjs'],cwd=ROOT/'web',env=env,
                       input=json.dumps(args),text=True,check=True,timeout=750)
PY
```

## English summary

The synthetic project contains 10,000 tasks across 30 lanes. The first mobile screen rendered six cards. Chromium still processed 513 elements for style updates during the first close. Phones now animate the drawer’s top stripe and show the content at full opacity. Touch controls use the existing accent color for the active state. Desktop animations, native modal behavior, keyboard focus, authorization and request handling remain unchanged.

On the throttled mobile CPU, closing triggered one layout pass versus three. A repeated close took 80.0 ms on loopback and 77.7 ms on the limited network, down from 100.8 and 97.3 ms. First-open results varied. On the limited network, the first title appeared 8.4 ms sooner while the body and discussion took 28.5 ms longer. The first desktop close was 7.1 ms slower and the second 12.4 ms faster. Each final comparison had two independent contexts per build. These samples cannot establish a universal speedup or rule out regressions.

All six pairs of settled screenshots were byte-identical across 320, 390 and 1366 pixels. Press-state previews used a forced CSS pseudo-class. Three browser engines passed network interruption, simulated access revocation and session cancellation checks. No physical phone or production data was involved.

## 2026-12-29　再次打开手机详情

`c2d035cc6` 同源对照，`pw330z` 为原版，`pw330e` 仅叠加 Detail、ShortcutMenu、Drawer 三处改动。仅当描述模块与快捷键已加载、宽度不超过 600 px、无定位片段且无已编辑草稿时，先呈现任务标题和主要操作。首帧之后在空闲时挂载描述与讨论，使用 48 ms 的调度超时，缺少空闲回调时使用下一帧。这是调度条件，实际绘制可能更晚。快捷键要用到尚未挂载的正文时立即同步挂载。关闭、编辑及有草稿的入口仍使用原保护。

`detail-330e-local` 在 `opt324` 的参考库副本上用 10,000 张卡、30 栏、Chromium 390 × 844、4 倍 CPU 降速、禁用 Worker 做 A→B→B→A。每次 18 次打开。表格为剔除每个新上下文首次打开后各 34 个样本，中位 / P95 毫秒。弱网为独立的 `detail-329f-net`（每版 22 个重复打开样本，早期同策略构建，768 kbit/s、延迟参数 180 ms）。标题用浏览器 Element Timing，主要操作和正文由 DOM 内容与下一帧核对。

| 重复打开 | 本机对照 | 本机改版 | 弱网对照 | 弱网改版 |
|---|---:|---:|---:|---:|
| 标题 | 184.0 / 248.5 | 135.8 / 203.4 | 191.4 / 235.0 | 140.7 / 185.8 |
| 主要操作 | 186.6 / 249.3 | 133.1 / 198.1 | 188.2 / 231.4 | 139.5 / 186.3 |
| 描述和讨论容器 | 200.4 / 276.2 | 222.9 / 387.0 | 203.7 / 476.5 | 247.9 / 421.2 |

取舍是主要操作更早，完整正文中位稍慢，回环尾部也有回退。未达到 150 ms 的 P95 目标。两次首次打开包含代码加载，原版标题 280.1、251.9 ms，改版 240.8、334.9 ms，不推断首次提速。全 36 次回环标题 186.3 / 251.9 → 137.2 / 240.8 ms，正文 202.8 / 669.0 → 225.3 / 657.6 ms。未采用只等两次动画帧的 `detail-331g-local`，其主要操作中位从空闲调度的 139.2 增至 215.4 ms。

`detail-330e-keys`、`detail-331a-keys-webkit`、`detail-331a-keys-firefox` 均退出 0。三引擎各验 320、390、600、1366 px。阻塞动画帧，按真实 E 键立即唤起描述编辑，关闭回原卡片，无延后写入。复跑时在隔离环境设置 `BOARD_SHORTCUT_ENGINE=chromium|webkit|firefox` 并运行 `tools/rewrite/lab run python3 -Bu tools/rewrite/board_perf.py shortcuts "$EVIDENCE" "$WEB"`，每次用全新的证据目录。桌面始终完整挂载。

## 2026 年 12 月 29 日 · 缩小开关任务时的更新范围

打开抽屉只会改地址中的任务编号。此前每次切换都会生成新的整页路由对象，带动目录查找、数十个页面分支、直达任务查询配置及项目视图提示更新。按名称、项目和视图生成独立的派生值，把任务编号单独交给抽屉和直达任务页。仍保留完整 URL、刷新及退回行为。原生焦点、权限重读、任务请求和正文挂载的时机没有放宽。

使用 opt324，同一隔离参考库 10,000 张卡、30 栏、390 × 844、4 倍 CPU 降速，Chromium 153，禁用 Service Worker。A 为 pw339d，B 为 pw339j。使用相同物理触屏模拟，逐次校验目标、操作、任务读取数、关闭和焦点。标题为 Element Timing 绘制时间，其余为控件出现并通过绘制帧检查的时间。单位毫秒，重复打开中位 / P95。

| 条件和采样顺序 | 标题 A → B | 主要操作 A → B | 正文与讨论容器 A → B |
|---|---|---|---|
| 本机 ABBA，各 20 次 | 126.6 / 157.1 → 110.9 / 123.4 | 124.8 / 158.3 → 110.0 / 120.2 | 217.4 / 276.2 → 194.3 / 243.3 |
| 768 kbit/s、延迟参数 180 ms，BAAB，各 24 次 | 136.0 / 160.8 → 111.8 / 139.4 | 133.0 / 159.5 → 107.5 / 140.6 | 220.6 / 415.3 → 200.9 / 366.9 |

保留 `detail-339j-local`、`detail-339jr-net` 与构建摘要。两组均排除每个新上下文首次打开，各条件每版两次。B 首次标题在本机为 244.5 和 251.4，限速为 190.5 和 236.4，均高于 150。上述结果不能外推到全部页面、真机或首次加载。另有 `detail-339x-local` 尝试在原生对话框打开前挂载操作，重复标题中位从 126.4 增至 160.9，未采用。

## c9d337c58 封包的同期对照

本机 `detail-342qa-local` 以 pw339d → 归档网页 → 归档网页 → pw339d 顺序测量。弱网 `detail-342qa-net` 顺序相反，使用打包时从同一次构建取出的网页。726 个文件（含包外测试清单）在解包后逐一对齐。服务程序都使用 opt324。其余条件与上表一致，包括真实触屏模拟、1 万张卡、30 栏、390 × 844、四倍 CPU 降速、无 Service Worker。两项测量均独占浏览器的两个负载锁。每版排除两次首次打开。表中为 P50 / P95 毫秒，按最近秩计算。

| 条件和重复次数 | 标题，优化前 → 342 归档 | 主要操作，优化前 → 342 归档 | 正文与讨论容器，优化前 → 342 归档 |
|---|---|---|---|
| 本机，各 20 次 | 122.7 / 173.5 → 113.2 / 144.0 | 120.0 / 175.2 → 109.8 / 156.9 | 214.7 / 332.0 → 206.7 / 318.2 |
| 768 kbit/s、延迟参数 180 ms，各 24 次 | 134.6 / 170.8 → 116.0 / 157.1 | 132.0 / 172.1 → 113.0 / 156.8 | 224.4 / 400.2 → 215.1 / 377.3 |

342 归档首次标题在本机为 247.9 与 211.2，弱网为 206.1 与 245.8。同期实测的三个 P95 均改善，只有本机重复打开的标题在 150 毫秒以内。上表的 123.4 和 139.4 是先前试验版的结果。首次冷开、弱网和完整正文的耗时仍应分别跟踪。

## 2026 年 12 月 30 日 · 正文和图片从看板进入详情

详情正在确认访问权限时，读者可以选中已显示的文字。服务器确认同一任务时沿用原来的文字和图片，只按当前权限更新勾选控件。正文变化、替换图片或切换账户后不得沿用旧挂载。图片元数据比较仅涉及正文实际引用的文件，避免上传无关附件打断阅读。每个阅读器至多保留一份准备结果，不跨页面缓存解码图片。重新打开任务时重新验证访问权限。

在隔离万卡项目中用 Chromium 153、390 × 844、4 倍 CPU 降速和本机网络。先用旧版、候选、候选、旧版的顺序，再以最终合并清单解析的候选、旧版、旧版、候选的顺序分别测量。每轮使用同一份合成数据库的全新副本，重新启动服务。每次对照包含 96 个样本。各场景每版 4 个原始样本，只报告中位数。

| 正文显示耗时（毫秒） | 旧页面 pw350c | 合并解析 pw350i |
| --- | ---: | ---: |
| 16 KiB 图片，切到相邻任务 | 375.8 | 346.0 |
| 64 KiB 图片，切到相邻任务 | 456.3 | 354.6 |
| 16 KiB 清单，切到相邻任务 | 334.1 | 259.1 |
| 64 KiB 清单，切到相邻任务 | 427.3 | 338.8 |
| 16 KiB 图片，原页重开 | 244.4 | 264.9 |
| 64 KiB 图片，原页重开 | 290.6 | 305.0 |
| 16 KiB 清单，原页重开 | 266.4 | 219.8 |
| 64 KiB 清单，原页重开 | 293.5 | 313.4 |

首次比较保留在 `measure.BXBd4b`，候选为 pw350h。反向实验 `compare.br_i0bpx` 中各打开 48 次，正文准备 113 → 48 次，模板解析 137 → 48 次，详情请求各 32 次。24 次图片打开共 25 → 24 次预览。相邻切换更快，部分首次打开和同页重开仍会更慢。允许保留读取失败后重新验证的成本，计时不外推至真机或公网。

`task_preview_handoff.py` 支持 `--check-unrelated` 和 `--check-preview-recovery` 两个独立场景。pw351b 搭配 gate350h 的 Chromium、Firefox、WebKit 各两组通过，证据为 `handoff-351c` 与 `handoff-351d`。延迟详情响应后原图节点和浏览器选区不变。追加文本附件保持原图，移除附件或撤回项目读取权限后释放 Blob。旧 pw350i 的首张预览偶遇 503 后停在占位文字，pw351b 只自动补发一次并解码原节点，403、404 各保持一次请求。长时间要求退避的 503、限速响应、已离开的页面不会立即补发。

## 万卡触屏正文的复测口径

在已初始化且只含合成数据的隔离 lab 执行。提供冻结的 `ASTERING_TEST_PROFILE`、`ASTERING_LAB_DIR` 与已通过构建的 `BUNDLE`，下列目录名不可重复。命令使用本机 Chromium 与相同的预览依赖。`--smoke` 仅检查录制过程，不用于评估分位数。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/board_reading.py "$BUNDLE" board-reading-local
tools/rewrite/lab run python3 -Bu tools/rewrite/board_reading.py "$BUNDLE" board-reading-weak --weak
```

两种模式都从只读的 reference 导出副本，重新建三个数据库，每库启动独立服务，在 10,000 张卡、30 栏的 ATLAS 首栏预置 16、64 KiB 的图片正文与打勾清单。每轮新建 8 个触屏浏览器上下文。每类操作各有 24 个样本，按手指离开屏幕计时，分别测首次点卡片、前后切换相邻卡片、关闭后重开。主操作区和正文连同讨论区各在 DOM 就绪后的帧回调取样，标题由浏览器 Element Timing 单独记录。图片滚动到可见区后等待有效像素，单独记录等待时间，不把它当正文就绪。长任务按与操作时间窗口相交计数。弱网模式在浏览器专用的网络空间限速，双向分别共用每秒 96,000 字节，增加单向 90 毫秒延迟。两种模式均为 390 × 844、4 倍 CPU 降速，关闭 Service Worker，限制网络到测试端口。测试结束后回收副本。

## 2026 年 12 月 30 日　打包网页的 144 次触屏操作

`board-reading-355weak` 和 `board-reading-355localb` 使用同一份 `fbfa0d57b233` 运行包。两个脚本及应用、前端清单的摘要保存在各自的 `build.json`。每个条件 24 个浏览器上下文，每行 24 次操作，12 次为图片正文，12 次为清单。字号和屏幕模拟按上一节。表中时间单位为毫秒，P95 取升序第 23 个样本。下列计时从触摸松开开始，正文就绪包括讨论区。图片滚动到可见区域后另查有效像素。

| 条件与动作 | 主操作区中位数 | 主操作区 P95 | 正文中位数 | 正文 P95 | 详情请求 | 图片请求 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 本机首次 | 297.5 | 423.4 | 973.65 | 1350.4 | 24 | 12 |
| 本机相邻 | 226.5 | 281.3 | 376.8 | 430.8 | 24 | 12 |
| 本机重开 | 160.25 | 195.2 | 322.45 | 383.6 | 0 | 12 |
| 弱网首次 | 260.95 | 333.4 | 1621.7 | 1826.2 | 24 | 12 |
| 弱网相邻 | 215.05 | 314.3 | 579.5 | 706.0 | 24 | 12 |
| 弱网重开 | 127.25 | 162.3 | 285.0 | 332.7 | 0 | 12 |

从进入看板到首张目标卡就位，本机中位数 2255.5 毫秒，P95 为 2684 毫秒。模拟弱网中位数 6290 毫秒，P95 为 6604 毫秒。每次重开都复用已加载的详情。48 次重开中有 24 次带图片，图片请求按每次一份另计。两次测量时同机有其他隔离验收，短操作上本机有时更慢，不能据此推断弱网提高了性能。首次打开和相邻切换仍会遇到长任务。

在自用包的 `board-reading-144.csv` 中可按 `slow`、`phase`、`shape`、`kib` 区分每次打开。最初本机进程在取得测量锁前退出，空日志 `board-reading-355local` 不纳入统计。两次完整运行分别核对三次克隆、72 行及清理结果。
