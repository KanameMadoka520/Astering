# 阿罗娜对话的补充复验

## E005、E063 文件与导出

附件入口在键盘和触屏使用同一份菜单。Enter 打开后可用方向键在本机上传与网盘之间切换，Escape 返回入口。从网盘选中的文件沿用原文件编号。卡片标明已存入网盘，临时读取失败提供原位重试，等待时保留重试按钮的焦点。只在该按钮仍聚焦时把焦点交给恢复后的预览。已丢失和无权访问的附件有各自的提示。

`arona_flow.py files` 使用 gate116 普通 Rust 二进制和独立 PostgreSQL 数据库，通过 Chromium 和 WebKit 在 1440 与 390 像素检查真实登录、键盘走过附件菜单、桌面键盘与窄屏点击选择网盘、网盘引用、其他账户拒绝、一次 503 后恢复、预览进出与原件下载。下载复用已读取的文件，网盘仍只有一份原件。ZIP 解包后检查 Markdown 链接、JSON 引用和附件字节。两种引擎都核对应用生成的打印文档。Chromium 另用 PDF 引擎输出文件，核对标题、文件名称和嵌入图片。系统打印窗口和 Android 打印宿主待真机核验。

日志位于隔离目录 `${ASTERING_LAB_DIR}/arona-files-chromium-8.log` 和 `${ASTERING_LAB_DIR}/arona-files-webkit-8.log`，同名目录保留两种尺寸的合成截图和 ZIP，Chromium 目录还有 PDF。WebKit 测试禁用 Service Worker，让合成 503 进入 Playwright 可观测的附件请求。

## E011 审核项目权限和移除栏目

在有完整项目与账号核对结果的权限提案中，可直接选择拟授予的查看、编辑或管理权限。更新前会保留原预览，批准入口等待服务器重新生成提案。栏目移除在有效预览中显示任务去向，技术字段可展开核对。

`arona_flow.py review` 使用 Chromium 在 1440 与 320 像素检查结构化预览。临时替换会话详情和审核响应，模拟重新预览失败并保留选择、手动重试取得新操作编号、只对新编号提交批准。桌面返回合成的已核验成功回执并显示项目权限链接。手机收到模拟的过期拒绝后，仍可明确拒绝提案。测试前后以真实 API 核对该会话没有被模拟操作写入。真实成员与看板权限验证仍见 [阿罗娜在看板上改任务](ASSISTANT-BOARD.md)。

浏览器日志为 `${ASTERING_LAB_DIR}/arona-review-chromium-1.log`。会话单元测试 100 项通过，日志为 `${ASTERING_LAB_DIR}/arona-flow-unit.log`。

## E009、E013、E015、E064 读回执、切换会话和手机键盘

只有窗口可见且末条正文处于前台时才发送读回执。打开对话框仍保留未读。读回执版本过期时刷新当前账户的历史与详情，暂时失败可原位重试。移动端全页对话按键盘上方的可见视口限制输入区。切换对话和浏览器返回时，各自的未发送草稿仍留在本页内存。

`arona_flow.py reading` 使用 Chromium 在 1440 与 390 像素检查真实跨账户拒绝、过期回执 409、模拟 503 后重试、浏览器返回及当前会话之外的新未读。真正的 gate116 运行因本机目标被准入规则拒绝而失败。用户切到另一个会话后，候选服务记录失败和未读，再次打开原会话并阅读才清除未读。历史夹具中的公开中间文字可见，模型的私有推理示例未渲染；旧执行轨迹的其余组合另见 [对话实现与复验](CONVERSATIONS.md)。

390 像素用例模拟键盘仅缩小可见视口的行为，布局高度 844 像素，可见高度 360 像素，顶部偏移 36 像素。正文区域仍有 172 像素，原输入节点和草稿均保留。记录见 `${ASTERING_LAB_DIR}/arona-reading-chromium-4.log` 和同名目录内的合成截图。实际手机键盘与浮窗布局依赖独立复验。

手动压缩使用本机回环目标产生真实模型准入失败，浏览器显示失败后仍保留既有摘要、回合和最新已读版本，原回复可以查看。隔离历史另含一次完成与一次失败的自动压缩记录，核对已报告用量中的零值和缺失的上下文估计分别显示为 0 和破折号。Chromium 1440 与 390 的完整日志位于 `${ASTERING_LAB_DIR}/arona-reading-chromium-6.log`。

## E006、E010 星图与笔记的实时回执

从星图或正文编辑页打开浮窗，审核后最小化，后台收到的已核验结果仍会刷新当前项目以外的工作区。较新版本不会覆盖本地编辑，页面显示草稿和服务器版本供选择。对话中的已核验笔记及星图回执显示版本和条目链接。删除笔记的回执仅显示记录编号和原版本。

`arona_flow.py receipts` 在 Chromium 1440 与 390 像素实测笔记，在 390 像素实测星图。使用合成会话、审批和 SSE 响应模拟阿罗娜工具，审批通过后由独立测试客户端经真实资源 API 保存，对照账户的写入被真实 API 拒绝。打开旧回合未触发资源重读，新回执只更新一次，整页未重载，也未请求无关任务或看板。笔记验证 503 后的未保存文本和后到修订都能比较，星图验证两个修订及保留草稿，重新开浮窗核对回执指向实际资源。日志为 `${ASTERING_LAB_DIR}/arona-receipts-chromium-3.log`，同名目录内有合成截图。回执单元测试 7 项通过，覆盖不匹配的操作编号、笔记编号、版本和星图归属。测试未执行实际模型或工具运行器。

## 复跑

在仓库根使用已启动的合成实验室、预构建 Svelte 静态文件和本机浏览器。`A3_WEB` 与 `ARONA_EVIDENCE` 均指向实验目录中的子路径，脚本只部署到随机回环端口。测试结束后回收临时数据库和文件。

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate116
source "$ASTERING_LAB_DIR/pw-env"
export A3_WEB="$ASTERING_LAB_DIR/arona-flow-build-5"
export ARONA_EVIDENCE="$ASTERING_LAB_DIR/arona-files-recheck" ENGINE=chromium
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/arona_flow.py files
```

将最后一个参数换成 `review`、`reading` 或 `receipts` 可执行对应场景。使用包含相应改动的构建，例如 `arona-flow-build-3` 对应审核，`arona-flow-build-5` 对应会话阅读、压缩与手机布局，`arona-flow-build-6` 对应笔记与星图回执。每次复跑可使用新的证据目录。
