# Astering 3.0 界面核阅

## 样本和读图方式

独立离线文件 `visual-review.html` 收录 7 章 29 幅原分辨率截图，共 8,233,665 字节。在本机浏览器打开，点击图片后可切换原尺寸、左右翻页和按 Esc 返回。启用原尺寸时，可在图片滚动区使用方向键查看局部。浏览器未执行脚本时仍能按正文查看全部图片。

| 章节 | 图号 | 建议检查 |
| --- | --- | --- |
| 工作台与导航 | 01–05 | 登录、工作台、首次引导、窄屏导航和搜索 |
| 工作台地形 | 06–08 | 精细、标准与无 WebGL 的静态构图，按地形组件实际范围截图 |
| 看板与详情 | 09–14 | 多列和目录，手机卡片与详情，320px 下 200% 字号和 1366px 下 150% 字号 |
| 日程与历史 | 15–18 | 甘特、周视图的密集活动、日视图与恢复预览 |
| 星图与笔记 | 19–22 | 三维与平面阅读、文字密度和长时间转录 |
| 阿罗娜与自动化 | 23–27 | 新会话欢迎页、顶部语音控制、网盘浮窗、1,000 轮合成会话和自动化编辑 |
| 空间与导入 | 28–29 | 占用分类与导入前的可核对信息 |

截图取自不同批次的隔离构建，包含本机生成的示例账号、测试任务、合成模型与语音，以及受控的错误和离线状态。导航数量、浮窗入口和细节样式会随构建批次变化。手机由桌面 Playwright 模拟，文字缩放通过修改根字号实现。图像用于检查版面和信息优先级，不能据此推断真机性能、语音速度、长期稳定性或生产可用性。设计素材来源和授权见 [ARTWORK](ARTWORK.md)、[TERRAIN](TERRAIN.md)，原作者及授权也以离线文字写入画册。

## 在隔离环境复测

先按 [实验室说明](../../tools/rewrite/lab) 初始化合成候选数据、依赖和浏览器。根目录下使用现有实验室变量 `L`，候选服务由 `preview.py` 临时启动。全程只读业务数据，仅登录和轮换会话需要 POST。

```sh
cd web
export ASTERING_LAB_DIR="$L"
export PROFILE_BOARD="$L/board/inspect-new"
flock "$L/heavy.lock" nice -n15 pnpm build
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
    node --input-type=module < ../tools/rewrite/appearance/test.mjs
```

[版面测试](../../tools/rewrite/appearance/test.mjs) 使用候选库 `LINE` 项目，真实读取服务响应。加载后检验看板站点数、缩放字体、顶栏、任务详情、标题可读宽度、列宽和断网提示。浏览器启用减少动态效果。覆盖 320–2560 CSS 像素的横竖屏，检查中英切换、星辰主题、100% 至 200% 根字号。可选 `GALLERY_RELOADS` 指定两类设备各自的额外完整重载次数，默认 0。由于冷加载包含所有动态模块，每次运行会增加测试开销。

## 汇编已审查截图

审查后的本机证据不入 Git。脚本需要 [清单](../../tools/rewrite/appearance/selection.json) 所列目录和字节完全相同的 PNG。新增或替换样本时，先人工确认来源、图像中的文字、签名链接和表单状态。只选完全合成数据，排除令牌、口令、私人信息、文件系统路径、真实账户及真实主机指标。随后更新清单中的说明和 SHA-256。不要自动把新跑出的全部截图加进画册。

从项目根运行下列命令。`SELECTED` 是本次交付的已选 PNG 目录，`OUTPUT` 是保存画册的目录。前 2 项目录通过参数传入，生成的 HTML 仅嵌入图片内容和说明，不写入原图文件路径。阿罗娜四张图从本机合成样本 `server/target/conversations-browser/chromium/` 预先复制到 `$L/board/edition/`，不依赖可被后续测试替换的图片。

```sh
export ALBUM_REVIEW="$OUTPUT/visual-review.html" ALBUM_EVIDENCE="$L/board"
python3 -B tools/rewrite/appearance/album.py \
    --board "$L/board" --selected "$SELECTED" --output "$ALBUM_REVIEW"
cd web
flock "$L/heavy.lock" nice -n15 node --input-type=module < ../tools/rewrite/appearance/album.test.mjs
```

[构建器](../../tools/rewrite/appearance/album.py) 拒绝哈希不匹配、越界路径、异常尺寸、附加文字、EXIF 和 CRC 错误。原始 PNG 未压缩重编码，逐张嵌入 HTML。页面只允许 data 图片和哈希匹配的本地脚本。标签栏和章节导航不采用外部字体或脚本。2026-12-27 的 [离线测试](../../tools/rewrite/appearance/album.test.mjs) 在 Chromium 1366、390、320 三档均通过。逐张解码核对 PNG 原尺寸，验证全屏浏览、原尺寸、方向键、Esc、章节导航及页面宽度。浏览器断网运行，未产生外部网络请求。证据保存在 `$L/board/album.log` 和 `$L/board/album-*.png`。

## 问题复现与修正

- 初次 1366 宽英文星辰主题，150% 根字号使项目名可用宽度接近零。跨栏样式也会受 CSS 加载顺序影响。修复后核对默认完整 4 栏、超窄屏 1 栏，以及手机横屏下的标题、工具栏与触控区域。
- 额外冷启动压力测试记录在 `$L/board/gallery-49-replay.log`。Chromium 的 CDP 记录到同一时刻多个资源出现 `net::ERR_NETWORK_CHANGED`，主页面停留在笼统的网络错误上。浏览器可能保留失败的模块加载状态，用户现在可以手动刷新当前页面。离线时按钮禁用，有编辑或录音待处理时先提示保存。
- 2026-12-27，`$L/board/alerts51-types.log` 0 个错误和 0 个警告，`alerts51-units.log` 863 项通过。第 51 次构建的集成复测记录在 `$L/board/gallery-52-replay.log` 和 `$L/board/inspect52/`，33 项版面检查、22 张截图通过。桌面与手机各主动中止一次项目 JS 加载，验证断网保护、手动刷新及原项目重开。若出现真实的网络切换，只在 CDP 明确记录切换且展示恢复入口的情况下，脚本模拟用户点一次刷新。

## 2026-12-29 现场画面复核

本机合成样本画册 `/mnt/data/astering-3-lab/field-review.html`（3,845,929 字节，SHA-256 `92711b8181d315442fa27914c9b3693dbd24e548f1c7b802ca82af31aaa82531`）收录 18 张画面、样本条件和实测数据，内嵌资源可离线查看。画册自身在 Chromium、Firefox、WebKit 的 1440、390、320 宽复核，未观察到溢出。其内各功能图保留各自的取证批次，不能将画册可正常打开等同于重跑产品，也未代表安卓真机表现。
