# 星图仪、书库预览与授权检查

2026-12-28 在本机合成实验室验证。测试代码见 [compass-design.mjs](../../web/tests/compass-design.mjs)。每个套件使用新的临时数据库和文件目录，账号、标题、文章和团队都是合成样本。与实际产品共用书库查询、路由、权限检查、图册和阅读器。

## 构图取舍

在 1440 × 900 中文、390 × 844 中文触屏和 320 × 640 英文星夜主题上，用同一套 11 篇样本比较。文件路径相对 `/opt/astering/worklogs/a3`，截图在各变体的 `journey/chromium/`。

| 变体 | 观察和决定 |
| --- | --- |
| `atlas114` | 展开后保留整幅海报。第一个书库条目的顶边距窗口顶部依次为 980、1044、1058 CSS 像素，须滚动才能读到条目。两张手机海报的 SVG 在裁切区域内分别多占 67 和 54 像素。 |
| `atlas115` | 把海报收为书名栏，桌面右侧和手机下方使用同一份书库数据展示标题和正文摘录。白色轨道与白色球体在默认角度重合，标点不易区分。 |
| `atlas116` | 改成蓝色星球、黄铜底盘与五种轨道色。调整倾角和行星初始方位，避免合拢时互相遮挡。比较 `1440-initial.png` 和 `1440-selected.png`。 |
| `atlas117` 至 `atlas119` | 手机海报把说明和入口留在左侧，星球移至右侧。平面星图也能通过五个带编号的按钮切换筛选。用 320 像素宽、200% 根字号检出并修正编号换行和搜索框过窄。 |
| `atlas122` | 在宽屏加入相邻篇名。点选标题即可在同页更换摘录。窄屏保留上一篇、下一篇和阅读全文。 |

在 `atlas122/visual-chromium.log` 中，三种尺寸的 `preview` 值依次为 419、602、611 CSS 像素，表示展开后首篇预览标题所在位置。`entry` 表示下方完整书库的首项，依次为 796、885、939。最窄的 320 × 640 视口可直接看到标题，阅读摘录和翻篇需要向下滚动。

## 交互边界

- 每个星轨编号对应一种书库类型。半径、星点和齿数都是示意，匹配总数来自当前空间的查询结果。索引按钮支持左右箭头移焦，按回车选择。三维工具按钮聚焦时使用方向键旋转。
- [索引和预览](../../web/src/compass/LensIndex.svelte)直接显示本页摘要。预览序号是当前分页中的次序。切换星轨、搜索、列表和图册都保留原始查询约束。点“阅读全文”才进入阅读器并获取正文。预览中只渲染文本。
- [返回位置](../../web/src/compass/positions.ts)按当前会话、空间及包含筛选的完整书库地址匹配。通过预览进入正文时，额外记下条目 ID、三维目标姿态和平面选择。回到同一地址时取用一次。文章正文、标题、摘录和图像不写入位置记录。会话中止或授权失效时沿用原有清理机制。
- [三维模型](../../web/src/compass/orrery.ts)使用本地程序几何、实例化刻度、[绘制到 Canvas 的星球贴图](../../web/src/compass/skyChart.ts)。每次渲染用真实行星坐标投影编号和引线。球体背面的遮挡点、超出画布的点及窄屏改用索引选层。缩放、拖动、拆解和复位沿用工作台共用的帧调度、设备档位和可见性检测。
- [平面星图](../../web/src/compass/LensPlate.svelte)根据同一类型顺序绘制 SVG，用椭圆参数算出行星及引线端点。手动切换平面会释放三维资源。静态偏好、自动档的弱网信号和减少动态效果均可直接筛选。静态偏好生效时保留纯平面，其余情形可主动开启。

## 复核清单

| 套件 | 复核内容 |
| --- | --- |
| `visual` | 1440、390、320 三组海报、展开、选层及可用时的拆解。 |
| `actions` | 切换五类和全部、键盘、相邻篇名、翻页、正文、返回、搜索空结果、图册和列表。三维可用时另测编号引线、旋转后点击、缩放、反向拆解、复位与切回平面。 |
| `fallback` | 模拟 2G 档位、减少动态、静态偏好、禁止 WebGL、星图组件缺失、几何模块缺失。Chromium 还模拟上下文丢失和重建。前三项在手动开启前检查没有三维引擎和几何模块请求。 |
| `permissions` | 由空间管理员实际移除另一合成账号的团队成员资格。该账号点击星轨，服务器返回 403，页面隐藏空间名、写入按钮、仪器、列表和摘要。重新加入团队并重试，书库和写入入口恢复。这个测试从收到拒绝响应开始判断，未主张撤权通知会实时推送。 |
| `layouts` | 12 组视口，从 320 × 568 到 2560 × 1440，包含四种空间配色、100% 至 200% 根字号、强制颜色和长标题。检查可滚动容器及星图按钮尺寸、文字、数字框。 |
| `mobile` | 390 和 320 像素使用触摸操作，另在 1366 像素明确选择节能档。比较两次触摸前后的画布截图和绘制计数，分别复核首条星轨、第四条星轨和复位。 |
| `lifecycle` | 空闲停帧、隐藏、离视口、网络信号变化、平面及关闭。核对程序、缓冲、星球贴图和上下文释放。用键盘切换平面与三维并检查焦点。 |
| `stress` | 在 390 × 844 下切换 100 次星轨，展开和收起 100 次。分批记录回收后的 JS 堆、DOM、监听器、缓冲、程序、贴图和上下文。 |
| `video` | 1440 × 900 原始浏览器录屏，包含选层、拆解、放大、拖动、预览、阅读、返回、复位、切到平面选层、恢复三维和收起。 |
| `trace` | 本地 Chromium CPU 采样和请求时序。仅写入清理后的资源名、浏览器耗时及帧间隔，不保留会话、请求体或文章内容。 |

## 单帧高亮的回归检查

`atlas121` 的 WebKit 26.6 窄屏测试里，点选第一条星轨时已经多画一帧，但合成后的画面还停留在上次状态。第二次点选第四条才看到第一条高亮。比较同一目录下 `settled-390.png` 和 `second-390.png`。单靠 WebGL 调用计数无法检出这种滞后。

在同一构建的 WebKit 画布上单独更改上下文参数。保留节能几何并启用抗锯齿，或关闭抗锯齿且保留绘图缓冲，画面与摘录同步。换回标准几何且关闭两项，问题又出现。实验对照分别保留在 `atlas121/journey/webkit/paint-ecoAA-active-*.png`、`paint-ecoRetain-active-*.png` 和 `paint-standardNoAA-active-*.png`。

`atlas122` 在常规档和 12 万 CSS 像素以内的节能画布上请求抗锯齿，更大的节能画布开启 `preserveDrawingBuffer`。节能档仍保留较少顶点、较小星球贴图及最高 1 倍 DPR。原有帧调度器无需增加空闲帧。WebKit 的 `mobile` 复查对照同名截图，390 和 320 宽均从 26 次绘制增加到 27 次，正确显示第一条高亮。再点第四条时摘录和行星同步改变。

## 本轮样本与限制

本地输出根目录为 `/opt/astering/worklogs/a3/atlas122`。每次单项验证保留同名前缀的 `.log` 和 `.exit`。回看录屏时也核对了下列关键画面。

- `journey/chromium/compass.webm` 为 1440 × 900 原始录屏，长 22.84 秒。`clip-4.png` 为展开全景，`clip-11.png` 为旋转后的拆解视图，`clip-14.png` 为正文，`clip-17.png` 为回到同一条目和视角。
- `journey/chromium/timing.svg`、`timing.json` 和 `orrery.cpuprofile` 来自一次独立采样。星图仪交互标记约在 953 毫秒，星图组件请求在 1028 毫秒，几何模块及 Three.js 请求从 1121 毫秒开始。采样期间得到 247 个帧时间戳，有 17 个相邻间隔超过 33 毫秒，最长 550 毫秒出现在首次展开附近。该测试会主动收集帧时间戳，静止停帧由 `lifecycle` 单独核实。
- `stress-chromium.log` 和 `journey/chromium/stress.json` 记录 390 × 844 下的同页重复操作。耗时起点是点击事件，终点是画布出现就绪标记或预览与筛选、书库首项匹配。以下结果包含首次加载和后续缓存命中。指标无法量出物理屏幕完成显示的时刻。

| 操作 | 次数 | 中位数 | P95 | 最大值 |
| --- | ---: | ---: | ---: | ---: |
| 展开到画布就绪 | 100 | 141 ms | 210 ms | 411 ms |
| 选层到摘要更新 | 100 | 4 ms | 35 ms | 254 ms |

第 100 次收起后，创建和释放的上下文均为 100，星球贴图上传和释放均为 100，WebGL 缓冲和程序计数均归零。第 20 至 100 次抽样的 DOM 节点为 1849，JS 监听器为 111。强制回收后的 JS 堆从第 20 次的 8,682,436 字节升至第 100 次的 8,915,592 字节。这组有限样本不足以排除长期增长。

测试使用本机无头浏览器和软件渲染。网络档位通过浏览器设备信号模拟，组件故障通过阻止单项资源加载触发。没有实测物理移动设备、真实运营商链路、硬件显卡、屏幕阅读器或 24 小时连续会话。

## 独立临时库复验

在准备好本地合成实验室的工作树根目录执行。以下命令使用本轮的 Rust 档位，后续可换用新的实验档位和实验室目录。构建须用新的变体名。每个套件会把合成 `reference` 恢复到独立的 `rehearsal_…_b` 临时库，启动只监听回环地址的 Rust 进程，结束时撤销临时库及临时文件目录。Node 进程不继承数据库连接或登录环境变量。

```bash
set -eo pipefail
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate106
source "$L/pw-env"
cd web
name=atlasproof$(date -u +%Y%m%d%H%M%S)
test ! -e "$L/board/bundles/$name"
mkdir -p "$L/$name"
nice -n18 node_modules/.bin/vite build --outDir "$L/board/bundles/$name" --emptyOutDir > "$L/$name/build.log" 2>&1
compass_probe() {
  local engine=$1 suite=$2 code=0
  local output="$L/$name/$suite-$engine"
  ../tools/rewrite/lab run nice -n15 python3 -B - "$name" "$engine" "$suite" > "$output.log" 2>&1 <<'PY' || code=$?
import os
import subprocess
import sys
import tempfile
from pathlib import Path
sys.path.insert(0, '../tools/rewrite')
from restore import database, dump, restore, verify_lab
from preview import preview_root
from traffic_http import candidate
os.umask(0o077)
verify_lab()
name, engine, suite = sys.argv[1:]
assert engine in ('chromium', 'firefox', 'webkit')
web = preview_root(name)
lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
out = lab / name / 'journey' / engine
out.mkdir(parents=True, exist_ok=True)
assert out.resolve() == out
allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH",
           "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES",
           "GST_PLUGIN_PATH_1_0", "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH",
           "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
env = {k: os.environ[k] for k in allowed if k in os.environ}
if engine == "webkit" and (lab / "wk-browser").is_file():
    env["BROWSER_PATH"] = str(lab / "wk-browser")
with database('b') as db, tempfile.TemporaryDirectory() as work:
    root = Path(work)
    archive = root / "base"
    restore(db, archive, dump('reference', archive))
    archive.unlink()
    files = root / 'files'
    files.mkdir()
    with candidate(db, files, WEB_ROOT=str(web), SERVICE_ENABLEREGISTRATION='true') as origin:
        env.update(COMPASS_BUNDLE=name, ENGINE=engine, SUITE=suite, LAB_ORIGIN=origin, LAB_DATABASE=db, COMPASS_EVIDENCE=str(out),
                   GIO_USE_PROXY_RESOLVER='dummy', GSETTINGS_BACKEND='memory')
        code = subprocess.run(['node', 'tests/compass-design.mjs'], env=env, timeout=360).returncode
sys.exit(code)
PY
  printf '%s\n' "$code" > "$output.exit"
  tail -n 20 "$output.log"
  return "$code"
}
for engine in chromium firefox webkit; do
  compass_probe "$engine" visual
  compass_probe "$engine" actions
  compass_probe "$engine" fallback
done
for engine in chromium webkit; do
  compass_probe "$engine" mobile
done
for suite in permissions layouts lifecycle stress video trace; do
  compass_probe chromium "$suite"
done
```

要针对已有变体单独复查，可在相同环境和 `web` 目录下把 `name` 设成该变体名，执行 `compass_probe chromium actions`。重复使用同一变体会覆盖同名结果。

## 共用上下文复验

`orbit123` 将相同的 WebGL 上下文选项移到 [schedule.ts](../../web/src/terrain/schedule.ts)，附带[工作台同类复测](DASHBOARD-CHECKS.md#webkit-节能模式的首帧与静止画面)。同一变体的 `visual`、`actions` 在 Chromium、WebKit、Firefox 三引擎都退出 0。WebKit、Firefox 还通过了 `fallback`，Chromium 通过了 `lifecycle`。Firefox 在此机器使用平面仪。Chromium 与 WebKit 的 `mobile` 均在 390、320 宽触摸仿真与桌面节能档通过，手机选择后的重绘计数均只增加一次。临时库使用 gate106 合成数据。

TypeScript 6.0.3 对推断出的图形参数对象选中了宽泛的画布重载。明确声明返回浏览器标准的 `WebGLContextAttributes`，并检查复用时可能为空的上下文属性。没有断言、跳过类型检查或额外绘制。`orbit123/typecheck-dom.log` 为 0 个错误、0 个警告，`orbit123/test.log` 记录 105 个文件、1,166 项单元测试通过。

## 手机从星图仪读文章再回书库

`pw305f` 的阅读组件（两份源文件摘要与 `96bb981b3` 相同）在 390 和 320 的初次走查（`compass-touch-307a` 与 `307b`）里同屏有“返回”和“书库”。前者绕开原书库已记住的 URL，造成同一个箭头在不同位置有两种结果。合并为最上面带文字的“书库 / Library”。仅在已确认当前空间、条目可用且没有遮挡时使用对应账号和空间先前的书库地址。没有来路则按当前条目所属状态打开书库；加载、缺页与撤权仍有普通返回路径。

1. 运行 `ASTERING_TEST_PROFILE=opt297 tools/rewrite/lab run python3 -Bu tools/rewrite/compass_touch.py pw307star compass-touch-review390 --width 390`，换独立证据名复测 `--width 320`。启动前按上文载入私有路径和 Playwright，应用与 Chromium 仅通过隔离回环相连。
2. `compass-touch-307c`（390×844，19.80 秒）、`compass-touch-307d`（320×640，19.36 秒）的进程和内层 `checks.exit` 均为 0。两份 Vite manifest 的 SHA-256 均为 `40d1dec1c6e215ae337894b9e743196cd6136725eb2d088b8d1bbd59cee4ad7a`。操作阶段各有 11 个浏览器可信触摸起点、12 张截图，14 步拖动前后画布有变化。使用合成私有手册，点击行动纲领 → 拆解 → 转动 → 第二篇 → 阅读 → 书库，断言书库 URL 完全一致、仍是第二篇、拆解按钮仍按下。然后复位、换平面索引、选择记忆、重开三维。切换过程保留原 Document，无导航请求、业务写入或页面错误。录像是 Chromium 触屏模拟与软件 WebGL。字幕按截图和片长标注，不能作为帧耗时依据。
3. `opt304 + pw309touch` 的 `compass-flow-309b-*` 中，Chromium 阅读、阅读链接、历史撤权和书库恢复，WebKit 阅读重试，Firefox 阅读中撤权分别完成。WebKit 在另一个历史布局切换用例报告 ResizeObserver 循环，原 `history-navigation-webkit` 失败保留，独立修复和复跑，不计为本组通过。
