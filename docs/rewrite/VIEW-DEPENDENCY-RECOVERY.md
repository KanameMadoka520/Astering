# 弱网下的间接页面依赖与 Android 恢复

从 `336cb35d3` 建两个本地构建，在隔离的 `opt324` 和一次性数据库中对照。冻结服务端 SHA-256 为 `7a9eb4b76b694ad66adf002bf25b0774e3baf69c89a0e422a8447592a08f04e9`。故障经私有回环中继注入，未安装服务工作线程的上下文没有 Playwright 请求拦截。中继对目标脚本正常响应头发出不完整正文，再断开连接。脚本之外的认证和页面响应来自实际 Rust 服务。

## 间接依赖

现有 `$L/arona-history-323a-view-dependency.log` 记录了关闭 Service Worker 后，间接 `receipts-C8N-96-n.js` 重置可触发局部错误。同一旧包上单独阻断入口能由现有原址验证和有限重试恢复。原始 323a 未记录具体故障文件，这里以同类受控复现为依据。

真实引擎对照使用冻结包里的完整 `receipts-Dck8lzfq.js`。先用普通 `fetch` 接收，再让原生 `import` 读取。Chromium 正常路径只收到一份有效正文，断流后仍能重新取回；WebKit 正常路径收到两份。改用 `link preload` 后两个引擎正常路径均只收一份。Chromium 仍记住断流的预加载结果，移除旧链接、再插入相同 URL 和原生导入都没有发出新的 GET。WebKit 的两次 preload 都失败，原生导入自行再取并成功。更换入口的 URL 并不会改变已经失败的静态依赖身份。这些差异限制了在没有 Service Worker 时为整张导入图做通用自动恢复。

版本收据解析与实际重新验证同属 `versions/refresh.ts` 的职责。把会话结束时的版本收据处理放在这个原已随壳加载的模块，解析代码自然进入已启动的壳。Vite 清单仍有一个初始 JS 入口。壳的预压 gzip 从 153,690 B 增至 154,797 B，先前单独的 1,209 B gzip 收据块消失；这是产物实数。健康的会话首开不增加额外静态请求和等待步骤。该轮没有增加轮询、独立缓存、临时模块 URL 或重试次数。

| 浏览器 | 冻结原版单次正文断流 | 候选同一故障地址 |
| --- | --- | --- |
| Chromium | 一个 GET，显示局部错误 | 零请求，输入框可编辑 |
| WebKit | 一个 GET，显示局部错误 | 零请求，输入框可编辑 |
| Firefox | 此轮未重测 | 零请求，输入框可编辑 |

另以实际会话 API 分块作为尚未合并的间接依赖对照。普通页面仍可显示可操作的局部提示；已启用 Service Worker 时，保留原有限重试。响应递送边界见 [页面恢复](ARONA-VIEW-RECOVERY.md)。

## Android 原页草稿

[原生窗口处理](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java) 中 `onCreateWindow` 遇到受信同源 URL 会让主 WebView 调用 `loadUrl`。网页错误提示的同源 `target="_blank"` 因而会替换这一份文档。在识别到受信 Android 桥时，直接入口错误和站内导航错误都省去这项入口。用户可留在原页编辑、尝试同文档再次打开，或经过原有的未完成内容检查、显式草稿转存确认后刷新。在普通浏览器仍保留原生新标签链接及 `noopener noreferrer`。

Chromium HTTPS 合成桥验证模型设置和笔记模块实际 404。原版两处都提供新标签链接。候选两处均无该链接，键盘触发刷新继续受阻；关闭导航错误或返回聊天后草稿逐字保留。普通浏览器在模型设置失败时保留新标签，目标文档的 opener 和 Referrer 为空，原页草稿仍在。每组停留原文档，业务写入为零。原生路由语义来自 Java 源码，页面验收在浏览器加合成桥中完成。

## 旧 WebView 无桥时的原页保护

在 `9499c42a1` 上增加纯显示判断。Android UA 中有 `; wv)` 时，与已有有效桥检测共用一项界面判断，省去会话、导航及待核对写入里的假新标签入口。此判断只影响入口展示。会话、原生能力、权限、请求和网站导航仍走现有机制。普通 Android Chrome 不带这个标记，沿用新标签。无桥路径复现于真实 Chromium 的 Android UA 合成环境。窗口接管行为依据 `.78` 的 `onCreateWindow` 源码。

| 原页 | 旧 WebView `wv` 且无桥 | 普通 Android Chrome |
| --- | --- | --- |
| 模型设置启动失败、笔记入口失败 | 保留错误和恢复操作。返回聊天后原草稿逐字保留 | 仍显示新标签，模型设置能打开独立页 |
| 快速创建未确认 | 展示授权项目名和使用其他浏览器核对的提示。确认结束前可取回原来的两行输入 | 仍能在独立页核对项目 |
| 网盘上传未确认 | 展示候选编号和回收站标记，保留原上传窗口和用户主动处理入口 | 仍能在独立页核对候选文件 |
| 项目创建或任务复制未确认 | 显示已有记录标题和编号，在当前窗口继续核对 | 仍能在独立页核对候选记录 |
| 公开页有未保存的编辑 | 留在编辑器，访问主页和 JSON 改用已有复制入口。剪贴板写入失败时展示可选中的地址 | 仍能同时打开公开页和编辑草稿 |

快速创建与上传在 390 宽验证。中继分别让 Rust 实际写入并返回 201 与 200，浏览器丢弃成功响应。创建留下两条不同任务 ID 并保留原输入，上传核对显示真实候选编号且仍告知匹配无法确认这次上传。每项分别接收到且仅接收到一次业务 POST，原浏览器文档始终只有一次加载。项目创建和任务复制也分别在一个真实 201 后丢弃成功响应。最终各只有一个 POST，仍在原窗口，显示读回的候选编号。公开页先发布合成内容，再改草稿，测试旧 WebView 的两个同源入口收起、公开地址仍可手动复制、编辑内容逐字保持、回到无未保存修改后恢复两个入口。普通 Android Chrome 实际打开各自的独立页，原页面仍可操作。另一处版本恢复审核的完整差异链接只在审核已经核对且当前参数没有编辑时出现，保留了原有核对入口。

## 复跑和证据

在私有目录从 `336cb35d3` 提取 `web`、`frontend/public`、`frontend/src/client/generated`。两个快照只使用本机已安装依赖。分别为基线和候选运行 `flock "$L/debug-build.lock" nice -n15 ./node_modules/.bin/vite build --outDir "$OUT"`。若要核对模块归属，构建时给每份构建设置各自绝对的 `ASTERING_CREDITS_MODULES` 文件。每项浏览器验收只占一条 interactive 锁。下面假定 `BASELINE` 和 `CANDIDATE` 指向私有构建，`RUNNER` 指向当前快照对应的测试驱动。

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
. "$L/pw-env"
export ASTERING_TEST_PROFILE=opt324
export PYTHONPATH="/opt/astering/feat-astering-3/tools/rewrite"
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -B "$RUNNER" \
  --original "$BASELINE" --bundle "$BASELINE" --expected baseline --scenario receipts
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -B "$RUNNER" \
  --original "$BASELINE" --bundle "$CANDIDATE" --expected candidate --scenario receipts
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -B "$RUNNER" \
  --original "$BASELINE" --bundle "$CANDIDATE" --expected candidate --scenario native-draft
```

`RUNNER` 对应 `tools/rewrite/view_dependency_recovery.py`。正常浏览器草稿使用 `--scenario web-draft`。本机 WPE 没有 TLS 支持，先保留两次 HTTPS 启动失败，再用 `--engine webkit --plain-loopback` 完成两份相同 HTTP 故障对照。Android 合成桥仍使用 HTTPS。原先已有的间接脚本和 Service Worker 对照按 `ARONA-VIEW-RECOVERY.md` 复跑，`ARONA_VIEW_CASE` 分别取 `dependency`、`worker`。

记录放在私有证据目录下 `$L/view-dependency-sol327.d/proof/`，命名包含前端、浏览器、场景及 `.log` 和 `.exit`。`mechanics2-*` 和 `link-*` 保存了预加载尝试的正反例，`*-webkit-receipts-v2` 为 WPE 的通过记录。静态检查涵盖 Worker、Svelte 和 14 项相关单测。WebView 实体设备未进入本轮。

旧 WebView 增量以 `9499c42a1` 的构建作为 `WV_BASELINE`，以应用增量后的构建作为 `WV_CANDIDATE`。`BASELINE` 仍指向 `336cb35d3` 产物，用于定位原始收据分块。

```bash
for config in "$WV_BASELINE baseline webview" "$WV_CANDIDATE candidate webview" "$WV_CANDIDATE candidate chrome"; do
  read -r bundle expected browser <<<"$config"
  for scenario in native-draft local-recovery additional-recovery; do
    flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -B "$RUNNER" \
      --original "$BASELINE" --bundle "$bundle" --expected "$expected" \
      --scenario "$scenario" --android-browser "$browser"
  done
done
```

`native-draft` 可加 `--language zh-CN` 验证中文提示。私有验收记录为 `proof/wv-{baseline-webview,candidate-webview,candidate-chrome}.{log,exit}` 和对应 `wv-local-*`、`wv-additional-*` 文件。`local-recovery` 与 `additional-recovery` 都走真实业务写入。设备和厂商 WebView 未进入测试。

## 2026 年 12 月 30 日 · 单个入口缺失及整组页面资源断线

`assistive-journey-352c-chromium-320-weak-dependency` 在上一归档上复现过对话依赖加载失败。对话页静态引用消息组件，单独补回该文件后，浏览器仍可保留失败的模块关系。新版本在真正需要阅读时并行加载正文与消息组件，笔记预览复用同一入口。预载失败后会移除失败的加载记录，允许再次加载。重试排版不请求新的模型回复。排版不可用时可看纯文本原文，外链图片不会因此加载。没有可读正文时不会仅因占位区域出现就产生已读回执。

- `352g` 记录了无预载标签的小型入口报错。`352k-full` 将浏览器资源时间记录填满，复现了重试没有重新请求对应脚本。新版本在浏览器支持时借助 PerformanceObserver 保留最近 96 个同源哈希脚本或样式的必要字段。不会修改全站资源缓冲上限，不保存查询参数、接口地址、内容或完整的浏览器条目。无预载标签时，必须由用户明确重试，且 Chromium 导入错误需与构建清单中唯一入口逐字相符，原生脚本记录中还需有 502、503 或 504，且无重定向。缺少这些证据不会通过这条分支导入。
- `view-restored-352t-*` 逐一核对 111 处调用及 85 个已构建组件。三个浏览器各通过 13 个页面与对话框用例。`arona-views-352t-{chromium,firefox}-worker` 对入口和依赖分别模拟先返回 503 后恢复 200。两个浏览器都在原文档进入对话，业务写入 0。
- 原 `352t` 手动组仍要求系统提示离线时禁用重试。自 `a754542a4` 起，局域网站点可能在该提示下实际可达，只有资源恢复期间暂时禁用按钮。保留这两条旧失败。修订后的 `manual352w` 让三种浏览器在真实断网时主动重试，确认原页和输入没有丢失。网络恢复后再次主动尝试，并要求真实输入框出现。原页进入成功的是 WebKit 和 Firefox。Chromium 在整组资源丢失时仍需点击原界面的新标签入口，验证新页到达 `/ai`、出现输入框、没有 opener 或 referrer，原页仍在工作台。
- 直接访问页面、从站内切换、账户设置失败带有未发草稿分别测试。直达请求的失败页在恢复联网后保持原状，只有手动刷新才加载第二个文档。账户设置另开后，原标签回到对话，逐字核对原输入。三个引擎各自完成 `manual352x` 的登出用例，原会话已注销时只进入登录页，阿罗娜入口请求和业务写入都为 0。Android 单窗口行为仍须按 [Android 验收](ANDROID.md) 在设备上核对。

复跑使用本机隔离程序 `tools/rewrite/view_recovery.py` 和 `tools/rewrite/arona_view_recovery.py`。指定 `ASTERING_TEST_PROFILE=opt351` 和指向 `pw352arelease` 的绝对路径 `A3_WEB`。后者额外指定 `ARONA_VIEW_EXPECT=recover`，以 `ARONA_VIEW_CASE` 分别选择 `manual`、`session` 和 `worker`。网页准备和浏览器环境同前文，记录文件须使用新名称。
