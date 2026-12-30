# 阿罗娜隔离模型联测

实验使用普通 Rust 进程、独立临时 PostgreSQL 库和文件目录。早期场景使用 gate123，后续复验标注对应构建。合成 OpenAI Chat 服务仅在隔离网络监听。正常的私网模型路由将临时账户、模型连接、HTTPS 路径和证书绑定到该服务。工具发现、审核、调用、状态变化及 SSE 走应用原有入口。

## 审核、后台回执和未读

Chromium 390 像素从笔记打开浮窗。合成模型先调用 `find_tools`，再使用返回的 `update_note` 定义提出修改。真实审核状态出现时，笔记内容和版本仍保持原样。批准后只增加一个版本，工具返回经核验的笔记编号及版本，正文未在工具结果中回送。保持模型最终回复等待时，缩小浮窗后已能在笔记页比较到刚保存的版本。浏览器只在准备本地草稿时中断一次笔记保存请求，应用保留草稿，模型和服务端接口的审批及写入正常运行。

回到仍在工作的会话时可继续看到停止操作。另一个会话的草稿在切换与最小化后仍可继续编辑。最终回复在后台到达后，目录显示未读，真正打开并浏览回复后由服务端清除。另一合成账户访问笔记和会话被拒绝。全程无整页重载。见 `${ASTERING_LAB_DIR}/arona-live-tools-chromium-5.log` 和同名目录内三张截图。

## 删除笔记与保留未提交的文字

`arona-note-delete-base2.log` 在 gate138 与 `arona-unread-ui1` 退出 1。真实工具删除另一笔记会多读当前记录，删除当前笔记后没有保留未提交的文字。初版修复在正常到达的回执下可恢复，`arona-note-delete-race-base3.log` 进一步复现竞态。浏览器延后交付已提交的真实审批应答，正在保存的草稿先实际收到 404。审批回执随后到达时，已卸载的编辑器无法找回草稿。

`arona-note-delete-live3.log`（Chromium）和 `arona-note-delete-live4.log`（模拟触屏的 WebKit）在 gate138、`arona-note-delete-ui3` 与 390 像素上均退出 0。正常工具执行验证关闭笔记模块时既找不到删除工具、直接调用也被拒。切到明确允许删除的模板后，审批前资源仍可读取，被批准的当前记录各删除一次。删除相邻笔记时，当前笔记保持草稿且没有产生重读，整段审批未引发任务读取。另一帐号的私有笔记对模型只返回通用不可用错误。

真实保存先收到 404 时，原正文、转录和编辑操作立即隐藏。匹配的已核验删除回执到达后，正在编辑的本标签页仅显示用户未提交的标题或正文。该稿能只读查看和导出，下载字节与本地稿一致，恢复无需再次发送保存请求。干净编辑器关闭，普通 404 保持通用提示；真实退出并换号后同一个地址不显示草稿。测试仅控制网络应答交付顺序和私网合成模型，笔记 REST、审批和 SSE 均由正常服务执行。`arona-note-update-after-delete1.log` 以同构建复验真正的 `update_note`、保留草稿和回执，退出码为 0。`arona-note-delete-unit1.log` 包含 16 条通过的回执和缓存单测，`arona-note-delete-ui3-{bundle,type}.exit` 均为 0。复跑时使用 `note-delete` 套件。

## 在空目录审核并写入第一条笔记

`arona-note-create-live1.log`（Chromium 1440）和 `arona-note-create-live2.log`（模拟触屏的 WebKit 390）在 gate138 与 `arona-note-delete-ui3` 上均退出 0。开始时本帐号的网页目录和模型查询都确认为空，另一个合成帐号已有一条私有笔记。拒绝第一项真实审批后，库仍为空且未触发目录重读。批准下一项之前资源仍为空，批准后只重读一次目录，列出新笔记。浮窗已收起，此时模型尚在等待继续，整页未重载，也未读取任何任务或看板。对话回执链接到实际保存的笔记，标题和 Markdown 原文从真实接口核对。另一帐号读取该笔记被拒，其本人的目录保持原样，当前帐号重载后仍只显示写入的一条。退出码和截图与日志同名，复跑使用 `note-create` 套件。

`.81` 的 `frontend/tests/e2e/ai/arona-note-receipts.spec.ts` 验证笔记页新草稿按默认只读模式发送、禁用笔记工具，并查询真实提示词目录。候选 `arona-note-off-live2.log`（Chromium 1440）和 `arona-note-off-live3.log`（触屏 WebKit 390）在 gate138 与 `arona-runtime-timeline-ui1` 上均退出 0。两次真实 `/api/v2/ai/prompt` 查询对比明确允许笔记与关闭笔记，六个笔记工具只在允许的目录中出现。真正新开的对话使用只读模式，Rust 将缺省笔记模块归为 `off`，回合持久记录也为 `off`。隔离模型查询不到笔记工具，直接尝试列出和创建均被拒，既无审批也无写入，随后同一套件继续拒绝和批准真正的笔记创建。`.81` 请求显式发送笔记模块为 `off`，3.0 的无设置草稿依赖相同的服务端默认值。

## 手动压缩、早期分支与同回合重试

Chromium 390 像素先完成两轮普通对话。第二轮模型请求仍包含第一轮原文。启动手动压缩时，分支按钮停用，直接请求分支也由服务端返回 409。压缩保留两个原回合及原回复版本。下一次请求使用摘要，隔离模型确认早期原文此时未重发。

从首轮分支只带原来的首轮，源会话仍保留两轮历史、后续回复及摘要。另一账户发起分支被服务端拒绝。分支第一次请求收到模型的真实 HTTPS 503，点重试后继续同一回合和请求编号。隔离模型仅看到首轮及分支问题。收到开头的流式文字后，测试用浏览器模拟键盘将可见高度缩至 410 像素。后续通过 Rust SSE 显示逾 18,000 字符，能滚动至结尾，原输入节点和未发送草稿仍可用。见 `${ASTERING_LAB_DIR}/arona-live-branch-chromium-2.log` 和同名截图目录。

## 自动压缩与并行调查的执行记录

.81 的 `frontend/tests/e2e/ai/arona-timeline.spec.ts` 使用脚本切换执行快照，核对同轮压缩、两个子代理和用量的归属。`runtime-timeline` 在 gate138 使用隔离模型报告超过阈值的用量，经真实 SSE 看到自动摘要开始。摘要使用首轮已经保存的问题和回复，下一轮模型请求使用已提交摘要。展开的摘要保留原节点，能核对压缩前后用量和摘要正文。

父回合有一个项目的写入范围。隔离模型确认两个只读子代理的 HTTPS 请求同时进入服务。一项调查经真实目录发现任务读取工具，直接尝试更新任务被拒，读取获得当前任务标题，任务保持原样。另一项读到工具目录后遇到隔离服务的 503。界面保留一个已完成和一个未完成的调查，父回合随后实际收到两个结果并继续完成。总用量依次为 `4,200 / 27`、`6,306 / 132`、`8,638 / 250` 和 `9,588 / 291`，两个子代理和摘要的已结算用量各计一次。重载后两轮原始会话仍可审阅，之前的摘要、调查结论、失败详情和用量精确保留。

`arona-runtime-timeline-live5.log` 在触屏 WebKit 390 的旧构建退出 1。摘要与调查同时展开时占据同一行，点开子任务会被摘要遮挡。改用各自独立的行后，`arona-runtime-timeline-live6.log`（触屏 WebKit 390）和 `arona-runtime-timeline-live7.log`（Chromium 1440）在同版本 Rust 和 `arona-runtime-timeline-ui1` 上均退出 0。复验实际展开摘要、调查、执行记录三块，读取两项调查，重载后重新展开，均无重叠。前端构建与类型检查退出 0。此回合没有附加图片，自动压缩附件计数另验。

## 插话、回执丢失和同编号核验

Chromium 390 像素在普通服务的活动回合中连续输入两条补充。首条等待送达时，后一条在原会话内排队，切到另一个会话再返回仍保留两条。浏览器转发首条真实请求，服务端返回 201 后中断向页面交付的应答。应用通过实际会话状态确认首条后才发送后一条。真实接口接受相同编号和原内容，拒绝用同一编号替换文字。普通账户只能操作本人会话，回合结束后新指令返回 409。

释放第一段模型响应后，实际模型请求按原顺序收到两条补充，每条仅出现一次。同一回合保存两条已应用记录，另一会话的未发送草稿仍可编辑。见 `${ASTERING_LAB_DIR}/arona-live-steer-chromium-2.log` 和同名截图目录。

## 打开星图库时创建条目

Chromium 1440 和 390 像素各打开一个只含一条记录的独立星图库。隔离模型先发现 `create_compass_entry`，随后提出写入。真实审核确认空间、标题及正文一致，批准前库里仍只有一条。批准后收起浮窗时模型仍在等待，原资料库计数已变成二，新增条目出现，原条目节点仍在。未发生页面重载或额外任务、项目视图请求。真实回执指向新增条目，另一合成账户访问私有空间和新增条目均被拒绝。见 `${ASTERING_LAB_DIR}/arona-live-compass-chromium-1.log` 和同名目录内的两张截图。

`arona-legacy-compass2.log` 和 `.exit` 在隔离 .81、Chromium 1440 和 390 像素重演旧 `arona-compass-receipts.spec.ts` 的编辑器流程，退出码为 0。对话回执由同源夹具提供，夹具先通过真正的资源接口更新条目。界面收到回执后真实读取新修订、保留草稿，再点保存得到真实 409。数据库仍保存远端新版本。

`arona-compass-edit-live4.log`（Chromium 1440）和 `arona-compass-edit-live3.log`（中文 WebKit 390，模拟触屏）在 gate138 验证正常工具链，退出码为 0。明确选择只读模板后，模型发现读取工具并拿到本条目的真实版本，尝试读取另一帐号的私有条目被拒。更新工具不可见且直接调用也被拒。切换写入模板后，模型仍不能修改另一帐号的条目。审核批准后，真实回执在浮窗隐藏、模型仍运行时使编辑器显示本地稿与新修订。保留草稿后，另一客户端保存下一版本，原浏览器尝试保存得到真实 409，再次保留原稿供比较。只批准了一次工具操作。工具回执链接到具体条目，全程没有重载整页或重读任务和看板。服务端、工具和事件流均实际运行，模型端为隔离的私网 TLS 替身。

在 gate126 的另一个回合中，浏览器中断第一条插话的实际传输，第二条继续排队。通过真实停止结束回合后，模拟一次回执查询故障。界面保留两条未确认消息。核对恢复后，“取回草稿”只将所选一条复制到输入框并聚焦。另一条仍在待处理队列。两条都未写入浏览器 Web Storage，整页重载后均不恢复，也未向服务器重送。见 `${ASTERING_LAB_DIR}/arona-live-steer-recover-chromium-1.log` 和同名截图目录。

## 打开看板时新建、完成及排序任务

Chromium 1440 像素在普通 gate123 服务上打开两页共 30 项。正常审核写入使用 `create_task`，批准前仍为 30 项，批准后原栏目显示 31 项，真实排序接口中新增编号只出现一次。一次看板刷新和一次已加载分页刷新完成同步。随后批准 `update_task` 的完成操作，任务从原栏目移到完成列，后端 `done` 为真，原栏目节点和浏览器文档保留。见 `${ASTERING_LAB_DIR}/arona-live-tasks-chromium-2.log` 及两张截图。

gate126 的加测在已打开的待办列表完成另一任务，目标消失，其他任务仍可选，同时只产生一次任务列表重读。随后打开任务详情，批准真实 `delete_task`，详情清除且原地址仍可返回看板。只有当前页面收到相同任务与项目的已核验工具回执，并且任务读取确实返回 404 时，才显示已删除。切到其他任务、普通 404、另一个账户的私有任务 403 均不显示已删除。见 `${ASTERING_LAB_DIR}/arona-live-tasks-chromium-4.log` 和同名截图目录。

排序场景用 60 项，提前加载前两页并在列内向下滚动。隔离模型用真实 `list_view_tasks` 读取当前顺序及版本，再提出将第三页最后一项移到列首。旧 gate123 原本会在审核前返回 `INVALID_TOOL_ARGUMENTS`，见 `${ASTERING_LAB_DIR}/arona-live-board-chromium-2.log`。修复后的普通 gate126 允许审核批准，原列及滚动容器保留，仍加载 50 项，只刷新打开列的第二页。新顺序和回执链接均回读，列表视图独立顺序不变。重载后从保存的新顺序重新显示首批 25 项。见 `${ASTERING_LAB_DIR}/arona-live-board-chromium-3.log` 及同名目录内的截图。该场景复跑时把 `ASTERING_TEST_PROFILE` 改为 `gate126` 或更新候选。

## 审核删除栏目并保留期间新增的任务

.81 的 `frontend/tests/e2e/ai/arona-review.spec.ts:242` 为栏目删除预览提供脚本数据，检查任务去向、原始参数和审核操作。候选在普通 gate196 上复用真实看板和审批接口。隔离 TLS 模型发现并调用实际的 `delete_bucket`。首次拒绝后，来源栏目和原任务保留。第二次审核显示两个任务，另一合成账号无法批准。审批期间有第三个任务经实际接口进入同一栏目。用旧预览批准会收到新操作编号和三个任务的预览，此时尚未删除栏目。

确认新预览后，界面在同一浏览器文档收到真实 SSE 并移除来源列。目标列保留原节点，三个任务保留原编号、标题和完成状态，目标列原有的任务也保留。隔离模型收到确认为三个移入、零个删除的回执，测试随后才允许模型结束回复。重载后仍是新栏目顺序。日志为 `arona-column-delete-base1.log`（Chromium 1440）和 `arona-column-delete-live-webkit1.log`（模拟触屏 WebKit 320），对应退出码均为 0。复跑使用 `column-delete` 套件。

## 审核项目共享权限

.81 的 `frontend/tests/e2e/ai/arona-review.spec.ts` 用脚本验证共享预览由只读改为编辑、生成新操作 ID、范围包含子项目。Gate138 的 Chromium 1440 与模拟触屏 WebKit 320 使用实际项目、独立账号、普通 Rust SSE 和隔离 TLS 模型验证同一操作。预览显示受影响的两个子项目。改动预览之前不可批准，更新后旧 ID 返回 409，第三方账号也无法批准。拒绝后父项目和两个子项目仍不可见。另一个真正批准的对话只写入修订后的编辑权限，一个子项目内可实际新建任务。回执可进入项目共享设置。

在同一浏览器退出并换号时，待审对话返回 403/404，也看不到私有预览。重新登录原账号可以复读同一个待审操作。另一次请求中，项目所有者在合成模型找到写工具后、调用前撤回操作者权限，后续写入返回权限拒绝且不进入审核，拟添加的账号仍不可访问。日志为 `arona-project-grant-live4.log`、`arona-project-grant-live7.out`，各自退出码为 0。WebKit 的早期两次失败记录了窄屏测试从对话直接找账号菜单的错误，最终从站点主页进入真实账号菜单。

## 插话送达、断流与停止

.81 的 `frontend/tests/e2e/tcy/arona-steering.spec.ts` 验证已确认的指令在刷新前后保留、输入法组合 Enter 不提交、浏览器在美西时区时仍显示 GMT+8，移动端停止能中止模型并保留下一个未发草稿。3.0 继续把未经确认的指令留在当前文档内存，刷新后的交付记录来自服务端。

早期候选 WebKit 390 在刷新运行中的对话时，旧文档把浏览器关闭 SSE 当成普通断流，随即发起详情读取并被浏览器拦截。见 `arona-steer-durable-live7.log`。之后只安排在重连接阶段确认服务端状态，但有效事件恢复后仍显示重连提示。Chromium 与 WebKit 均复现，见 `arona-steer-durable-live{9,10}.log`。

`arona-steer-durable-live{11,12}.log` 在 Chromium 1440 与模拟触屏 WebKit 390 使用 gate138 和同一私网 TLS 模型。合成中介丢一次写回执后，服务端真实接受两条指令。201 回执标明 `no-store`，相同请求幂等，另一账号被拒。观察标签第一次接收空事件流后只复查一次真实详情，重连收到有效事件即收起提示，模型仍在运行。待纳入和已纳入各在同账户另一标签硬重载一次，保留顺序、原 UTC 瞬间和固定 GMT+8 文本。两条指令各入模一次，邻会话草稿独立，IME Enter 未发送。

`arona-steer-stop-live{3,4}.log` 在 390 窄屏执行真实停止。已送达指令仍有回执，后来的未发草稿保留，隔离 TLS 模型收到连接关闭，未消耗待纳入指令。剩下的两个未确认项只能在安全核对后手动取回。取消刷新保留当前输入，确认刷新清空未确认项，无重复请求、无本地正文。

## 并行对话和压缩期间的草稿

.81 的 `frontend/tests/e2e/ai/arona-live-receipts.spec.ts` 用独立脚本回合验证压缩中的对话可以编辑，另一个对话可以发送。Gate138 的 `arona-parallel-compact-base1.log` 使用普通 Rust 服务重现新版差异。A 的真实压缩仍在运行，B 可以流式回复，但返回 A 时输入框缺失。

修正后，`arona-parallel-compact-live1.log`（英文 Chromium 1440）和 `arona-parallel-compact-live2.log`（中文 WebKit 390，模拟触屏）验证 A 在压缩前后保留同一个输入节点，返回时保留原草稿，可继续编辑。压缩中发送按钮不可用，键盘发送也没有消息请求，仍能停止压缩。B 在真实 SSE 中持续运行并保留自己的草稿。压缩完成后 A 明确点击发送才提交一条，并实际使用压缩摘要。历史原消息保留，两个对话的结果仍各自独立，切换无需重载。模型和压缩输出均来自私网合成 TLS 服务。

## 摘要到达模型输出上限

.81 的 `frontend/tests/e2e/onboarding/assistant-chat.spec.ts:344` 将带输出上限、批次、尝试和用量的记录写入夹具，再检查重载后的摘要失败提示、诊断和显式重试。3.0 的 `arona-compact-diagnostic-base1.log` 使用 gate138 和普通私网 TLS 模型，两次真正返回 `length`。会话接口已经保存 `OUTPUT_LIMIT`，但输入区没有失败状态，收到的用量也没有保留。

候选在输入区显示终止原因、批次、尝试、输入与输出用量，以及当前可执行的摘要重试。一步响应只报告输入时，诊断保留真实输入并省略输出；显示总数时标明部分汇总。显式上报的零仍是零。摘要失败后冷重载保留诊断，用户可在原输入区保留下一条未发稿并手动重试。可下载 JSON 仅含安全元数据，不含原消息、地址或断掉的摘要片段。成功后仍是原两个历史回合，下一条消息才使用新摘要。

Gate196 的 `arona-compact-diagnostic-live4.log`（模拟触屏 WebKit 320）与 `arona-compact-diagnostic-live5.log`（Chromium 1440）均退出 0。两次上限失败中分别验证部分汇总及两轮完全不报用量的提示。重试和独立分支的模型 503 恢复也通过。浏览器使用 OpenAI Chat 兼容私网模型。其他协议由隔离 HTTP 协议测试覆盖，包括 Responses 的 `max_output_tokens`、Anthropic 的 `max_tokens` 和 Gemini 的 `MAX_TOKENS`。旧记录仍可读取原用量。复跑浏览器把套件设为 `branch-diagnostics`，使用 Gate196 或更新候选。

## 从全页离开后继续更新原看板

`arona-board-background-live{3,4}.log` 在 Chromium 和 WebKit 的 1440 桌面复验普通 Rust 服务。操作从站点导航进入阿罗娜全页并选中会话，发送后沿浏览器历史回到普通看板，整次操作未打开浮窗。隔离 TLS 模型等看板恢复后才申请真实 `update_task`，只改授权项目里的目标任务。原卡片更新标题时最终答复仍未结束，栏目节点继续使用，看板只读一次首屏集合。看板上的会话历史目录读取为零，无整页导航，最终结束后真实 SSE 连接也结束。.81 原浏览器用例以任务 API 写入和脚本对话事件验证同一联动。

## 从筛选后的列表主动查看手动顺序

.81 的 `frontend/tests/e2e/ai/arona-task-order.spec.ts` 使用 `sort=title:asc&s=Task&page=2`，检查收到手动排序回执后仍停在标题顺序第二页，用户点击链接后保留搜索并回到第一页。旧版该用例使用真实排序接口及脚本对话回执。

`arona-list-order-base3.log` 在 gate196、Chromium 与 `arona-unread-race-ui1-web` 退出 1。真实拒绝不改顺序，随后批准只移动目标列表中一项，标题顺序第二页仍保留。点击回执后，3.0 会丢掉旧链接的 `s` 搜索和当前高级筛选表达式。

`arona-list-order-live1.log`（Chromium 1440）和 `arona-list-order-live2.log`（模拟触屏 WebKit 390）用 gate196 与 `arona-list-order-ui1-web` 退出 0。62 个可排序项中，实际拒绝保留完整版本与顺序，实际批准使第 60 个符合筛选的任务移到第一，另一个看板视图维持原顺序。用户沿回执显式切换后，保留原搜索词、待办状态和优先级表达式，第一页出现正确的手动顺序。切换复用原列表节点，冷重载后仍按相同筛选显示。浏览器只访问回环站点，读取、审批、回执和 SSE 使用 Rust 服务，模型使用隔离 TLS 替身。可用 `tools/rewrite/arona_live.py list-order` 复跑。

在 gate224 扩展同项目跨视图流程。先在筛选后的列表第二页请求排序，再在审批前切换到该项目的表格。真实审批成功后，列表排序回执出现，表格维持当前页面，且没有再次请求表格任务。此时回执直接指向列表的手动顺序。显式回到列表恢复标题顺序、第二页、搜索词、状态和筛选表达式；点击回执后才切到手动顺序第一页。正常重载仍显示正确位置，独立看板的顺序保留。

`${ASTERING_LAB_DIR}/arona-list-scoped-base2.log` 记录旧候选重复请求表格一次，退出 1。`arona-list-scoped-live4`（Chromium 1440）和 `arona-list-scoped-live5`（触屏 WebKit 390）通过。`arona-list-scoped-live3`（WebKit 390）复跑未切换视图的原列表流程，`arona-list-scoped-board1`（中文 WebKit 390）复跑看板两页与滚动保留，均退出 0。整站 `arona-list-scoped-ui1-{bundle,type}` 和 22 项 `arona-list-scoped-unit` 亦退出 0。浏览器使用真实 Rust 审批、SSE、任务和排序接口，模型由隔离 TLS 替身提供。同文档复跑设置 `ARONA_LIST_ORDER_SCOPED=1` 后运行 `tools/rewrite/arona_live.py list-order`。

## 审核项目背景图片

Chromium 1440 和 320 像素各用正常上传入口把合成 PNG 发送到独立会话。隔离模型读取实际附件来源，真实审核显示本地 JPEG 缩略图、原尺寸与项目可见性。批准前项目背景仍为空，页面没有写入回执。桌面批准后回执链接指向对应的网盘原件和项目背景设置，项目背景接口和网盘下载取得的字节均与上传一致。窄屏拒绝后项目背景仍为空，不出现网盘写入回执。另一个账户访问私有项目背景、会话附件和已批准的网盘文件都被拒绝。见 `${ASTERING_LAB_DIR}/arona-live-background-chromium-3.log` 和同名目录内的四张截图。

.81 的 `frontend/tests/e2e/ai/arona-review.spec.ts` 对普通网页图片使用合成审批快照。Gate138 的 `arona-web-background-live{3,4}.log` 用 Chromium 和 WebKit 复验同样的界面：1440 核对本地 JPEG、来源域名、原尺寸、批准前无回执及批准后的两个链接，320 还检查伪装成预览的远端地址不会加载、拒绝后无回执。浏览器内的审批快照与回执由脚本提供，真实项目和网盘均保持为空。相同两轮在普通 Rust 服务另用隔离 TLS 模型确认，即便模型配置可搜索，回环链接也不会进入候选列表，尝试写入无来源 ID 得到 `RESOURCE_UNAVAILABLE`。真实 SSE 正常完成，没有审批、背景或网盘写入。网页图片下载未接入实验室的模型专用地址，复验没有发公网请求。

### 两条插话失败后按原编号逐条重试

`$L/arona-steer-retry-live2.{log,exit}`（Chromium 390）与 `live3`（WebKit 320）在 `pw213` 和 gate196 上均退出 0。模拟中介分别在两条文本的首次请求进入 Rust 之前中断。第一条未得到确认时，后到的插话仍排队，新草稿可继续编辑。显式重试第一条后，才尝试第二条。再次失败后手动重试第二条。两次重试均复用原回合编号、原请求编号和原正文。真实服务端各确认一次，隔离 TLS 模型按原顺序收到两条，保留后写的未发稿。浏览器 Web Storage 中没有三份正文。

对应 `.81` 的 `arona-steering.spec.ts:247`。旧版在重载后还能恢复尚未确认的正文。3.0 默认将其留在当前文档并在刷新前提示，允许留在页面内重试。独立的停止后取回和跨标签已确认记录复验见上文。首轮 `live1` 退出 1，测试误把所属回合编号当成单条服务端回执字段。修正后分别核对请求中的回合编号和实际回合中的回执。

### E135 退出登录时已有确认回执迟到

真实服务已接收两条插话，其中第二条返回 201，浏览器测试暂缓把该响应交给原页面。第三条只在本机队列，之后继续另写一份草稿。用户不重载页面，经网盘退出并换另一账号。旧凭据访问返回 401，另一账号不能读取原对话或提交插话。释放迟到的确认响应后，第二账号的历史、草稿和回执视图保持自己的内容。核查原回合已因原登录结束而中断。

回到原账号后只显示两条已确认插话。明确重试后继续同一个回合，两条指令按顺序且各一次到达隔离模型，原本机未确认指令和两个账号的未发稿不跨登录恢复。浏览器 Web Storage 中没有这些本机内容。`${ASTERING_LAB_DIR}/arona-steer-identity-live7`（Chromium 1440）和 `arona-steer-identity-live8`（触屏 WebKit 320）均退出 0。使用 gate224、真实登录、退出、SSE、插话和重试接口，模型由私网 TLS 替身提供。复跑入口为 `tools/rewrite/arona_live.py steer-identity`。

## 后台自动化遵守保存的写入范围

Chromium 1440 像素在自动化页点击立即运行，确认服务端已开始后离开页面。释放隔离模型后，正常 Rust 作业执行通过真实工具发现与 `create_task`，只在已保存范围的项目创建一个任务。回看运行历史可跳到实际会话，任务编号与同一工具回执一致。另一次运行以相同的写入配置尝试另一个本人可管理的项目，工具返回 `TOOL_PERMISSION_DENIED`，没有增加任务。另一合成账户也无法查看自动化。此场景使用手动触发真正的后台作业。到期调度和重复触发独立见 [自动化契约](AUTOMATION-CHECKS.md)。日志为 `${ASTERING_LAB_DIR}/arona-live-automation-chromium-1.log`，同名目录内有运行状态和执行回执截图。

gate126 的同一流程在自动化详情可操作后立即点击运行。真实服务已接受请求，但第一个或第二个运行可能在模型收到任何请求前结束。已观察到 `interrupted`（分配了会话，尚未保存回合）和 `failed`（回合错误为 `CONNECTION_UNAVAILABLE`）。前者出现在自动化列表、详情和两种回执读取重叠时，也可在从自动化回执进入会话、再打开另一计划时复现。仅在实验对照中等待页面正在发出的读取结束后点击，两个运行均完成。纯 API 依次运行两个计划也通过。浏览器记录为 `${ASTERING_LAB_DIR}/arona-live-126-automation-pressure{2,4}.log`、`${ASTERING_LAB_DIR}/arona-live-126-automation-diagnostic.log` 和 `${ASTERING_LAB_DIR}/arona-automation-settle4.log`，纯 API 对照为 `${ASTERING_LAB_DIR}/arona-automation-api2-both.log`。

普通 gate127 修复后沿用相同的前端构建，连续三次在详情可操作时立即点击，每次建立独立数据库。六次点击均观察到四个自动化读取重叠。每次授权运行离开页面后恰好创建一个任务，另一运行保存 `TOOL_PERMISSION_DENIED` 回执，范围外项目仍为空。三次模型调用记录均完整。见 `${ASTERING_LAB_DIR}/arona-live-127-automation-three.log` 及 `arona-live-127-automation-chromium-{1,2,3}.log`。复跑此压力场景使用 gate127 或更新候选。

## 首次访问首页后的窄屏发送

`${ASTERING_LAB_DIR}/arona-first-visit-live2.{log,exit}`（Chromium 320）和 `live3`（WebKit 390）均退出 0。使用 `pw213`、gate196、独立新账户和隔离 TLS 模型。首页正常显示安装帮助。经移动站点菜单进入阿罗娜，无整页导航，安装提示也不占用输入区。触屏输入时 Enter 新增一行，Ctrl+Enter 恰好提交一次，真实服务端保存首轮用户消息和完成回合。截图在日志同名目录。

对应 `.81` 的 `assistant-chat.spec.ts:376`。旧断言缩窄桌面浏览器，按 Enter 即发出。首轮 `arona-first-visit-live1` 退出 1，实际触屏模式保留了换行。复验断言同时验证了换行和键盘提交。浏览器未触发系统安装窗口。使用 `first-visit` 复跑。

## 复跑

使用实验室里包含对话改动的预构建 Svelte 文件。脚本自行建立并清理数据库、文件和隔离服务，浏览器只访问回环站点。

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate123
source "$ASTERING_LAB_DIR/pw-env"
export A3_WEB="$ASTERING_LAB_DIR/pw120-web"
export ARONA_EVIDENCE="$ASTERING_LAB_DIR/arona-live-recheck" ENGINE=chromium
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py tools
```

将 `tools` 换为 `branch` 可复跑手动压缩、分支与长回复。使用 gate138 与 `runtime-timeline` 复跑自动压缩、并行调查以及用量归档。使用 `steer` 可复跑插话，`steer-recover` 可复跑停止后取回草稿，`compass` 可复跑星图库，`background` 可复跑项目背景审批，`automation` 可复跑后台写工具。`tasks` 可复跑看板新增、完成及详情删除，`board` 可复跑看板排序，`board-background` 可复跑全页离开后的后台改名。`tasks` 须使用包含已核验删除提示的前端构建。使用 gate138 与 `compass-edit` 复跑星图编辑。该套件的 `ENGINE=webkit` 走中文触屏窄屏。使用 gate138 与 `web-background` 复跑网页来源审批界面和真实来源拒绝，使用 `project-grant` 复跑项目共享权限审核。用 `parallel-compact` 复跑会话并发压缩和草稿编辑，Chromium 走英文桌面，WebKit 走中文触屏窄屏。旧版对照使用 `tools/rewrite/lab run python3 -Bu tools/rewrite/arona_legacy.py arona-legacy-compass-recheck compass-edit`。

## E013 任务图片审批与原件保留

`arona-task-images245h` 在英文 Chromium 1440 和 390 以候选网页 `arona-speech-diagnostic245b-web` 和 Rust `gate245` 复验 `arona-timeline.spec.ts:113`。合成私网模型实际读取任务布局和已发送图片，轮流提议插入、移除、再次移除。写入在批准前未发生，拒绝时保持任务正文，批准后只移除正文内引用。两种宽度都从可信回执打开任务并看到图片，随后返回同一对话。第二个真实隔离账号只有获得项目读取权限后才可读取任务附件，会话和网盘原件始终私有。取消删除保留回执，确认删除只能清掉本会话及聊天内文件，任务附件和网盘文件的字节仍一致。撤销项目权限后观察者再次无法打开附件。

浏览器的输入法组合 Enter 不触发发送。390 像素页面从网盘同时选择两张图。两次真实写入完成后，测试延迟第二项确认响应，在网盘模态框里使用浏览器后退，再前进并继续编辑。两个草稿各自保留，图片仅存在于原目标会话。期望失败和错误 ID 回执不会产生链接，另见受控浏览器夹具 `arona-timeline-chromium-3`。

用 `tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py task-images` 复跑。日志为 `arona-task-images245h.log`，退出码为 0。

## .81 浏览器用例覆盖核对

对照 `frontend/tests/e2e` 中 18 个阿罗娜相关用例文件。下表的新专项日志位于 `${ASTERING_LAB_DIR}`。历史浏览器日志在 `server/target`。受控模型验证普通服务的集成。由浏览器替换执行回执的流程只验证界面和真实资源接口的联动。

| 编号 | 已有实测 | 待复验或现有差异 |
| --- | --- | --- |
| E005 | 三引擎 `conversations-browser-*-upload{3,4}.log` 验证批量图片只问一次格式、拖贴、单文件失败重传。Chromium 与 WebKit `arona-files-*-8.log` 验证键盘入口、网盘引用、图片预览失败恢复与原件字节。 | 两组使用不同候选构建。当前普通进程未串行重演批量上传和键盘网盘引用的全部组合。 |
| E006 | `arona-live-compass-chromium-1.log` 在 1440 和 390 以普通 Rust 服务审核并新建条目。`arona-compass-edit-live{3,4}.log` 在中文 390 和 1440 验证真实审批、后台修订回执和浏览器 409。`arona-legacy-compass2.log` 在 .81 Chromium 1440 和 390 验证回执刷新和真实 409。 | .81 的对话回执为夹具。新版使用私网隔离模型、真实服务端工具与回执。 |
| E007 | `conversations-browser-chromium-dock6.log`、`firefox-dock5.log`、`webkit-dock4.log` 验证桌面键盘移动、调整大小、取消与复位，320 验证浮窗限制、最小化后草稿、单 SSE。 | 390 触屏滚动和刷新后恢复几何的旧组合未在当前构建复跑。 |
| E008 | [看板联测](ASSISTANT-BOARD.md) 中应用级改名经实际工具执行，保留看板栏目节点。`arona-board-chromium-2.log` 验证从全页返回看板后卡片只出现一次。`arona-live-tasks-chromium-4.log` 验证新增后双分页局部刷新、完成后移到完成列及离开待办列表、打开详情时删除和普通 403/404 保持通用提示。`arona-parallel-live{3,4}.log` 在 Chromium 1440、触屏 WebKit 390 同时运行两个真正的服务端回合，A 拒绝跨项目写入并完成范围内改名与完成，B 正在流式回复且有独立草稿。返回 B 的同名任务，A 后台写入及重新查看两份历史后，B 的任务详情和看板零重读，原详情节点、草稿和两份结果仍独立。 `arona-parallel-compact-live{1,2}.log` 验证 A 真实压缩时保留并继续编辑草稿，键盘不会发请求，B 同时产生回复，A 压缩完成后原输入节点提交并使用自己的摘要。`arona-task-completion-reads{3,4}.log` 在 Chromium 和 WebKit 的 1440 桌面各核对新增和完成都只读一次栏目首屏集合及一次已加载的第二页。真正完成的旧对话包含新增、完成及删除回执，在另存任务编辑后冷开该历史，任务、项目和标签零重读，新编辑和原详情节点保留。`arona-board-background-live{3,4}.log` 验证从全页返回原项目且从未打开浮窗，真实后台改名在最终答复前已经显示，只读取一次首屏集合，零历史目录请求。 | .81 的并行会话与回执原用例使用夹具。新版 Gate138 行为使用私网隔离模型、真实 SSE 和任务 API。 |
| E009 | `arona-reading-chromium-6.log`、`arona-review-chromium-1.log`、`arona-live-branch-chromium-2.log` 验证 320/390 窄屏审核、模拟键盘仅缩小可见视口、长流式正文、输入节点和草稿。双版手机站点菜单、真实双会话链接及 Back/Forward、候选选区与滚动和同页换号见 [站点导航](ARONA-NAVIGATION.md)。768 横屏对话框及未读边界见 [横屏复验](ARONA-LANDSCAPE.md)。 | 实体软键盘、系统输入法及与站点弹窗连续执行的设备验证仍需复验。 |
| E010 | `arona-note-off-live{2,3}.log` 核对新草稿真实只读、笔记默认关闭、提示词目录排除六个笔记工具、直接读写被拒，随后实际拒绝与批准 `create_note`，空库实时出一条，未重载。`arona-note-update-after-delete1.log` 真实执行 `update_note` 并保护草稿。`arona-note-delete-live{3,4}.log` 两引擎真实执行 `delete_note`，验证禁用工具、审核、干净与有未提交文字的编辑器、延迟回执、邻笔记及换号。 | 旧版浏览器原用例的模型审批为夹具。新版验收使用真实工具及隔离的私网 TLS 模型。 |
| E011 | `arona-column-delete-base1.log`、`arona-column-delete-live-webkit1.log` 验证实际拒绝、另一账号批准被拒、预览期间新增任务触发重新审批，以及批准后保留并移动全部任务。`arona-live-background-chromium-3.log` 验证实际附件在 1440 审批写入并核对网盘字节，320 拒绝后背景仍为空。`arona-web-background-live{3,4}.log` 验证 Chromium/WebKit 1440/320 的网页图片快照、来源域名、批准或拒绝及零外部请求，并在普通模型链路真实拒绝回环来源和未知来源 ID。`arona-project-grant-live4.log`、`arona-project-grant-live7.out` 验证真实项目权限预览修订、旧 ID 拒绝、同页换号和登录回来、批准后继承及运行中撤权拦截。 | 普通网页成功取回由 Rust 应用级网络替身覆盖。隔离浏览器中的实际图片写入使用上传原件。 |
| E012 | `arona-board-chromium-2.log` 在 1440/390 确认标题排序不跳变，点手动顺序后保留搜索词，并核对真实排序旧版本 409。`arona-board-narrow-live1.log`（中文 WebKit 390，模拟触屏）和 `arona-board-narrow-live2.log`（Chromium 1440）通过 gate138 真审批，60 项末项移到首位，保留原栏目、两页和滚动位置，只读取目标栏第二页一次，重载仍用新顺序且独立列表顺序不变。 | 旧版浏览器的排序写入走真实资源接口，对话回执为夹具。新版两宽使用普通服务真实工具和私网合成模型。 |
| E013 | `arona-task-images245h.log` 验证两宽真实任务图片审批、受权回执、撤权、删除会话及原件保留。`arona-timeline-chromium-3.log` 验证图片回执正反例、活动与最终外链、浮窗站内跳转及真实删除后原件保留。`conversations-tape-{chromium,webkit}-new2.log` 验证长回复节点、选区和横滚。`arona-runtime-timeline-live{6,7}.log` 验证真实自动压缩、只读并行调查、失败回执、用量各计一次和重载留存，同时展开的详情无遮挡。 | 自动压缩的图片引用计数另验。新版呈现常规资料来源链接。提供方搜索卡片的原始 SVG、HTML 与私有推理保持不可见。 |
| E014 | `arona-legacy-ui2.log` 在 .81 保存并重开三个独立工具模块的选择。`arona-profiles-chromium-1.log` 在 1440/390 验证新版读取相应目录及实际发出的请求。`arona-live-tools-chromium-5.log` 在仅授权笔记时真正写入一条修订。`arona-compass-edit-live{3,4}.log` 在中文 390 和 1440 验证星图只读、只读情况下拒绝直接写入、切到写入模板并经过审核，以及对另一帐号私有记录的读写拒绝。 | 其他目录权限的普通模型调用没有逐一组合。 |
| E015 | `arona-legacy-unread1.log` 实测 .81 的后台未读与持久回执。`arona-reading-chromium-6.log` 在 1440/390 实测后台未读、过期回执 409、一次回执故障后恢复。`arona-live-tools-chromium-5.log` 在 390 确认正常回复后台到达、返回后阅读才清除。Chromium 与 WebKit 也复验了弹窗遮挡及另一标签已读后的历史角标。 | .81 切回原标签时角标保持未读，重载后更新。双版可见性由测试驱动。见 [横屏、未读与遮挡](ARONA-LANDSCAPE.md)。 |
| E016 | `conversations-browser-chromium-speech-review2.log`、`conversations-browser-webkit-switch9.log` 与 [语音复验](VOICE.md) 含合成录音、实际 AudioWorklet、套接字、草稿、后台释放及换号组合。 | .81 的手势取消、权限拒绝、自动清理与编辑竞争、朗读和蓝牙设备组合未逐项重演。当前未测实体设备与真实模型。 |
| E063 | `arona-files-{chromium,webkit}-8.log` 核对实际网盘引用、ZIP 原字节和打印文档。Chromium 生成实际 PDF 并检查嵌入图片。`arona-timeline-chromium-3.log` 进一步验证删除会话后原件保留。 | WebKit 验到应用打印文档，系统打印窗口和 Android 打印宿主另需设备验证。 |
| E064 | `arona-live-branch-chromium-2.log` 核对真正的摘要、分支、模型 503 同回合重试和长答。`arona-reading-chromium-6.log` 验证摘要失败保存历史。[规模检查](CONVERSATION-SCALE.md) 审核深历史和窗口尺寸。 | 创建中的二次输入、代理返回 HTML、旧移动初访、按键逐项管理及完整权限组合仍缺同一候选的回归矩阵。历史私有推理保持不公开。 |
| E065 | `arona-profiles-chromium-1.log` 核对默认项、设置 503、新旧版本竞争和同名精确目标。`conversations-browser-{chromium-display1,webkit-display2}.log` 验证设备外观偏好更新与恢复。`arona-scope-ui3.log` 验证无人值守显式保存后只在授权项目写入。`arona-segment-profile-live{1,2}.log` 验证保存与重开并行、暂停及三轮预算，两个实际调查在一段内完成，重载后明确继续相同回合且不重跑。 | .81 的真实页面复验保存、重开及删除模板。候选进一步用普通 Rust 与私网模型复验实际执行，见 [权限与分段](ARONA-SCOPE.md)。 |
| E134 | `arona-profiles-chromium-1.log` 在两个宽度用实际服务与原编号更新同名模板，重载后读到保存值，拒绝旧版本覆盖。 | .81 设置页入口由共享设置专项维护。此证据从对话入口发起编辑。 |
| E135 | `arona-steering-chromium-4.log` 验证双故障的同 ID 重试及浏览器内存政策。`arona-steer-durable-live{11,12}.log` 验证真实服务端插话回执重载、流恢复、IME、缓存和 GMT+8。`arona-steer-stop-live{3,4}.log` 验证已确认指令和新草稿在停止后保留、上游关闭，以及未确认指令核对失败时保留和手动取回。 | .81 两条未送达指令在整页重载后仍可继续重试。3.0 保持只在本页内存存放未确认项，重载仅恢复服务端已接收记录。 |
| E136 | [自动化契约](AUTOMATION-CHECKS.md) Gate92 两轮各 15 组、计划与回执跨代复读、租约与强停。`arona-live-127-automation-chromium-{1,2,3}.log` 验证页面读取重叠时手动触发，离开运行页后真实作业调用 `create_task`，另一计划拒绝向保存范围之外的项目写入。`arona-auto-clock-live{1,2}.log` 在 Chromium 1440 和触屏 WebKit 390 从计划编辑移除一个项目、保留另一个并启用到期执行，尝试用旧修订恢复权限返回 409。浏览器全部标签关闭后，到期作业拒绝被移除项目，仅在剩余项目新建一任务。再过一个调度周期仍只有一条运行记录，同一时刻的暂停计划无运行记录。重新打开计划可查看定时回执和对应会话。 | .81 原 E136 使用真实手动触发。3.0 到期用例使用 gate138 真实时钟和工具 API，模型由私网 TLS 替身提供。用 `automation-clock` 复跑。 |

### E006/E010 从回执打开内容并在权限失效后返回

`$L/arona-compass-receipt-live1.log` 在 Chromium 1440 和触屏 390 像素运行，退出码为 0。批准实际星图工具新建条目，点击聊天回执即可读到保存的标题和正文，浏览器返回后同一对话的未发草稿仍在，无整页导航。桌面私人条目继续拒绝第二个账号。触屏团队条目由另一账号建空间、加成员，成员完成实际审核写入。管理员移除成员后，保留原聊天并重新点击原回执。临时扣留真实拒绝响应期间和响应返回后均不显示旧标题、正文。

`$L/arona-note-receipt-live1.log`（Chromium 1440）和 `$L/arona-note-receipt-live2.log`（WebKit 390）退出码均为 0。批准实际工具在空目录创建私有笔记，从回执读到准确的 Markdown 正文。返回与重开均保持原对话及未发草稿。独立请求以当前修订号删除笔记，再点同一历史链接确实重新请求。真实 404 返回前只显示加载状态，返回后提示笔记不可用，无旧正文或可恢复草稿。

两组使用隔离 TLS 模型、Rust 服务、审批与实际读取。仅暂缓已收到的真实拒绝响应，没有替换读写结果。历史回执在原会话中继续有效记录当时的操作。对应旧规格 `arona-compass-receipts` 与 `arona-note-receipts` 的回执由脚本注入，旧版对照范围见 [原用例核对](ARONA-CASES.md)。

`arona-note-create224-live1`（Chromium 1440）和 `arona-note-delete224-live1`（触屏 WebKit 390）在 gate224 各退出 0。前者复验笔记默认关闭、实际拒绝和批准空库首条、原回执往返及后续删除。后者复验关闭工具、审核删除、相邻笔记读取为 0、先收到保存 404 再收到核验回执的草稿导出，以及普通 404 与换号隔离。

### E006 后台修订与另一座资料库的编辑器

在资料库 B 有未保存标题时，通过浮窗审核修改资料库 A 的一条记录，随后收起浮窗。真实服务完成一条修订，隔离模型收到核验回执。`$L/arona-compass-scope-base1` 在 gate224 使用旧前端 `arona-list-scoped-ui1-web`，退出 1。浏览器实测多发了 B 的条目详细信息和资料库头信息各一次 GET。

现在按核验回执中的条目和所属空间刷新详情，并按已完成的星图写入刷新目录与容量汇总。要刷新具体资源，回执必须同时匹配服务端操作 ID、工具和参数。仅有已核验的操作记录时，更新目录与容量汇总。

`$L/arona-compass-scope-live1`（Chromium 1440）和 `$L/arona-compass-scope-live2`（中文触屏 WebKit 390）在 gate224 各退出 0。B 的编辑器保留原路径和本人草稿，相关读取为 0。A 的条目实际增加一个修订，回执链接指向 A 对应条目。只读模板调用修改工具以及另一账号私有记录的读写均由实际服务拒绝。中间没有整页导航或任务查询。用 `ARONA_COMPASS_SCOPED=1` 运行 `tools/rewrite/arona_live.py compass-edit` 可复跑。`arona-compass-scope-unit2` 通过 19 项回执与刷新测试，包括条目和空间数字 ID 相同的情况。

`arona-compass-active224-1` 复验回执更新当前正在编辑的条目。浏览器按实际修订展示本地稿与服务器稿。另一隔离客户端再次保存后，原编辑器尝试保存得到 409。`arona-compass-library224-1` 在 Chromium 1440 和 390 实际批准创建条目，目录即时更新，回执可打开同一条目。团队撤权后的 390 像素页面重验真实拒绝，旧正文隐藏。两组均退出 0，整站构建与类型检查见 `arona-compass-scope-ui1-{bundle,type}`。

### E011 栏目审批耗尽预算后继续同一回合

在审批期间用独立请求给原栏目新增任务。服务端拒绝旧审批并生成新的预览，批准后所有三项移到指定栏目。模型请求已用 2/2，工具操作使用独立额度。暂停卡片显示两项实际计数，用户明确继续后，同一回合的累计额度加到四次模型请求和十六次工具操作。实际检查只有一条成功的栏目变更记录，模型只接收一次核验回执，三个任务均保留。

`arona-column-budget-base1.log` 在 gate224 使用 `model-drafts-ui2-web`，退出 1。真实服务已暂停且预算为 2/2，旧构建的暂停卡片未显示计数。`arona-column-budget-live1`（Chromium 1440）、`arona-column-budget-live2`（触屏 WebKit 320）、旧拒绝及审批组合 `arona-column-budget-regression1`（触屏 WebKit 320）、`arona-column-budget-ui1-{bundle,type}` 的同名 `.exit` 均为 0。日志和截图在 `${ASTERING_LAB_DIR}`。复跑入口为 `tools/rewrite/arona_live.py column-budget`。使用真实 Rust、SSE、审批和任务 API，模型由私网 TLS 替身提供。旧用例中的大预算计数来自脚本预览。

### E013 第十次请求与累计用量

`arona-usage-scopes-live3`（Chromium 1440）和 `arona-usage-scopes-live4`（触屏 WebKit 320）在 gate224 各退出 0。真实运行发现并读取隔离项目、任务和视图。第十次请求开始输出时，累计仍是九次，输入 1,108,119，输出 6,310。最近完成请求单独显示 135,029 输入、640 输出。当前上下文用服务端报告，与 200,000 上限和 180,000 压缩阈值分别显示。第十次仅报告 140,000 输入，结束后累计十次，输入 1,248,119，输出仍是已知的 6,310，并明确用量不完整。最近请求和展开详情均用横线显示未报告的输出，首轮实际报告的零依然显示 0。重载后同一回合和累计一致。

`arona-usage-scopes-base2` 在旧 `model-drafts-ui2-web` 上完成同样的十次请求，退出 1。服务商缺报的第十次输出被显示为 0。`arona-usage-scopes-cache1` 和 `arona-usage-scopes-ui1-{bundle,type}` 均退出 0。日志、截图与退出记录在 `${ASTERING_LAB_DIR}`，复跑入口为 `tools/rewrite/arona_live.py usage-scopes` 及 `cache-metrics`。浏览器未替换 SSE 或回执。隔离 TLS 模型提交已知数字，最后一次只在完成时报告。旧夹具预先把用量插入仍在流式返回的请求，候选在真实上游提供用量前显示等待。

## 2026 年 12 月 29 日　定时触发与共享听写

- 用 opt324 和 `pw342aqa` 验收 E136。第一次 `$L/sol-offer342a/automation-clock.log` 在打开自动化深链时遇到模块加载提示，尚未修改或启用计划。首轮未采集失败资源信息，不能判断是哪个模块或网络原因。保留该条失败。
- 使用同一构建，在原脚本增加仅针对同源 JS 和 CSS 的被动诊断，不记录查询参数、认证信息或响应内容。按 heavy、interactive 的顺序独占两个测试锁复验。第二轮 `automation-clock-diagnostics.log` 退出 0，83 个资源响应无报错。收窄项目范围后旧修订被拒绝，关闭全部标签，真实到期后由服务端调用隔离模型。已移除项目返回 `TOOL_PERMISSION_DENIED`，保留项目只产生一个任务，暂停计划和手动执行均为 0。重新打开页面读回运行详情。此试验使用隔离服务验证调度及站内通知，不包含外部消息实投。
- 同目录 `shared-speech.log` 退出 0。390 触屏页面用合成音频和两个私有识别服务验证共享、撤销、重新授权与更换默认。录音时更换连接会停流并保留草稿，撤销后再授权不会自动开始收音。用户确认后，只有新选中的来源收到音频。新笔记跟随新默认，站内语音控制保持独立。

## E011 普通审核与预算暂停都能主动结束 · 2026 年 12 月 30 日

在完整对话及浮窗中，普通待审核的写操作和预算暂停现在都有「结束本回合」。结束后保留已有回执和草稿，不会批准待执行的动作，也不会自动发出下一条消息。审核、单独拒绝、继续执行仍是独立入口。窄屏把两个操作按钮放在一起。内置变更显示中文和英文名称，审核详情保留原始工具名，外接工具不会套用同名内置操作的标题。

- pw356base 能到达新建任务的提案，但没有结束入口。第一次联测用错看板 API 路径，补上 views 段后才完成基线及复测。
- [浏览器用例](../../web/tests/arona-live-pause-stop.mjs)使用[隔离模型](../../tools/rewrite/arona_pause_stop_peer.py)和真实 API。gate356a + pw356approval 的 `arona-pause-stop356c-chromium`、`arona-pause-stop356c-webkit` 都通过，1440 英文桌面与 320 中文触屏均核对按钮纵向中心、审核原名、完整页及浮窗的双向草稿、未授权账号拒绝、停止回执、真实两轮预算与下一轮发送。模型共收到五次请求，只有最后一次来自明确发送的新回合。两次结束均未新增模型请求或任务，三个回合状态依次为停止、停止、完成。
- 复验时把 `A3_WEB` 指向独立构建，`ARONA_EVIDENCE` 指向新的私有目录，在隔离环境执行 `ENGINE=webkit tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py pause-stop`。

### 跨标签停止与重试　2026 年 12 月 30 日

用户按下「结束」后，另一个窗口可能先批准、继续或重试，或者当前轮的权限状态已经变化。旧版在两标签页中复现了先前请求停止新执行的问题。只按消息编号拦截也不够，同一轮写入失败后重试会复用该编号。现在浏览器在点击当下生成停止目标，服务端在状态变更处比对。运行中的目标按轮次和本次执行共同定位，暂停目标另对状态和结束时间，压缩目标对开始时间。过期目标返回 409，客户端刷新相关会话并保留草稿，格式有误或提供多个目标头返回 400。缺少目标头仍保留旧客户端调用语义。运行标识不进持久对话或模型上下文。

- 旧行为由 `sol-arona356/pause-race356b-*` 记录。只比对消息编号的中间版本在同一轮写入重试后仍会误停。另一次复测发现新的暂停状态隐藏了草稿。最终实现为等待审核、等待输入和暂停等状态提供未发送草稿的展开及复制入口。
- `suite358-arona` 首轮 16 项有 15 项通过。Chromium 的 `mobile-composition` 在首次载入阿罗娜模块时进入资源失败提示，尚未发送内容。原日志没有失败响应，不能追溯确切原因。新增静态路径、HTTP 状态和资源类型诊断，不记录查询串、凭据或响应正文。此用例运行在只可访问隔离服务的浏览器网络中。
- `suite358b-arona` 在同一安装包执行 Chromium、WebKit 各 8 项，全部通过。覆盖 `steer-recover`、`compact-stop`、`parallel-compact`、`pause-stop-race-active`、`pause-stop-race-paused`、`write-retry-stop-race`、`pause-stop`、`mobile-composition`。通过 `tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py` 后接用例名复验，使用相互独立的证据目录。构建为 `opt357` 和 `pw358arelease`。
- `reverse-proxy358c` 将同一归档实际装入隔离实例，通过 HTTPS 核对 257 个原始 JS 或 CSS、201 个 gzip 和 201 个 Brotli 响应。无浏览器路由拦截、允许 Service Worker，按 320、390、320 的宽度打开 `/ai`，脚本和样式均成功。该上下文的 27 条 Cache Storage 记录均为静态资源。此项覆盖当前版本的独立安装，真实代理与旧版缓存切换仍要单独检查。
- `arona-board-video-358r` 在 1366、390、320 宽度先批准真实任务改名，然后在另一个提案待审时收回编辑权。第二次工具执行被拒绝。每次录像中看板均只做一次针对性回读，没有整页导航。桌面列表保持 305 px，两个手机宽度保持 440 px，未发送文字仍在。模型由隔离网络中的固定对端提供。
