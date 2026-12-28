# 网盘、个人存储与材料生命周期

这轮对照 .81 和 3.0 的 E039、E066、E067、E102。浏览器测试在独立临时库运行。每个版本恢复同一个合成快照，使用不同的库、文件目录和回环端口。测试现场上传 PNG 与文本原件，真实创建项目、任务、附件、评论与引用。弱网测试将选定请求提交给对应版本的服务，再断开浏览器收到响应的连接。

## 交互整改

- 网盘的搜索结果、置顶与回收站共用上传入口。取消上传保留当前范围，收到成功回执后返回全部文件并清除筛选。选择文件时，正在等待提交的搜索词延至取消上传后应用，避免迟到的范围更新关掉上传对话框。
- 上传期间通过应用内浏览历史离开会要求确认。中断后先在网盘核对当前文件。行级回执区分已确认写入、结果未知和可重试的失败，重试只发送明确未上传的文件。批量操作、详情改动在写入阶段也会守卫应用内导航。
- 大分类索引分页展示分类。键盘关闭索引或选中分类后，焦点返回分类按钮，用户可以继续筛选。
- 个人存储的永久删除确认按单项和多项显示英文提示。窄屏将有效期和时区成组显示，确认框保留原来的复选与文字校验。
- 网盘预览和任务正文内嵌图通过同源生成 SDK 请求使用 HTTP 本地缓存。每次复用都以 `Cache-Control: private, no-cache` 与 `ETag` 重新鉴权，服务端响应以 `Authorization` 与 `Cookie` 区分身份。普通 JSON 仍使用 `no-store`。浏览器工作线程的静态白名单排除这些请求，网盘 Blob、任务会话查询与分类索引留在内存，会话切换会释放旧对象 URL。

## 复验方式

在实验环境用 [drive_flow.py](../../tools/rewrite/drive_flow.py) 和 [drive-flow.mjs](../../web/tests/drive-flow.mjs) 运行。缓存场景不拦截请求，保留 Chromium HTTP 缓存。CDP 只收集所查图片的响应状态、校验器和缓存响应头，其余场景可按断言中描述的条件注入网络错误。3.0 用页面上的“记住并切换”进入另一个合成账号，.81 使用两个合成账号正常登录获得的令牌，在同一浏览器验证切换。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/drive_flow.py \
  drive-flow-d drive-flow-cache-review chromium cache
```

| 场景 | 核验内容 |
|---|---|
| `cache` | 私人原件预览从 200 到 304、元数据 `no-store`、同一浏览器换账号后的拒绝、旧 Blob URL 释放 |
| `taskcache` | 可读成员的正文图缓存复检、撤权后同一缓存校验器被拒绝、再次进入任务时不显示材料 |
| `browser` | 320 px 视图、搜索去抖期间选文件、取消与从搜索和回收站上传、同一文档导航、中文界面、空闲无无限动画 |
| `categories` | 97 个分类、折叠与键盘返回、搜索到最后一类并显示对应文件 |
| `batch` | 两个同名原件分别回收和恢复、保留字节，61 项分页末项的结果可见，关回执后回到剩余 60 项 |
| `lifecycle` | 任务读者和原件所有者权限、从引用链接直达任务、封面与附件分别移除、正文和评论保留文字、原件可下载 |
| `storage` | 320 px 折叠清单、空格选择、确认取消和确认重置、引用阻止永久删除、逐文件核实空间、失去回执时停止后续清理 |
| `network` | 真实提交后模拟断线、批量与上传各写入一次、拒绝离开时继续展示回执、可重试的上传行只发送一次重试 |

浏览器的 HTTP 缓存使用原生 Vary 规则。同一个应用会话从网盘到存储再返回会销毁预览组件并保留当前授权，适合测量 304。完整导航后如果会话换发授权，浏览器按新的授权重新下载并验证权限。任务场景先关闭任务正文，再在同一会话重开。

实验日志和截图位于 `$ASTERING_LAB_DIR`。日志旁的 `.exit` 记录真实退出码，场景目录按版本存放截图。

| 证据 | 结果 |
|---|---|
| `drive-flow-browser-before-candidate.log`、`drive-flow-cache-before-candidate.log` | 修复前的候选回收站没有文件控件，私人图片没有发生 304 |
| `drive-flow-browser-d`、`drive-flow-categories-d` | 双版走完筛选、上传与分类。320 px 下保留清楚的操作区。候选大索引关闭后恢复入口焦点 |
| `drive-flow-cache-d`、`drive-flow-taskcache-b` | Chromium 在两版均收到私人图像 304。带旧校验器的越权请求被拒绝 |
| `drive-flow-taskcache-headed`、`drive-flow-taskcache-foreground` | Xvfb 中分别尝试自然切换标签页和取消 CDP 焦点模拟后切换。原标签页均持续报告 `visible`，未观测到真实的前后台切换 |
| `drive-flow-taskcache-visible`、`drive-flow-storage-g` | Xvfb 派发 `visibilitychange` 后，候选仍在原页面，实际服务器返回撤权状态，正文和图片消失，旧对象 URL 无法读取。最终版的 320 px 存储清理流程已复验 |
| `drive-flow-network-d`、`drive-flow-storage-d` | 已写入但回执丢失时没有自动重放。永久删除只解除确认过的无引用项，未知回执停止后续项 |
| `drive-flow-batch-review`、`drive-flow-lifecycle-f` | 双版的同名原件拥有独立文件编号。恢复、末页回执和任务材料全程通过。任务附件重复复用仍只有一条，移除后正文和评论保留文字，原件可下载 |
| `drive-flow-browser-webkit-e`、`drive-flow-browser-firefox-e`、`drive-flow-storage-webkit-e`、`drive-flow-storage-firefox-e` | 3.0 在另外两个浏览器引擎走完 320 px 网盘和存储流程，永久删除结果也保持明确 |

实验中记录到 Docker 服务创建时的 `ERR_NETWORK_CHANGED`。只有初始只读导航按日志重试。变更请求不会随导航重放。旧版的浏览器经实验回环代理访问，保存的同源测试图使用代理 URL 供浏览器显示。删除前改用服务可以按其配置识别的本地附件路径，原件与附件编号保持一致。

| 旧版矩阵 | 可复验证据 | 本轮边界 |
| --- | --- | --- |
| E039 | `drive-flow-cache-d` 双版验证网盘 304、换账号拒绝及元数据策略。任务正文用 `drive-flow-taskcache-b` 验证成员授权、304 与撤权拒绝，`drive-flow-taskcache-visible` 验证前台处理程序收到事件后清理已载入的正文图 | HTTP 缓存细节用 Chromium CDP 采集。Xvfb 的 `visibilitychange` 由测试派发，操作系统触发的切换未验证 |
| E066 | `drive-flow-browser-d`、`drive-flow-batch-review`、`drive-flow-network-d` 与 `drive-flow-categories-d` 验证上传、筛选、末页、弱网和分类。候选有另外两引擎证据 | 手机为浏览器模拟视口，物理设备和 Android WebView 未测 |
| E067 | `drive-flow-lifecycle-f`、`drive-flow-batch-review`、`drive-flow-storage-d` 验证材料复用、账号原件归属、同名原件、引用保护与回收 | 以任务材料与个人存储作为代表路径 |
| E102 | `drive-flow-lifecycle-f` 验证移除封面仍保正文图、移除附件清理正文和评论中的对应图、原件仍可下载 | 未逐项重放旧版所有附件失败与编辑器组合 |
