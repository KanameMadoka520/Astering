# 工作台布局、任务和地形复验

2026-12-28 在 Linux 隔离实验室验证。工作树基点在最终取样时为 `242d5ba22`，包含尚未提交的工作台改动和并行开发中的其他页面。前端为 Vite 8.4.6 优化构建，后端使用本地 Rust 档位 `gate106`。以下路径相对 `/opt/astering/worklogs/a3`。没有使用线上账户、线上数据或参考网站截图作为工作台素材。

## 构图取舍

- `dash107/journey/chromium/base-1440-initial.png` 和 `base-320-initial.png` 保留改动前的 Svelte 首页。首次进入时，地图自动启动三维，未选站时首页左侧缺少首项。任务仅展示八项，堆积的过期任务可能挡住今天的安排。
- `dash108/journey/chromium/{1440-home,390-home,320-home}.png` 是第一轮。用真实日期、首项和黄底项目入口组成左栏，右侧放白模航线。窄屏让出横向空间给任务，地图下移。检查发现默认项目和首项可能归属不同，手机地图还重复显示截断的项目名。
- `dash113/journey/chromium/{1440-home,390-home,320-home}.png` 是选定构图。首项若在三站内，默认高亮该站。首项来自其他项目时，在任务下面单列来源。黄底入口带定位符、站号和项目名，宽屏附「打开项目」。站点仍按收藏优先、同组最近更新取三个，避免把任务顺序伪装成项目热度。手机只显示站号和引线，完整名称可在列表读取。`320-list.png` 显示三个站点与全部项目入口，`320-readonly.png` 覆盖跨年和地图外的长标题。
- 保留原有地图设置、服务器指标、指南和项目索引。初轮构图的快速添加成功后打开任务详情。现在在工作台显示新增回执，并可用「显示全部」查看不在当前筛选内的新增任务。日期和分组使用账户时区，兼容旧 `workspaceTaskView`，后续只按账户保存视图偏好。标签链接默认进入全部待办。工作台保存筛选只作用于未指定项目和标签的全部视图。地图收起后不启动地形。

## 交互和异常

[工作台](../../web/src/workspace/Dashboard.svelte) 通过[查询及日期模块](../../web/src/workspace/dashboard.ts) 使用生成 SDK。每页八项，按截止日期升序和任务 ID 降序排列。今天和逾期是独立的自然日查询。翻页临时保留同范围的上一页，切换标签、时间范围或项目时不沿用旧数。无权访问时不显示此前的任务和数量，并清除其他工作台缓存页。定位信息只保留在当前会话的内存中，浏览器历史状态只写随机标记。

[专用浏览器脚本](../../web/tests/dashboard-design.mjs) 使用合成账户、三个收藏项目和十二项任务。包含一项昨天到期、三项今天到期、跨年与未定日期、长中英文和不同优先级。浏览器时区为上海，测试账户使用 GMT。浮层、项目、用户和任务均为合成数据，截图与视频遮去实际负载数值。浏览器禁用 Service Worker，测试不代表 PWA 离线安装。

| 检查 | 结果与证据 |
| --- | --- |
| 视口和语言 | `dash113/visual-{chromium,webkit,firefox}.log`。宽度 320、360、390、430、768、844 横屏、1024、1280、1366、1440、1920、2560。含英文星辰、浅色、深色、字体 125%、150%、200% 与 Chromium 强制颜色。受测容器无横向溢出，地图按钮矩形不相交。字体尺寸模拟不等同于设备浏览器整体缩放。 |
| 三维 | Chromium 153.0.8010.12 和 WebKit 26.6 在 1440、390、320 均从静态切至实时画布。Firefox 155.0 在本环境未取得 WebGL，保留静态和列表。对应 `journey/引擎名/*-live.png` 或 `*-fallback.png`。 |
| 任务和返回 | `dash113/actions2-chromium.log`、`actions4-webkit.log`、`actions2-firefox.log`。方向键、选站、切换日期、翻页、项目与任务直达、浏览器后退恢复焦点与滚动、完成及新增的接口回读、标签和保存筛选。 |
| 空态、只读与撤权 | `dash113/roles2-chromium.log`。独立账户分享只读项目，验证无完成按钮。移除共享成员后分别检查整页重载和未刷新页面中重新选站，两者均不再显示旧标题、任务和数量。 |
| 失败恢复 | `dash113/failure2-chromium.log`。拦截三维模块并取消，迟到资源不创建上下文。模拟拒绝 WebGL 后可重试。2G、节省流量、图片失败保留 SVG 选站。自动模式尊重减少动态，明确选择自动或精细时重载进入实时。断网和未确认的写入不重发，503 翻页保留上一页，403 清空。重试恢复焦点，切换日期取消在途翻页，无效链接不发宽泛任务查询。 |

早期 `dash109/failure-chromium.log` 暴露重试后焦点丢失。替换被移除按钮的焦点处理后，`dash110/failure2-chromium.log` 通过。早期测试还修订了选项值、编辑成功后的路由预期、已取消请求的拦截器和过宽的测试定位。WebKit 快速新增后立即硬导航的异常单独保留在 `dash113/actions3-webkit.log`。其错误来自旧任务详情页的评论和反应请求。常规浏览器后退通过。额外的 `unload` 用例保留原始强制跳转与零页面异常断言，不能把后退通过当作硬导航问题已经解决。

## 取样与限制

`dash113/build.log` 优化构建通过，保留 Three.js 单块压缩前超过 500 kB 的构建提示。另一个页面的预览函数签名变更曾导致整站类型错误，修复后 `dash113/typecheck-final.log` 为 0 错误、0 警告。`test.log` 的 `pnpm test --maxWorkers=1` 通过 100 个文件、1,144 项测试。`format.log` 记录四个代码文件的 Prettier 检查。首轮和复验日志分别保留。

对比 `dash107/baseline2-chromium.log` 与 `dash113/profile-chromium.log`。均为本机回环服务、同样的合成工作台，每个冷测新开浏览器上下文，热测在同页刷新。首项时间从导航开始到真实首项插入后的一次帧回调与定时器。地图时间同样测静态图载入或实时画布出现。两个状态的含义不同。弱网由 Chromium CDP 对单页模拟上下行 768 kbit/s、延迟 180 ms、CPU 降速 4 倍，仍报告 4G 以覆盖预览图加载。单位为毫秒。每格只有一轮冷、热样本，同机其他实验未暂停，工作树也有并行修改。

| 场景 | 改前首项 冷 / 热 | 新版首项 冷 / 热 | 改前三维 冷 / 热 | 新版静态 冷 / 热 |
| --- | --- | --- | --- | --- |
| 1440 × 900 | 583 / 348 | 763 / 267 | 1074 / 637 | 763 / 206 |
| 390 × 844 | 512 / 207 | 697 / 205 | 827 / 386 | 709 / 170 |
| 390 × 844 限流 | 3984 / 1637 | 4242 / 1622 | 7041 / 1591 | 5303 / 1404 |

新版冷测首项均晚于对照，热测波动也较大。`dash112/profile-chromium.log` 的限流热测首项为 2647 ms。图形减载不能据此推导任务首屏普遍加速。首屏窗口取首项和地图都可见后再等 600 ms。Resource Timing 的 `encodedBodySize` 实测如下，单位为字节，脚本响应为 gzip。

| 宽度 | 改前 JS | 新版 JS | 新版 CSS | 字体 | 新版图片合计 | 其中地形预览 | 开启三维后追加脚本 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1440 | 293865 | 161459 | 14324 | 80524 | 128354 | 105896 | 141473 |
| 390 | 294115 | 161453 | 14318 | 80524 | 59440 | 36982 | 141458 |

- 首屏一项列表请求。新版默认无地形引擎、Three.js、地图 Worker 或 WebGL2 上下文。展开后追加脚本取引擎、Three.js 与地形 Worker 之和。
- `interaction-chromium.log` 在 1440 × 900 测六次预热和一百次实际筛选点击。监听点击到首项 ID、数量、选中态与可见位置均匹配，再等两个刷新帧。热切换 P50 为 24 ms，P95 为 30 ms，最大 41 ms。首两次预热 160、115 ms。该口径近似可见时间，不能测物理屏幕出光。
- `stress-chromium.log` 在 390 × 844 预热五轮，测一百轮静态切至三维再关闭。Playwright 调用点击至画布可见 P50 为 197 ms，P95 为 263 ms。每次关闭后 GL 缓冲区与程序差值为零，四个检查点均为 1949 个节点、99 个监听器。收起 5.5 秒并强制回收后，Worker 为零，唯一上下文已丢失，阴影弱引用不可达。JS 堆从 6814000 增至 7743080 字节，需更长观测。未测物理显存、驱动释放、RSS 或 24 小时混合负载。
- `journey/chromium/dashboard.webm` 为 1440 × 900、14.8 秒的操作录屏。包含选站、三维、俯视、归位、静态、进入看板、返回、任务详情与返回。另一次开启分析器的采样输出 `timing.svg`、`timing.json` 和可在浏览器开发工具打开的 `terrain.cpuprofile`。178 个帧时间点中相邻间隔超过 33 ms 共 10 次，最大 250 ms。软件渲染下未达到稳定 60 Hz。
- 测试未使用实体 Android WebView、硬件 GPU 或真实读屏器，未做旧 Vue 页面同口径性能回放。上述测量属于独立组件验收，不能外推到其他页面或整站。

## 预览图来源和复现

[地图组件](../../web/src/terrain/Terrain.svelte) 首次按需模式使用本地预览，状态标成「静态」，点击 3D 后才加载引擎。2G、节省流量及预览图失败使用站点的 SVG。已选自动、精细、标准、节能或静态的用户沿用明确选择。按需模式只记住模式，本次手动展开不改变以后默认。显式选静态时不出现三维入口。

[预览图目录](../../web/src/workspace/relief) 的六张 WebP 来自本项目 [engine.ts](../../web/src/terrain/engine.ts) 与 [geometry.ts](../../web/src/terrain/geometry.ts)，微缩建筑使用 [YHMX 的 MIT 代码与署名](TERRAIN.md)，更多来源见 [ARTWORK.md](ARTWORK.md)。每个场景导出 1152 × 864 和 576 × 432 两版。下方 `plates` 在独立空白页加载对应生产构建的引擎，固定 DPR 1、精细几何、无激活站点、不俯视，读取首帧透明画布，合成对应纸色并按质量 0.7 编码。脚本同时记录正交投影的三组归一化坐标用于放置站点。2026-12-28 的六张底图与当日仓库存档逐字节相同，哈希如下。浏览器、驱动或编码器改变时须复核投影与画面。

| 文件 | SHA-256 |
| --- | --- |
| coast-1152.webp | `89af94b1a848fb1ef2206cca795f3527e5e9ae070ba1d34d4c4b73d765ea5227` |
| coast-576.webp | `aa3c66e9761045a25d8af6d4d2dfb39803976e6e5fea0a7ee8aa84e8ba62f181` |
| red-1152.webp | `f21a3ce5f57230919ad9dbc0b4bb4e5ee60b2f895d4e1127af9593eadc3b3a9d` |
| red-576.webp | `e6b36ed34761ab0053642e9bbf880c1d8739ac05878adc4589b71588024a2445` |
| snow-1152.webp | `2df9b8bf843bac121b7cac68ab3c166822ba5833a95b183b95d3f45924152bf0` |
| snow-576.webp | `fc9c4e3d1401d9cb91fc837dfc10c4fe72bd161e9d876c24f4bb636b90e82f82` |

### 三站独立地貌

2026-12-29 以 `d6bdbe301` 之后的地形改动为样本。海岸以潮汐水道、栈桥和巡测灯塔组成路线。雪岭沿观测穹顶和气象站跨越山脊。赤地用风积沙丘和一组定向天线形成高差与投影。各站灯光给地形、建筑和烘焙阴影使用同一方向，SVG 配对各自的轮廓和关键设施。初稿 `sol-art343/plates-a` 的几处检修道在斜坡间断开，修订用渲染网格的三角形插值贴地，定稿见 `sol-art343/plates-b`。

新版六图在 Chromium 153.0.8010.12 和 SwiftShader 上，由项目地形源码在空白页绘制。用 Vite 回环服务直接提供模块，拦截其他地址的请求，页面没有连接 API，也没有输入项目资料、页面文字或参考图。下面的哈希来自仓库文件，已与该版导出的六张 WebP 逐字节比较。

| 文件 | 像素 | 字节 | SHA-256 |
| --- | --- | --- | --- |
| coast-1152.webp | 1152 × 864 | 90676 | `5e79f4dc637e5a6371d142a41d90baf190452babe3ed8ec15697195e2ef44638` |
| coast-576.webp | 576 × 432 | 33170 | `685158eff31580e4d7533baeb64a2e8be2c16ef504ab2543de5f3bb2c7311e15` |
| red-1152.webp | 1152 × 864 | 51168 | `2d359b4f812bf27162fed73a525706815906b47bdb49221313c8014b3d3f1ce3` |
| red-576.webp | 576 × 432 | 20576 | `df83904f42521c4e1528d3316ef6bcceeddfb779a897380e96105dbcf244ab39` |
| snow-1152.webp | 1152 × 864 | 62566 | `56f768c08528ebc28a32359b4ac06331c631cc562b9c5c75c4e82a697a8b7430` |
| snow-576.webp | 576 × 432 | 24248 | `7fa9471ddda58523e502598413c9d1ecebfdc21f63c04f38a9d4b4be79790a68` |

仓库复跑使用下方的构建和 `dashboard_probe chromium plates`，随后比较六张图及日志投影。隔离源码取样可在工作树根目录运行以下命令，使用同一版地形代码和浏览器。此命令已在新目录复跑，六图逐字节一致，详见 `sol-art343/plates-repeat.log`。再次复跑时把 `plates-repeat` 换为未使用的新目录。

```bash
set -eo pipefail
L=/opt/astering/worklogs/a3
proof="$L/sol-art343"
source "$L/pw-env"
flock "$L/interactive.lock" nice -n15 node "$proof/plates-local.mjs" \
  "$PWD/web" "$proof/plates-repeat"
for image in web/src/workspace/relief/*.webp; do
  cmp "$image" "$proof/plates-repeat/${image##*/}"
done
```

`sol-art343/terrain-visual-b` 和同名日志记录三站的 12 组隔离组件检查。840 × 396 与 320 × 220 显示实时地图，390 × 220 显示本地 WebP，另在 320 × 220 模拟节省流量以显示 SVG。三种地图均通过站点点击、方向键移动焦点、列表打开及返回焦点检查。320 和 390 的操作目标至少 44 × 44 CSS 像素。两个静态路径均没有 Three.js、引擎或 Worker 的资源请求，也没有画布。触屏使用浏览器模拟。

## 独立临时库复验

在准备好本地合成实验室的工作树根目录执行。以下命令使用本轮的 Rust 档位，后续可换用新的实验档位和实验室目录。构建须用新的变体名。每个套件会把合成 `reference` 恢复到独立的 `rehearsal_…_b` 临时库，启动只监听回环地址的 Rust 进程，结束时撤销临时库及临时文件目录。Node 进程不继承数据库连接或登录环境变量。

```bash
set -eo pipefail
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate106
source "$L/pw-env"
cd web
name=dashproof$(date -u +%Y%m%d%H%M%S)
test ! -e "$L/board/bundles/$name"
mkdir -p "$L/$name"
nice -n18 node_modules/.bin/vite build --outDir "$L/board/bundles/$name" --emptyOutDir > "$L/$name/build.log" 2>&1
dashboard_probe() {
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
        env.update(DASHBOARD_BUNDLE=name, ENGINE=engine, SUITE=suite, LAB_ORIGIN=origin, LAB_DATABASE=db, DASHBOARD_EVIDENCE=str(out),
                   GIO_USE_PROXY_RESOLVER='dummy', GSETTINGS_BACKEND='memory')
        code = subprocess.run(['node', 'tests/dashboard-design.mjs'], env=env, timeout=360).returncode
sys.exit(code)
PY
  printf '%s\n' "$code" > "$output.exit"
  tail -n 20 "$output.log"
  return "$code"
}
for engine in chromium firefox webkit; do
  dashboard_probe "$engine" visual
  dashboard_probe "$engine" actions
done
for suite in roles failure plates profile interaction stress video trace; do
  dashboard_probe chromium "$suite"
done
for image in src/workspace/relief/*.webp; do
  cmp "$image" "$L/$name/journey/chromium/${image##*/}"
done
```

单独核对跨文档强制跳转时，在该 shell 执行 `dashboard_probe webkit unload`。与 `actions` 唯一的导航差异是快速记录成功、详情首次显示后直接转到根路径。两个套件都要求浏览器没有未处理异常。

## 详情在加载中离开页面

WebKit 26.6 复现快速新增后的竞态。第二次诊断中 `beforeunload` 在 1,213 ms 触发，旧页延迟加载的评论与反应在 1,234 ms 发起，1,235 ms 才收到 `pagehide`。此时即使同源也会触发加载错误。在 pagehide 取消已有请求的试验版本两次都失败。修正只在打开详情、浏览器发出跨页离开信号后暂缓新 GET，不重复提交写请求。恢复缓存页面后重新检查会话，留在原页的情况有超时恢复。页面被丢弃或身份已撤销时，延迟的读取直接取消。未屏蔽页面异常。

2026-12-28，后端 gate111，Svelte 快照包含 ec3e90a2e 和离开页面的修正。独立工作区用同版前端依赖、`frontend/public` 图标和旧版路由清单进行编译。最初截取的文件缺少图标和旧路由，有一次冷导入超过五秒。补齐目录且保留原测试时限后，pw112j 通过 Worker、Vite 和类型检查，vit112k-all 共 102 个文件 1,153 项通过。用上面的命令对 taskcomments112j 强制跨页跳转，`unload112j-webkit{a,b,c}`、Chromium 和 Firefox 均退出 0。三引擎各 11 条看板慢读及断网用例通过，记录 `ms112j-board-entry-*`。四条独立单测覆盖放弃跳转、真实离开、后退缓存与退出账号。

## WebKit 节能模式的首帧与静止画面

2026-12-28 使用 gate106、独立临时库和软件 WebGL。增加 `dashboard_probe webkit paint` 和 `dashboard_probe chromium paint`，启用减少动态效果，暂时隐藏网页覆盖在画布上的图钉与标签，再比较地形画面。依次拍摄初始位置、俯视、归位和选点。俯视与归位各只触发一次绘制，归位 PNG 必须与初始画面逐字节相同。证据保存在对应变体的 `journey/<engine>/terrain-*-{start,overhead,home,focus}.png`。

- 修复前 `atlas122/terrain-reference-webkit.log` 中 390、320、1366 宽的节能档全部失败。390 的第一帧只有底网，切换视角后地形落后一帧。1366 标准档通过。
- 工作台和星图共用 [WebGL 上下文选项](../../web/src/terrain/schedule.ts)。节能档画布面积不超过 120,000 平方 CSS 像素时请求抗锯齿，较大的画布关闭抗锯齿并保留绘图缓冲区。切换模式时先检查复用上下文的选项。没有增加静止时的补帧或定时重绘。
- 修复后 `orbit123/paint-webkit.log`、`orbit123/paint-chromium.log` 中四组均通过。Chromium 重新导出的六张静态底图与仓库文件逐字节一致。100 次进入三维的中位数为 222 ms，P95 为 316 ms，最大 519 ms。该值包含自动点击与等待画布可见。第 25、50、75、100 次抽样的 JS 监听器均为 100。退出后测到 1 个上下文释放，活动程序和缓冲对象计数均为 0。软件渲染的时延与内存数字不能代表实体手机。

## 320 深色和 390 浅色补测

E034、W006 的两种手机组合在隔离 .81 和 gate138 的 Chromium 上退出 0。320 像素账号保存深色，浏览器模拟浅色。390 像素账号保存浅色，浏览器模拟深色。两版都采用账号主题，首次提示和操作入口未越出视口，关闭提示后能看到真实项目任务。导航打开时工作台保持当前页标记，近期入口可点。Escape 恢复到菜单按钮，随后八次 Tab 未进入关闭的抽屉。再次触屏打开并点近期后到达 `/tasks/by/upcoming`。

旧版导航有独立的「记录与回顾」与「整理」分组，候选采用当前的抽屉结构。候选首次提示按钮的触点至少 44 个 CSS 像素。结果为模拟触控和系统主题，无实体手机数据。其他桌面键盘顺序及 320 浅色、390 深色仍见[工作台分组、录入和任务顺序](UI-PARITY.md#e034e117-工作台分组录入和任务顺序)。

保存的截图见 `calendar-flow-workspace-verified/{legacy,candidate}/{320-dark,390-light}-{welcome,workspace,navigation}.png`。[场景脚本](../../web/tests/calendar-flow-workspace.mjs)复用日历的临时库驱动。

320 深色工作台还复现了「已过截止时间」折成两行，日期和任务标题同时挤在窄列。将紧凑任务行的截止区域提前铺满标题上方，在同一行显示状态和截止时间，完成按钮仍保有独立入口。候选改动前实测文字两行，修订后 320 深色和 390 浅色均为一行，完成按钮和原有导航操作均可用。双版 Chromium 比较记录在 `workspace-deadline-and-caldav.log`，候选前后截图分别为 `calendar-flow-workspace-deadline-{before,after}/candidate/320-dark-workspace.png`。此次宽度断言只针对候选的截止区域。

## 无可用项目与第一条任务

320 英文触屏，`.81` 与 gate138 各用新注册账号。隔离账号各有一个初始 Inbox。`.81` 归档后的 Inbox 仍计作真实项目，用例移除该空 Inbox 取得只剩伪项目的状态。候选保留归档 Inbox，工作台把它排除在可用项目外。两版从当前工作台点击「New project」，填写并在浏览器提交，收到 201 后打开真正项目，独立 API 读回相同名称。返回工作台能看到空工作区的导入入口。服务加入第一条真实任务后，重新打开工作台显示任务并撤下导入入口。两版页面均无水平溢出。照片见 `calendar-flow-workspace-empty-h/{legacy,candidate}/320-workspace-{projectless,import-empty,after-first-task}.png`，运行记录见 `calendar-workspace-empty-h.log`。

原 E034 的分组、限定范围的快捷录入回执、标签打开全部待办、今天空态、真实分页、最近项目和回顾入口、`g o` 与抽屉键盘行为已有独立脚本实证。候选工作台每页八项，最近项目位于可展开的索引，地图与抽屉分组使用当前设计。W052 的近期页独立保留每页 50 项，末页完成和只读权限见 [日历复验](CALENDAR-UX.md#双版日历写入和近期日期)。本项未实际执行导入。

```bash
export ASTERING_TEST_PROFILE=gate138
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-connection-f calendar-flow-workspace-empty-repro workspace-empty
```

```bash
export ASTERING_TEST_PROFILE=gate138
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py calendar-flow-verified calendar-flow-workspace-repro workspace
```

## E034 工作台旧用例与站点撤权

| 旧 `workspace.spec.ts` 位置 | 核验 |
|---|---|
| 102、143 | `ui-parity-workspace-parity.mjs` 已核分组、逾期任务的真实完成、保留账户所选范围和范围外新任务的回执。3.0 单列「明天」。 |
| 174、196、227 | 同一场景用 56 条真实数据核对逐页 8 条和列表计数，另核标签深链不沿用旧范围、今天空数据仍可到近期。 |
| 218 | `calendar-flow-workspace-empty-h` 的双版真实建立首个项目、显示导入入口、加入第一条任务后撤下入口。未执行导入写入。 |
| 243、257 | 原候选专项核对最近项目、阿罗娜、项目时间线、Tab 顺序、箭头键和 `g o`。最近项目经索引打开。 |
| 318 起 | 原候选覆盖 320/390 的相反主题组合，`calendar-flow-workspace-verified` 双版补 320 深色、390 浅色及关闭抽屉后焦点、当前页标记、屏蔽抽屉控件。 |
| 保持工作台打开时授权撤回 | 两版用独立账号授予只读成员权限，成员的实际完成请求被拒。拥有者撤权后真实读取也拒绝，拥有者确认任务仍未完成。旧版刷新，候选在原页面收到前台事件并重新检查。 |

390 英文的候选基线 `workspace-access-b.log` 中，独立服务已拒绝真实任务读取，原站点仍显示项目及任务标题。短暂回到前台时，已挂载的查询还处于新鲜期。修订后指定站点和已保存筛选在重新可见或恢复联网时先隐藏上次的结果并发起读请求。撤回权限后同时从地图、项目索引和快捷录入入口排除该项目。不会修改工作台既有视图设置，取消站点后仍可继续个人任务。

独立的候选验证注入一次 503，前台与联网事件并发只发起一个范围检查，期间隐藏旧任务、项目名称及地图标签。显式重试重新读回有权限的任务，并保留站点地址、原选择和已写入的范围偏好。随后由另一个真实会话撤销权限，工作台保留当前文档，站点提示不可用，项目名和任务移出工作台。最后从账户菜单在同一文档登录为拥有者，重新选取该站点能读取原任务，上一账号的私有任务未出现。整个浏览器操作零任务写入。旧版证据 `workspace-access-c.log`，候选证据 `workspace-access-g.log`，构建及类型检查 `workspace-drive-e-{build,type}.log`。截图包括 `calendar-flow-workspace-access-g/candidate/390-workspace-{read-only-project,transient-permission-check,revoked-station,personal-after-revoke,switched-to-owner}.png`。前台与联网事件由浏览器测试派发，网络错误由测试注入，授予、撤销、拒绝、重试及切换账户由真实隔离服务处理。

```bash
export ASTERING_TEST_PROFILE=gate193
tools/rewrite/lab run python3 -Bu tools/rewrite/calendar_flow.py workspace-drive-e calendar-flow-workspace-access-repro workspace-access
```

## 工作台键盘顺序及四组手机外观

`dual-workspace-controls-final1` 在 Chromium 1440 以独立 .81 和 gate224 账户打开真实项目，再同一文档回到工作台。项目出现在最近查看，时间线可打开，阿罗娜入口可见。浏览器后退后，从正文起点按 Tab，依次到达快速录入、全部范围和首条任务。ArrowRight 只把焦点交给「今天」，Enter 才选择。项目目录按 `g o` 返回工作台并保留刚选的范围。候选还用 Enter 打开快捷录入，Escape 回到原按钮。未发送正文或任务，浏览器零任务和项目写入。同构建 `dual-workspace-controls-webkit1` 的候选结果也通过。

基线 `dual-workspace-controls-base1` 的候选实际键盘顺序为全部范围、快速添加、任务。调整后快速添加位于范围按钮前，视觉与焦点顺序一致。旧版在首轮对比中的测试定位器用了生产构建不包含的属性，后续底稿有一次资源 `ERR_NETWORK_CHANGED`。最终双版流程独立通过。截图包括 `dual-workspace-controls-final1/{legacy,candidate}/1440-en-workspace-{recent-and-review,keyboard-order}.png`。

`workspace-surface-mobile1.log` 在独立 .81 和 gate224 的 Chromium 核对原第 318 行的全部四组。320×568 与 390×844，各采用账户浅色及深色，系统均设为相反主题。验证首次提示尺寸、中文逾期分组和范围、打开抽屉、当前页标记、Escape 还焦及八次 Tab 无关闭导航项。再次触屏点“近期”完成真实切页。候选的截止标签保持单行。旧版的工作台有页面内阿罗娜链接和分组标题，候选通过工具栏打开阿罗娜浮窗。实图 `calendar-flow-workspace-surface1/{legacy,candidate}/{320,390}-{light,dark}-{welcome,workspace,navigation}.png`。桌面和这组手机测试均为浏览器，实体输入设备另行验收。

`dual-workspace-agenda-final2` 新核对原第 102、143、174、196 和 227 行，真实 Chromium 双版均退出 0。按上海的截止日期分组，已完成任务不在待办内。当前筛选可在刷新后恢复。完成逾期任务的单次 PATCH 和在「今天」新增无日期任务的单次 POST 均由独立真实读取验证。选择显示全部后，回执链接保持并获焦。标签深链不继承旧逾期选择，空的今日范围仍可打开近期。用 55 条待办实际分页，旧版为 50+5，候选为每页 8 项；键盘翻页时焦点仍在原按钮。两版各两次业务写。`final1` 的旧版分组节点没有分隔标题和数量的空格，调整测试期待后再完整复验。实图 `dual-workspace-agenda-final2/{legacy,candidate}/1440-en-workspace-{capture-receipt,last-page}.png`。

工作台的浏览器断言已覆盖 12 个原定义。新建首个项目对应 `calendar-flow-workspace-empty-h`。旧断言只核查空工作区能看到导入入口，实际导入走迁移专项。新版采用地形、显式录入预览、不同分页和导航样式。

## 项目名称和首页最近查看

`dual-workspace-title-base1` 在 1024 的旧候选保留「打开项目」和站号，却只为常用 16 字符名称余 42 像素，完整文字实际需要 145 像素。候选在中等宽度收起辅助文字的视觉占位，保留名称、图标和可读的操作提示。`dual-workspace-title-live1` 与 `dual-workspace-title-webkit1` 在 1024、1440、320 中文和 390 英文通过。两引擎 1024 都提供所需的 145 像素，1440 仍显示辅助文字。用桌面键盘与手机触点打开真正的项目，检查 320 和 390 的入口至少 44 像素，无整页横溢、文档重载或项目写入。各宽前后图见 `dual-workspace-title-{base1,live1,webkit1}/candidate/`。

进入项目后，首页默认显示实际浏览过且当前仍有权限的项目。没有已授权的历史、关闭「最近查看」偏好或浏览器无法读取访问记录时，可用项目索引。手动选择的索引或最近查看只记在当前站点的账户内，回退及刷新时保留。候选访问历史继续最多六条，关闭偏好后不会记录之后的项目。旧版在关闭展示时仍记录访问，因此重新开启就能显示期间到访的项目。

`dual-workspace-recent-base1` 在旧候选真实进入共享项目并通过导航回首页，面板仍是项目索引，测试退出 1。gate245 的 `dual-workspace-recent-live1` 双版 Chromium、`dual-workspace-recent-webkit1` 候选 WebKit 通过 1440 直接可见、键盘打开、原位返回及真实撤权。候选可手动选索引，刷新保持，切回最近后只显示唯一已访问的项目。陌生账号的私人项目始终未出现。拥有者真正撤销成员读权后，独立 GET 被拒，两版重新加载均没有旧共享项目。`dual-workspace-recent390-live1` 在 Chromium 390 使用实际触屏操作同一路径。浏览器未提交项目或任务写入。截图在各证据目录下，包括 `1440-en-recent-first-home.png` 与 `390-en-recent-after-authority-revoked.png`。撤权的开页复核另见前节，不用本组刷新替代。

同一构建的 `workspace-compact-preferred1` 复验六个最近项目、访问顺序、账户隔离、明确关闭与开启、保存的默认视图、显式视图和不可用时回落。`dual-workspace-controls-compact1` 复验首页键盘顺序，`project-entry-compact1` 复验 1440 与 390 项目入口的同文档重开、读取失败、授权新建草稿和地址。三组均退出 0，`workspace-compact-build1` 的类型检查为零错误和零警告。

`workspace-compact-parity4` 复验 1366 的分组、分页、快捷录入与键盘导航，以及 320／390 的只读项目授权、真实撤权和抽屉焦点。首轮手机断言跨过 UTC 日期边界，测试创建者采用纽约时区，读者采用 UTC，看到的是相邻日期的不同任务。最终复验明确用同一账户时区构造待办场景，退出 0。

```sh
export ASTERING_TEST_PROFILE=gate245
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/browser_apps.py workspace-recent workspace-compact1 dual-workspace-recent-repro chromium --isolated
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/browser_apps.py workspace-title workspace-compact1 dual-workspace-title-repro chromium --version candidate
```

## 三座业务站点与窄屏标题（2026 年 12 月 30 日）

海岸高架、雪脊观测站和赤沙天线阵列现在有各自的地形轮廓、工程结构和装置。静态 WebP 均从相同场景生成，六张合计 282,404 字节。工作台下一项的跳转箭头和标题并排，在 320 像素宽度下不会再单独换到下一行。三个站点仍打开经过授权的项目，关闭地图后可用列表直接定位。

`pw343bd` 构建通过 Svelte（0 错误、0 警告）及 144 个前端测试文件，1647 项均通过。首次 `pw343bc` 的生产构建成功，独立跑测试时缺少不进入发布包的 .81 路由源文件。以同一提交提供 `frontend/src/router/index.ts` 和 `docs/rewrite/ROUTES.csv` 后重建并复测。配合 `gate343e` 运行 Chromium、WebKit、Firefox 功能组均通过，证据 `sc-343bd-*-function`。
