# Android 单窗口内核对恢复差异

项目版本的恢复审核需要先读完整差异。旧 Android 客户端的窗口回调将同源新标签交给主 WebView，恢复审核原页会走离开文档流程。聊天可同时持有草稿。退出提醒可以让用户留在原页，但原有入口此时也无法展示差异。放行则会打开项目版本页，聊天草稿只在之前的文档内存中。

在有效桥或无桥 `wv` 下，提案内的「核对完整差异」以按钮展开现有版本详情。摘要、保留事实、分页、按类型读取保存内容及同一字段的当前与保存值都来自历史版本页共用组件和现有鉴权接口。内嵌详情使用自己的页码，仍可使用完整的会话审核。展开详情只读取，项目恢复和删除控件由独立历史页提供。正常 Android Chrome 仍可在有独立窗口的情况下并排核对。

## 隔离复跑

从 `fe6e710a4` 提取 `web`、`frontend/public`、`frontend/src/client/generated` 到私有目录。用实验机已有依赖和 `debug-build.lock` 构建基线与候选。`RUNNER` 指向候选中的 `tools/rewrite/version_webview_preview.py`，支持 320、390 与 1366。设置 `BASELINE`、`CANDIDATE` 指向所构建的私有产物，从隔离演练工具所在的工作树运行以下命令。

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
. "$L/pw-env"
export ASTERING_TEST_PROFILE=opt324
RUNNER=tools/rewrite/version_webview_preview.py
APP_SHA=7a9eb4b76b694ad66adf002bf25b0774e3baf69c89a0e422a8447592a08f04e9
export PYTHONPATH="$PWD/tools/rewrite"
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -B "$RUNNER" --app-sha256 "$APP_SHA" \
  --bundle "$BASELINE" --expected baseline --profile webview --width 390
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -B "$RUNNER" --app-sha256 "$APP_SHA" \
  --bundle "$CANDIDATE" --expected candidate --profile webview --width 390 --fail-read
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -B "$RUNNER" --app-sha256 "$APP_SHA" \
  --bundle "$CANDIDATE" --expected candidate --profile chrome --width 1366
```

脚本登录后先在真实会话编辑本地草稿，再通过会话读取响应引入待审批状态，覆盖回合变更暂时隐藏输入框的时序。夹具的项目与保存点编号、两份哈希和保留计数取自真实 Rust 响应。分页、字段对照与现有项目版本页面都真实读取 Rust 服务；候选故障分支让浏览器首次读取返回 503，再通过界面读回完整内容。浏览器测试禁止审批和业务写入。设备端窗口接管以 `.78` 的 `MainActivity.onCreateWindow` 源码为依据，在 Chromium 回环环境用点击后的同文档导航复现其主要效果。物理设备不在本轮证据范围。

## 结果

| 版本与视口 | 可复跑结果 |
| --- | --- |
| `fe6e710a4`，无桥 `wv`，390 | 第一次点击触发离开提醒，取消后仍在审批页且没有差异请求。第二次放行后在同一窗口打开版本页，真实读取差异。重新进入聊天后原草稿为空。共 3 次文档加载、2 次离开提醒。 |
| 候选，无桥 `wv`，390 | 差异首次 503。显式重试读回六页数据，跨页找到任务，展开当前与保存标题，查看保存的内容。关闭后同一草稿逐字保留。 |
| 候选，无桥 `wv`，320 | 键盘可展开、翻页和关闭，窄屏弹窗无水平溢出。恢复和删除控件不出现在嵌入区域，保留事实及左右标题可读。 |
| 候选，Android Chrome，390 和 1366 | 实际打开了独立页面，可翻页、读差异与保存内容。历史页管理员控件可见。关闭独立页面后仍可使用原提案和草稿。 |

候选每次原页只发起一次文档加载，业务写入和离开提醒均为零。`InlineDiff` 是 Vite 登记的独立动态入口，只在展开时需要。完整差异读取失败时可留在原页明确重试，现有审批仍按服务器权限与计划校验执行。

原始证据位于 `$L/version-diff-sol328.d/proof/`。对应记录为 `baseline-webview-390-f`、`final2-webview-{390,320}-g`、`final2-chrome-{390,1366}-h`，各有 `.log` 和 `.exit`。`final2.vite` 和 `final2.static` 保存构建与类型检查，后者为 0 错误、0 警告。

最终组合版 `pw332aqa` 与 `opt324` 复验 `wv332qa-webview390`、`wv332qa-webview320`、`wv332qa-chrome390`、`wv332qa-chrome1366` 均退出 0。390 单窗口首读 503，主动重试 200，逐页核对后仍处于同一个文档。命令用 `--app-sha256` 锁定本机可执行文件摘要。
