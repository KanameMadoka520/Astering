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
