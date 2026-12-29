# 笔记录音仪

执行书 §07.3、§12 要求录音仪与实际输入、采音时长和转录状态同步。E060 的旧版对照已验证取消授权、静音、断线回读、自动入正文偏好和结束尾句，本次独立验证纸带、前后台和交互焦点。见 [原用例逐例验收](NOTES-CASES.md) 和 [既有录音与弱网证据](NOTEBOOK-UX.md)。

## 浏览器实测

录音源为 440 Hz 合成校准信号。浏览器使用实际 AudioWorklet 与应用的 WebSocket 客户端，隔离夹具控制提示、断线和转录回执。笔记、录音偏好、原始分段及正文由 `gate263` 接受真实 HTTP 读写，候选库每轮新建并迁移。测试直接计算收到的 PCM 电平，无麦克风硬件、外部识别服务或模型调用。

| 操作                               | 修复前 `pw264`                                                                                                           | 修复后                                                                                                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 展开和关闭设置                     | 390×844、1366×900 两种尺寸的 Esc 均未将焦点还给设置按钮                                                                  | 用键盘打开后 Esc 返回设置按钮，完成操作返回实际打开对话框的连接按钮。两宽均检验                                                                                                                                                              |
| 390 像素短屏裁切                   | 缩到 390×220 后，纸带已经离开视口，收集到 462 次仪表装饰更新，同时发送 60,800 字节 PCM                                   | `notebook-instrument-d-phone` 观测到零次纸带更新、23 次可见声波更新、60,800 字节 PCM。恢复原高度后纸带接续当下时长                                                                                                                           |
| 隐藏页面并继续录音                 | Chromium headless 未触发原生可见性变化。显式派发隐藏事件后观测到 498 次装饰更新，同时发送 60,800 字节 PCM                | `notebook-instrument-d-desktop` 使用同类事件，仍发送 60,800 字节 PCM，纸带与声波各零次更新，恢复时追上实际采音位置                                                                                                                           |
| 两级实际电平与传动                 | 低、高输入读数与 PCM 相符。原双轮在样本之间继续过渡，纸带孔相位则直接更新                                                | 两滚轮的可见角度、半径 25、纸孔节距 10 由同一实际采样时长推进。缩回后只显示轻量声波，减少动态使用静态纸带并保留实际读数                                                                                                                      |
| 连接轮换、手动断线、停止及授权失效 | 已有 `.81` 对照与独立候选专项。`notebook-instrument-c-phone/05-stopped-awaiting-final.png` 中等待尾句时仍显示 30.3 KiB/s | 用真实 30 秒 PCM 驱动连接轮换。网络恢复沿用录音 ID、从累计发送偏移继续，清除断线前的临时字幕。停止后时钟、声波和纸带保持不动，旧速率消失，麦克风轨道结束，稍后真实提交的尾句只显示一条。授权失效清除临时字幕并关连接，已确认分段与正文均保留 |

测量对象为纸带和轻量声波的 DOM 变更。观察在可见性变化稳定后开始，以新增至少 32,000 字节 PCM 为采样窗口，持续时长随浏览器调度。测试分别统计纸带和声波，不以隐藏计时器次数推算 CPU 或电耗。笔记的录音偏好决定是否在后台继续采音，装饰是否更新只依赖实际视口和页面前后台。精细档恢复时，旋转直接随当前采样位置接续。

桌面录音在完全静音时发出了 300,800 字节 PCM，并显示低输入告警。第一条连接实际收到 300 帧、960,000 字节，轮换从 30,000 毫秒继续，随后人工断线恢复到 30,200 毫秒。结束时表停在 `00:31`，采音轨结束。独立读取服务端，第一段和等候期间送达的尾句各一条，正文逐字保留。候选的两个浏览器配置、Vite 和类型检查均退出 0，Svelte 检查为零错误、零警告。见 `$L/notebook-instrument-d-{phone,desktop,build,type}.log` 及同名 `.exit`。

## 单独复验

使用工作区现有 Python、Playwright 与 `gate263`，在隔离实验配置下从仓库根执行。基线可使用 `pw264` 并加 `--observe` 记录已知断言失败。常规候选执行严格断言，证据目录名须唯一。

```bash
(
  cd web
  flock "$L/heavy.lock" nice -n15 node_modules/.bin/vite build \
    --outDir "$L/board/bundles/notebook-instrument-d-web" --emptyOutDir
)
flock "$L/interactive.lock" nice -n15 python3 -Bu tools/rewrite/notebook_instrument.py \
  notebook-instrument-d-web notebook-instrument-local-phone --profile phone
flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/notebook_instrument.py \
  notebook-instrument-d-web notebook-instrument-local-desktop --profile desktop
```

脚本输出每条断言、`measurements.json` 及设置、折叠、精细、减少动态、停止等待、保存回执和撤权截图。基线截图位于 `$L/notebook-instrument-a-{phone,desktop}/`，候选使用 `$L/notebook-instrument-d-{phone,desktop}/` 中的同名步骤，节能实测另见手机 `08-live-economy.png`。Xvfb 的两次真实切换自动化均未改变 `document.hidden`（`notebook-instrument-{b,c}-desktop.log`，退出 1），最终桌面专项显式模拟文档可见性事件并如实标注。手机证据采用 Chromium 的真实视口裁切。真实物理手机、系统锁屏及唤醒策略、WebView 和外部识别未复验。见 [独立启动器](../../tools/rewrite/notebook_instrument.py) 和 [浏览器脚本](../../web/tests/notebook-instrument.mjs)。
