# 页面恢复的入口登记与响应边界

旧 Chromium `safety` 用例在冻结的 `292d115bd` 和同源码叠加手动恢复补丁的 `web-g` 上均失败。浏览器记录了正确入口的 `modulepreload` 错误、Vite 导入错误和在线状态，但 HTML 和私人缓存两个用例各只有首次 GET。原始失败为 `$L/view-recovery298-lab/safety-{base,g}-chromium.{log,exit}`。

两个冻结包都在祖先目录名为 `src` 的路径下构建。构建插件从绝对路径匹配第一段 `/src/`，把 `conversations/Conversations` 误写成 `web/src/conversations/Conversations`。自动加载器用短键查找对应入口。键不匹配时，在读取 HEAD 前即停止。历史通过的 `$L/arona-view290-safe4.log` 使用短键。对照核实 `pw298m-web` 和本地发行归档 `dist291a`、`dist297a`、`dist298a` 的登记也使用短键。

构建插件如今以 Vite 已解析的根目录下的 `src` 生成相对组件键。只登记该目录中的绝对、无查询参数的 Svelte 组件源，统一登记分隔符并保留原本的哈希文件白名单。单测覆盖另一层祖先 `src`、相邻和外部 `src`、虚拟模块及查询参数。专项驱动也读取实际 HTML 与 Vite 清单，确认两个测试入口各有唯一且精确的登记。旧两包均在启动测试服务前报告错误，见 `$L/view-retry-audit/{base,g}-preflight.log`。

## 真实浏览器证据

从 `$L/view-retry-audit/src/astering/web`（仍含 `/src/` 祖先）构建修复包。输入是 `292d115bd`、`a754542a4` 的四份恢复源码及本轮构建插件改动。测试使用相同 Rust `opt291`、独立临时库、合成账户和私有回环。每组只有一个初始文档，业务写入均为零。

| Chromium 路径 | 请求及可见结果 |
| --- | --- |
| 错误 HTML | 首个脚本 GET 重置后，对精确原址发出一次 HEAD。回环中继的实际响应为 `200 text/html`、`public, immutable`，留在局部恢复提示。总计 GET → HEAD。 |
| 私人缓存脚本 | 同样的 HEAD 收到 `200 application/javascript` 和 `private, no-store`，留在局部提示。总计 GET → HEAD。 |
| 公开脚本正对照 | 同样的 HEAD 由 Rust 返回 `200 text/javascript`、`public, max-age=31536000, immutable`。发出一次模块 GET 并显示输入框。总计 GET → HEAD → GET。 |
| CSP 和跨源跳转 | CSP 阻止时零静态 HTTP 请求。另一个隔离源只收到原模块 GET。同源 HEAD 遇到 302 后未跟随，也没有第二次模块 GET。 |
| 主动准备新标签 | 各自出现局部错误后点击原链接。产品对已报错的同一个哈希脚本发出一次无凭据验证 GET。收到错误 HTML 或私人脚本头后，Chromium 记录该正文请求中止，提示部分文件仍不可用。无新标签、无原页刷新、无模块执行。 |

所有 HEAD 及手动验证 GET 的请求头均无 Cookie、Authorization 或 Referrer。日志为 `$L/view-retry-audit/fixed-safety.{log,exit}`、`manual-safety-chromium.{log,exit}`，退出均为 0。首个重置由 Playwright 只对单请求注入，未设置全局离线、改写联网信号或替换应用界面。HEAD、手动 GET、公开脚本和跨源 302 均为回环 HTTP 响应。由于 Playwright 路由拦截会禁用 HTTP 缓存，这两组用于验证请求边界。无拦截且实际在回环中继断开连接的缓存恢复取证见 [WebKit 多资源恢复](RECOVERY-WEBKIT.md)。

Firefox 草稿组由回环中继对模型设置脚本实际返回 404。进入错误面板前有两次原始 GET；按 Enter 触发刷新保护后，请求数组和原文档数保持不变。恢复文件服务后，用原生链接在新标签打开模型设置，无 opener、无 Referrer。回到原标签后草稿逐字保留，无业务写入。首轮 `draft-firefox` 因错误假定只有一个初始 GET 而失败。修订后 `$L/view-retry-audit/draft-firefox-b.{log,exit}` 退出 0。

同一修复包用原实断网工具复验 WebKit 和 Chromium，`$L/view-retry-audit/restored-{webkit,chromium}.{log,exit}` 均退出 0。两者各通过直接进入时的手动刷新和原生新标签路径。工作台站内 Retry 在 WebKit 直接恢复，Chromium 仍需新标签解除当前文档的模块失败记忆，两组皆含启用 Service Worker 的真实控制场景。业务写入为零。未验证实体设备或整机断网。登记和加载器相关 11 项单测、Worker 类型检查通过，见 `static.log`。

## 复跑

以下保留相同版本及文件摘要；`$L/view-retry-audit/build.sh` 记录隔离构建方法，使用已有 Vite，未安装依赖。

    Vite manifest   b379b64bdbb9d2c5548a3051000b00fea3e97e136def3ab90211074be6399159
    index.html      325cae59012c350a5acce3d1f622ac7d1094b5d8a8ba6fefc8457767381af950
    Rust opt291     73a4abe6761c089a845b3766ed613d9a0ecbcef66fad62b6f4056d07a5987f88

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
export ASTERING_TEST_PROFILE=opt291 A3_WEB="$L/view-retry-audit/web-fixed" ARONA_VIEW_EXPECT=recover
for suite in safety manual-safety; do
  ENGINE=chromium ARONA_VIEW_CASE="$suite" flock "$L/interactive.lock" \
    tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/arona_view_recovery.py
done
ENGINE=firefox ARONA_VIEW_CASE=draft flock "$L/interactive.lock" \
  tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/arona_view_recovery.py
(cd web && node_modules/.bin/vitest run src/core/viewBuild.test.ts \
  src/core/viewAssets.test.ts src/core/viewLoader.test.ts && node_modules/.bin/tsc -p worker)
```
