# WebKit 多依赖断开与页面恢复

2026-12-29 在 Linux Playwright WebKit（`wk-browser`）、`opt291` 和原头像的冻结前端 `pw298m-web` 上复测 [最初入口恢复实证](ARONA-VIEW-RECOVERY.md)。冻结源为 `ff5c12dcb`。`$L/pw298m-sources.sha256` 中的 `viewLoader.ts` 和 `ModuleIssue.svelte` 与 `3cd39646d` 一致，`PageOpening.svelte` 与 `ff5c12dcb` 一致。原建议的 `pw294z` 这两个恢复源文件的记录摘要不同，本次用已复核的冻结包。

浏览器在既有私有网络命名空间中，只可连本轮 Rust 实例。每组创建一个独立 WebKit 上下文和私有回环中继。中继等到两个同时在途的真实依赖（`Message-D5hU4fX5.js` 和 `receipts-vPNVJ4kI.js`），关闭现有连接并拒绝本轮该端口后续 TCP 会话。重新开放后按原 URL 转发给同一 Rust 服务。无浏览器联网状态覆盖，无 Playwright 模拟网络状态，无资源响应伪造。测试的 HEAD 与产品实际 HEAD 分别记录，浏览器只在真实页面入口执行操作。服务和数据使用临时库、文件和合成账户。日志记录静态指纹、状态与计数。

## 原有入口是否恢复

`$L/restore-webkit298m-c.{log,exit}` 的三项恢复断言均失败。每项观测到两个目标依赖均断开，14 至 15 个不同的静态地址受影响。断开中同源 HEAD 失败，恢复中真实返回 200。源站恢复后，原生 `navigator.onLine` 仍为 `false`，未收到原生网络状态事件。三项业务写入均为零。

| 实际操作 | 结果 |
| --- | --- |
| 1366 直达 `/ai` 后按「刷新此页面」 | 断开中产品 HEAD 失败，页面保留并出现暂时连不上服务器的提示。连接恢复后产品无凭据 HEAD 返回 200，原标签确实进入第二次文档导航，随后重新显示模块错误。两个目标依赖都未从源站重新取得 200。 |
| 1366 同一错误页按「在新标签页打开」 | 新标签页确实打开 `/ai`，原标签保留，且新标签无 opener 和 Referrer。新标签也显示模块错误，原依赖都未重新取得 200。 |
| 390 工作台通过手机菜单打开阿罗娜，再按「重试打开页面」 | 之前的工作台和地址保留。连接恢复后按钮实际可用，点击后仍是同一文档和导航错误，两个依赖均未重新取得 200。 |

三项随后都在同一个 WebKit 实例中创建全新的浏览器上下文。用同一合成账户打开同一个私有源的 `/ai`，两个依赖均收到 200，真实输入框出现。这个对照证明源站与产物可用，不能把新上下文的成功算作原产品入口恢复。当前证据无法区分 WebKit 的具体缓存或失败记录层，也不等同于 Safari、Android WebView 或物理设备断网。

初轮 `restore-webkit298m-a` 记录了产品刷新失败，新标签测试随后遇到 Playwright 尚未创建 frame 的请求事件。第二轮 `restore-webkit298m-b` 的导航计数包含同文档状态更新，且 390 未先打开导航菜单。最终测试改用页面的文档请求事件，并从真实手机菜单进入。早期日志保留为仪器修正记录。

## 同源资源修复对照

| 对照 | 已有页面操作与结果 |
| --- | --- |
| 保留内置 Service Worker | WebKit 确认由 `/sw.js` 控制。连续断开时两个依赖失败。连接恢复且 HEAD 真实 200 后，390 站内重试仍禁用，原文档保留。全新浏览器上下文仍能读回两资源并正常打开。见 `$L/restore-webkit298m-d.log`。 |
| 原 URL 用 `cache: 'no-store'` 重新 GET | 15 个真实失败且经本次 Vite 清单核对的脚本和样式均完整返回 200。再按原「刷新此页面」，第二个文档仍显示模块错误。见 `restore-webkit298m-d`。 |
| 原 URL 用 `cache: 'reload'` 重新 GET，再按原按钮 | 第一次 18 个、复验 17 个失败资源完整返回 200。1366 的原「刷新此页面」两次均成功进入输入框，都是两个文档。390 将 17 个失败资源用相同方式取回后，直接按原「重试打开页面」成功，始终是一个文档。见 `restore-webkit298m-d` 与 `restore-webkit298m-e`，后者退出 0。 |
| 390 保留工作台，再从手机菜单手动打开同一页 | 只恢复连接与同源 HEAD 时，「留在此页」后从真实菜单再开仍失败。另一上下文先对真实失败的 15 个文件做原 URL 的 `cache: 'reload'`，服务端确认全部无凭据且返回完整 200；同样从菜单再开即成功，全程一个文档，未按重试按钮。见 `restore-webkit298m-f`。 |

`diagnostics` 和 `reopen` 对照各保留预期未恢复分支的退出 1。各组均未请求模型、运行工具或发送业务写入。读回仅处理实际报错且列在当前构建内的同源哈希脚本或样式，限制 24 个，每批并发至多 4 个；校验公开 immutable 响应、类型与完整字节。读回不执行模块，不变更浏览器全局缓存配置。网页证据仍以原交互实际出现输入框为准。

## 可选恢复方案

最值得实现的是在用户明确重试后，只对本轮失败且属于当前构建的公共脚本和样式以原 URL 进行有限的 `cache: 'reload'` 读取。保留草稿和录音的拦截、身份及路由变化取消、同源且无凭据无跳转、禁止宽泛预载、限制文件数与总字节，再走现有导入或刷新。GET 成功后仍须让实际页面完成。宽度、浏览器、Service Worker 已控制与未控制都应单独验证。连接重新建立或发现错误本身不触发读取或刷新。

[现有 Service Worker](../../web/worker/sw.ts) 只拦截登记的公开 GET，有共享重试预算，并在原生信号离线时抑制自动重试。它覆盖能接管的页面与短时中断，长时间中断的实证仍失败。可以独立迭代明确点击后的恢复，但用户未受控制时还需同等效果。

[加载器](../../web/src/core/viewLoader.ts) 的查询参数只改入口身份，传递依赖继续请求原相对 URL。为整个依赖树建立不同查询身份可能重新实例化共享 Svelte 状态和监听，还需修改公共缓存与安全校验。原 URL 的窄范围读取已在现有交互成功，此轮未改写依赖图。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
export ASTERING_TEST_PROFILE=opt291
export RESTORE_WEBKIT_WEB="$L/pw298m-web"
export RESTORE_WEBKIT_MANIFEST_SHA256=b4393b5d5daff607b2f031bd04bc2e8538bae73f6444b4221748e7da3513b0f5
export RESTORE_WEBKIT_HTML_SHA256=1a86532f6e6deb5541a2eec0663d48763e5fe63196831f63479c8229c1f393c1
export RESTORE_WEBKIT_RUST_SHA256=73a4abe6761c089a845b3766ed613d9a0ecbcef66fad62b6f4056d07a5987f88
RESTORE_WEBKIT_MODE=baseline flock "$L/interactive.lock" tools/rewrite/lab run \
  nice -n15 python3 -Bu tools/rewrite/restore_webkit.py
RESTORE_WEBKIT_MODE=diagnostics flock "$L/interactive.lock" tools/rewrite/lab run \
  nice -n15 python3 -Bu tools/rewrite/restore_webkit.py
RESTORE_WEBKIT_MODE=reopen flock "$L/interactive.lock" tools/rewrite/lab run \
  nice -n15 python3 -Bu tools/rewrite/restore_webkit.py
```

每组都将现有按钮或链接成功恢复输入框作为通过条件；同源 HEAD、单独取回脚本和新建诊断上下文只负责查明故障阶段。
