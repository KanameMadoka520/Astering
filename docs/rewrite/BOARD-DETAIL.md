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
