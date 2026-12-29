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

## 产品恢复路径

手动刷新、站内重试和新标签入口复用同一组公共资源。自动的入口 HEAD 探针仍沿用原加载器，新手动正文 GET 单独要求浏览器原生失败事件。Vite 将本构建的脚本和样式登记在 HTML，复用已有入口表。浏览器记录当前路径原生发生的脚本预载或样式错误，恢复前核对完整文件名，跳过已观测到的拒绝、重定向和 CSP 阻止。用户点击后，使用无凭据、无 Referrer、禁止跳转的同源 GET，以 `cache: 'reload'` 读取原地址。每次最多 24 文件、并发 4、5 秒、8 MiB 解码字节，校验公开 immutable 响应、类型和范围。连接恢复事件不会触发请求。错误页面离开、账号会话销毁和取消都会中止请求。

刷新前保留草稿和录音检查。带未发草稿的站内「保留文字并刷新」沿用原有加密草稿交接和二次确认。普通点击新标签链接时如需读回资源，先显示恢复状态，随后由用户再按原生链接。修饰键和浏览器菜单保留原生行为，链接仍使用 `noopener noreferrer`。

站内重试优先沿用使用中的文档和原组件加载器。WebKit 已能在原文档恢复。Chromium 对某些传递依赖仍保留同文档失败结果，可明确选择原界面的新标签入口，避免重载当前工作、改写传递依赖地址或重复实例化共享的 Svelte 状态。现有 [Service Worker](../../web/worker/sw.ts) 继续负责其公共资源与短时中断的重试。本次实现与其是否已经控制页面无关。

### 正式浏览器回归

在 `292d115bd` 的独立源码快照叠加此补丁构建 `web-g`，使用相同 Rust `opt291`。测试不预热资产，只操作现有按钮和链接。各组客户请求仍保持原生联网信号，站点断开和接通仍使用独立回环中继。

| 浏览器 | 直达恢复 | 390 站内恢复（普通与 SW 控制） | 未发草稿 |
| --- | --- | --- | --- |
| WebKit | 刷新后出现输入框，共两个文档。新标签先显示准备完成，再由原生链接打开，原标签保留。 | 两组都从原 Retry 进入阿罗娜，共一个文档。SW 响应断开时的 36 条 WebKit 传输诊断单列，恢复后无脚本异常。 | 模型设置断开后校验原 Reload 在请求和刷新前保护草稿。原生新标签打开设置，回到原标签的草稿完全相同。 |
| Chromium | 两条与 WebKit 一致。 | 原 Retry 已把两依赖重新取回，底层同文档的模块失败仍保留。两组均使用实际新标签选项恢复输入框，工作台原文档与地址保留。 | 原 Reload 受保护，新标签打开模型设置，原未发文字完整保留。 |

`$L/view-recovery298-lab/product-g-webkit`、`product-g-chromium`、`draft-g-webkit`、`draft-g-chromium` 均退出 0。正式页面恢复每组读取 15 至 17 个已报错的公共文件，真实 GET 全无凭据与 Referrer。新标签无 opener 和 Referrer。全部零业务写。静态类型 0 错误、0 警告，两个定向单测文件共 9 项通过，见 `static-g`。

另外在未改动的同一源码基线和修复版上各运行旧 Chromium `safety` 用例。两次都保持 CSP 禁止时零脚本 HTTP 请求、跨源场景仅原始 GET，也都因 HTML 和私人缓存两个场景未发旧断言所需的自动 HEAD 而退出 1。两个目标均只收到首次 GET，新手动恢复没有参与。日志为 `safety-base-chromium` 和 `safety-g-chromium`。旧 WebKit 口径通常借用在线提示完成该组，实测保留原生离线信号时这两项同样只有首次 GET，见 `safety-f-webkit`。

### 复跑本补丁

以匹配的本机构建替换以下路径和摘要。参数显式绑定浏览器使用的 HTML、Vite 清单和 Rust 二进制。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
export ASTERING_TEST_PROFILE=opt291
export RESTORE_WEBKIT_WEB="$L/view-recovery298-lab/web-g"
export RESTORE_WEBKIT_MANIFEST_SHA256=cb175bf91281af45cb18000631bc61f74948fe5f183d750b813fc708529b9577
export RESTORE_WEBKIT_HTML_SHA256=45211a57c13b92ffd895812231f3d10aee18f53d918d9e57160e37794bb17798
export RESTORE_WEBKIT_RUST_SHA256=73a4abe6761c089a845b3766ed613d9a0ecbcef66fad62b6f4056d07a5987f88
for mode in product draft; do
  for engine in webkit chromium; do
    RESTORE_WEBKIT_MODE="$mode" RESTORE_WEBKIT_ENGINE="$engine" flock "$L/interactive.lock" \
      tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/restore_webkit.py
  done
done
```

### 常规首屏传输体积

同一 `292d115bd` 快照、同一 Vite 与依赖，分别用原代码和恢复补丁构建。正常初始图包含 HTML、主 JS、CSS 三个文件。gzip 合计从 163,150 B 至 166,417 B，增加 3,267 B（2.00%）。HTML gzip 从 3,514 B 至 5,411 B，新增登记含 167 个完整名称，约占 1.9 KB gzip。独立 Rust 对未压缩 HTML 的大小从 8,084 B 至 11,710 B。首次访问不发送恢复请求，登记内容只在有失败且用户主动恢复时解析。

## 复跑最初故障与方案对照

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
