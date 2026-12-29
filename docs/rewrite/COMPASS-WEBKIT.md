# 星图版本历史 WebKit 改变视口验收

## 复现及拆分

以隔离数据库、合成账户和 `opt304` 对照已冻结的 `pw308old` 与 `pw309touch`。两份的历史测试都在 390×844 触屏选中旧版、返回列表、浏览器后退，再变为 1440 视口并整页打开一个不存在的版本时记录 `pageerror.name === ''`。归档文章的恢复及回收站中拒绝恢复仍通过实际后端读写断言。

增加文字分类和文档时间源后，确认 WebKit 同时报告两类事件。

- 视口跨越历史页单双栏阈值时，旧文档收到浏览器可信 `error`，消息匹配 `ResizeObserver loop`，随后 Playwright 从同一错误记录了空名称。保留同一文档并在站内切换版本也可复现，此时工时徽标的 JS、CSS 和 service 分块随后加载成功。
- 快速整页导航还会取消旧文档的在途分块。Vite 对取消的 CSS 或模块发出 `vite:preloadError`，新文档随后成功加载这些分块。这个事件与先前的 ResizeObserver 通知有独立的时间点。直接用桌面视口打开新文档的对照保留了原始 `pageerror` 空数组要求。

问题出在历史页把 `clientWidth` 回写给同一个负责切换单双栏的布局节点。在浏览器交付尺寸变化时同步增删两个面板中的内容，会改变观察节点的高度并产生未交付的尺寸通知。修复保留 `clientWidth >= 760` 和首屏的可用单栏，只在下一次动画帧根据最新宽度切换布局。待处理帧与观察器在节点卸载时清除。切换时若焦点所在区域将消失，把焦点交给仍可见的对应区域标题。

初次切换延后到下一帧后，还可看到目录有时已经返回两条版本，宽屏左栏却只有标题。移动深链首屏只显示指定版本，列表查询的 `data` 尚未被可见组件读取，数据先返回时 TanStack Query 按已读取的属性通知，初次打开列表仍可能看到空快照。版本历史明确订阅列表的 `data`、`error`、`isError`，保留原访问复核、每页条数和请求地址。

快速整页导航仍是 `history-navigation` 的默认流程。另可选 `same-document`、`cold-list` 和 `desktop`，分别用于同文档往返变宽和键盘焦点、列表隐藏时先读取并在变宽后核对原两条版本、独立桌面会话。四个路径均保留严格的 `pageerror` 空数组断言。跟踪模式只输出动作、文档时间源、错误类别、公共哈希分块名和版本查询的状态、行数。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
for transition in rapid same-document cold-list desktop; do
  flock "$L/interactive.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
    tools/rewrite/compass_flow.py compass-history-sol-repaired \
    "compass-flow-history-recheck-$transition" webkit history-navigation \
    --version candidate --history-transition "$transition" --trace-history
done
```

同源对照以 `fb129f1aaad9910026f2ea19d946c2689fe66a65` 为冻结源码基线，候选只叠加 `History.svelte` 修复。另保存仅调整布局的先期包 `compass-history-sol-fixed` 与冷启动缺行证据。`opt304` SHA-256 为 `1480bd37adc66f68d9e84e96f04132cec1d342b1423de98dedc9726076cfd648`。候选 Vite 清单 SHA-256 为 `009c03d9f5f448e6e7cae9a3bf8e24e41505274363ca263e5b5d81efe1139d40`，`index.html` SHA-256 为 `8e323cb8b0b6abf98a3e40781f5988c40841ae8b7b2520f7e93234cbc8df914f`。证据与退出码位于 `$L/compass-history-sol/`。

| 对照 | 退出码及证据 |
| --- | --- |
| `pw308old` WebKit | `history-sol-c-pw308old-rapid` 与 `history-sol-c-pw308old-same-document` 为 1，均捕获 ResizeObserver 通知。`history-sol-c-pw308old-desktop` 为 0。 |
| `pw309touch` WebKit | `history-sol-c-pw309touch-rapid` 与 `history-sol-c-pw309touch-same-document` 为 1，均捕获 ResizeObserver 通知。`history-sol-c-pw309touch-desktop` 为 0。 |
| 仅延后布局切换的包 | `history-sol-d-webkit-same-document` 为 0。`history-sol-d-webkit-rapid` 与 `history-sol-d-webkit-desktop` 为 1，日志与失败图保存冷启动的目录空行。 |
| 独立冷目录验证 | `history-sol-g-fixed-cold-list` 为 1，移动首次读取返回 200、两条版本，宽屏实际显示零条。`history-sol-h-repaired-webkit-cold-list` 为 0，宽屏显示原两条版本，放宽时没有再发列表 GET。 |
| 同源快速整页导航 | `history-sol-h-control-webkit-rapid` 为 1，捕获 ResizeObserver 通知。`history-sol-h-repaired-webkit-rapid` 为 0，仍记录旧文档存在取消的工时资源，严格 `pageerror` 空数组通过。 |
| 同文档往返缩放 | `history-sol-i-webkit-same-doc` 为 0。始终保持相同文档，连续跨阈值后处于最后一次指定的双栏，浏览器 Enter、Shift+Tab 与焦点转移均通过。首次复跑的证据名超长，在浏览器启动前被 runner 拒绝，已用短名重跑。 |
| 新桌面会话 | `history-sol-h-repaired-webkit-desktop` 为 0。 |
| 历史权限和分页 | `history-sol-h-webkit-history-revocation` 与 `history-sol-h-webkit-history-pages` 均为 0。 |
| 另外两种引擎 | `history-sol-h-repaired-firefox-rapid` 为 0。Chromium 的同批双版日志中候选全流程通过，`.81` 一次动态模块加载失败后未进入恢复，合跑退出 1。同样步骤的 `.81` 单版复跑 `history-sol-i-chromium-legacy` 为 0。 |
| 构建和类型 | `build-matched`、`type-repaired` 为 0，Svelte 检查为 0 错误、0 警告。 |

桌面缺失版本时仍可从左栏打开其他版本。 [首轮布局候选空行](/opt/astering/worklogs/a3/compass-flow-history-sol-d-webkit-rapid/candidate/failure.png) · [最终候选](/opt/astering/worklogs/a3/compass-flow-history-sol-h-repaired-webkit-cold-list/candidate/1440-history-missing-revision.png)

往返缩放后焦点可见于当前版本标题。 [WebKit 双栏焦点](/opt/astering/worklogs/a3/compass-flow-history-sol-i-webkit-same-doc/candidate/1440-history-resize-focus.png)
