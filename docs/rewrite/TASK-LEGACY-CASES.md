# E131 · 任务旧版用例逐项对照

[旧任务套件](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts)有 78 个测试定义。日期输入的逐字段定义由原脚本生成多项。本页按定义列出实测证据和仍需核对的相邻操作。双版表示 `.81` 与独立 Astering 3.0 测试实例，旧用例夹具和各轮的精确尺寸见专项说明。

| 旧测试行 | 操作 | 可核对证据和边界 |
| --- | --- | --- |
| 120、127 | 创建任务，并将新任务放在项目任务列表顶部 | `task-list-actions-final2` 双版 Chromium、`task-list-actions-webkit2` 候选 1440／390 从空列表开始明确创建，第二条实际创建的任务置于第一条上方，两条各一次写入并独立读回。 |
| 139 | 直接从任务列表完成 | 同组在 1440／390 真从原列表完成一个任务，另一个任务保持未完成，服务端仅收到该任务的一次更新。 |
| 147 | 收藏任务 | `task-list-actions-base2` 的 .81 通过，旧候选完成列表创建和完成操作后找不到行内收藏入口。修复后 `task-list-actions-final2` 双版 Chromium、`task-list-actions-webkit2` 候选 1440 键盘、390 模拟触屏均可直接收藏，真实保存一次、原文档保持，打开收藏列表看见原任务。候选 `task-list-favorite-access2` 另验 320／390 受控 503 后仍未收藏、手动重试成功及明确移除，独立只读账号实际写入被拒。 |
| 168、182、196 | 非空描述显示标志，空描述及空段落不显示 | `board-indicators-after1` 双版 1440／390 已核对三种情况。[看板标志](BOARD-FLOWS.md#e087-描述标志与栏目计数偏好) |
| 211、224 | 列表与表格直达任务后返回原项目 | `task-view-cache-base2` 双版 Chromium、`task-view-cache-webkit1` 候选 1440／390 从两种视图打开同一真任务后关闭，返回同项目。候选返回具体原视图并聚焦打开该任务的行。 |
| 237、263 | 看板窄屏关闭、大屏无重复返回入口 | 同组双版在 390 以模拟触屏关闭看板详情，保持原地址。旧桌面确认无重复返回按钮，候选桌面和手机均用抽屉的关闭按钮。另见[极窄工具栏](BOARD-FLOWS.md#e037-任务详情的极窄工具栏)。 |
| 286 | 不存在的任务显示缺页 | `task-body-dual5` 双版 Chromium、`task-body-webkit2` 候选在 1440／320 真读不存在的任务，各一次 404。原任务的正文与图片不出现在失败页，另一账号读取真实私人任务及原件被拒，页面未尝试读取图片。另见[任务不可读与删除回执](TASK-FOLLOW.md)。 |
| 291、306、322、338 | 详情字段、Done 标记、详情完成、项目任务编号 | `task-view-cache-base2` 双版 Chromium、`task-view-cache-webkit1` 候选 1440／390 从任务直达地址读真实编号、项目名、正文和创建时间，实际完成及重新打开各一次，完成状态和历史即时显示，独立读回。 |
| 354 | 编辑描述并保存 | `task-description-final3` 双版 1440／390，候选 WebKit 复验，服务端真实回读。[正文连续保存](TASK-FOLLOW.md) |
| 378 | 离开详情时保存描述 | `task-description-close-final1` 双版 Chromium、`task-description-close-webkit1` 候选在 1440／390 编辑后立即明确关闭，核实单次真实写入及重开后的完整正文。候选 `task-description-close-guards2` 另验 390 输入法组合、写前 503、重复触屏点按、显式重试及离线保稿。遮挡层、Escape 和浏览器返回仍按原草稿保护处理。 |
| 396、407、418 | 空描述、非空纯文本和 HTML 正文 | `task-body-dual5` 双版 Chromium、`task-body-webkit2` 候选在 1440／320 打开空正文、精确读到已有纯文本和带粗体的 HTML 段落，并可进入编辑。旧空描述直接展示占位段落，候选需先点「编辑描述」。打开和离开阅读态零写入。 |
| 429 | 详情移动任务到另一项目 | `board-cross-project-final1` 双版 1440／390 从看板详情真正搜索和移动项目，一次写入，源卡消失，目标出现同一编号且收藏保留。[看板跨项目移动](BOARD-FLOWS.md) |
| 457、475 | 直接删除回项目，工作台打开后删除回工作台 | `task-home-delete-final4` 双版 1440／390，候选 WebKit 同两宽通过；候选 `task-home-delete-safety3` 与 `task-home-delete-safety-webkit1` 验直达、无站点来源的前一历史条、关联任务、失败及迟到或丢失回执。[工作台删除](TASK-FOLLOW.md#e131--删除工作台打开的任务) |
| 495、540 | 详情改名同步列表和看板，详情删除即时移除原卡 | `task-view-cache-base2` 双版 Chromium、`task-view-cache-webkit1` 候选 1440／390。从直达任务改名一次后同文档走列表、表格和看板，冷重载名未丢。再次看板打开详情明确删除，原卡消失而相邻保留，且独立读回 404 和再次重载一致。 |
| 577 | 他人已删任务后可离开未保存编辑 | `task-leave-deleted-final3` 双版 1440，两人真删、草稿写入 404，候选获知后零写，相邻任务保持。[任务不可读](TASK-FOLLOW.md) |
| 602、655、678 | 添加、移除负责人并更新另一字段，移除者不会复活 | `task-assignees-integrity-final1` 双版 390，实际 POST、DELETE 与 PATCH 各一次并独立回读。[任务负责人](TASK-FOLLOW.md) |
| 723、746、792、804 | 创建或关联已有标签，键盘后恢复输入焦点 | `labels-flow-keyboard-recheck3` 双版 390，真实关联两个已有标签，键盘新建并关联一项，回焦与唯一 ID。[任务标签](LABEL-FLOWS.md) |
| 771、825、848 | 挂接失败无芯片，成功后原看板立即显示，移除同步 | `task-label-receipts-final1` 双版 Chromium、`task-label-receipts-webkit1` 候选均在 1440／390 通过。第一次挂接返回受控 500，键盘重试才实际写入；同文档关闭后原卡出现标签，真实移除后原卡与独立回读同步，相邻卡片保留原标签。 |
| 877、915、935、966、1005、1034、1055、1090、1109 | 截止快捷键、按钮焦点、Tab 与方向键、输入时刻并确认、再次打开 | `task-date-noon-dual1` 双版 1440 分别遍历选项两端，用 Enter 单独改小时与分钟，每次实际只写一次，冷重载后从控件及接口读回。旧版点击日期按钮后进入快速选择。候选点击可直接点格保存，键盘 `d` 进入带确认的快速选择。候选 Escape 回到日期按钮。移动端须明确输入时刻，见 `task-date-editor-final3` 与 `task-date-editor-webkit4`。 |
| 978 | 起止日期动作与 Tab、取消边界 | `task-schedule-dates-final3` 双版 1440 键盘、390 真实清除结束、候选 320 全天与 WebKit 同三宽。保留独立截止。[起止日期](TASK-FOLLOW.md#e131-任务详情的开始结束日期与历史) |
| 1131、1155、1187 | 首次设置、准确选日、修改既有日期 | `task-date-noon-dual1` 双版 1440 真实点空日期格均按账户当天 12:00 保存，已有日期换日保留 10:14。候选 `task-date-noon-chromium1` 和 `task-date-noon-webkit1` 在 390 英文、320 中文触屏核对日历格 12:00、快捷预设 23:59 和手写 08:42 的保存及提示。 |
| 1227、1258 | 粘贴图片附件、保留上下标 | `task-image-paste-final2` 双版 Chromium 与候选 `task-image-paste-webkit1` 1440／320。一次明确确认、保存、冷重载和实际图片解码。浏览器剪贴板文件用事件复现。[图片粘贴](MEDIA-FLOWS.md#e131--粘贴图片及文字上下标) |
| 1274、1292、1312、1332、1356、1380、1422 | 固定日期、相对截止、相对开始、自定义、明确确认 | `task-reminders-final2` 双版 1440／320 与候选 `task-reminders-webkit1` 已验证各写一次和取消零写。通知送达未测。[任务提醒](TASK-FOLLOW.md#e131--任务详情提醒) |
| 1441、1454 | 设紧急优先级和 50% 进度 | `task-priority-progress-final1` 双版 Chromium 1440／390，两个字段依次各一次真实写入、互不覆盖，重载值准确，真实只读账号写入 403。候选在统一编辑表单中保存。 |
| 1470、1486 | 上传、任务挂接、重载持久与看板纸夹 | `task-upload-direct-c6`、`task-upload-phone-c4`、`task-attachment-detach-final3`，双版实际附件成功和失败后恢复，候选 320／390 触屏入口另验。[附件回执](MEDIA-FLOWS.md) |
| 1509 | 附件 PDF 实际预览 | `task-pdf-c3` 双版 1440／390，上传同字节、绘制真实 PDF、关闭释放地址，候选查看器不可用时可下载原件。[任务 PDF](MEDIA-FLOWS.md#e131--预览任务附件里的-pdf) |
| 1535、1575 | 移除原附件，真实只读用户禁止 | `task-attachment-detach-final3` 双版与候选 `task-attachment-detach-webkit1` 1440／320。看板纸夹消失、附件 404、只读写入 403；候选网盘原件仍保留。[从任务移除附件](MEDIA-FLOWS.md#e131--看板上的任务附件移除) |
| 1634、1667、1695 | 勾选清单、冷重载、补旧清单 ID | `task-legacy-checklist-final1` 双版 1440／390，打开零写，明确两次勾选各一次，旧 ID 一并补齐并保持稳定。[旧清单](TASK-FOLLOW.md) |
| 1749、1771 | 阅读任务描述的语义结构并显示原附件图片 | `task-body-dual5` 双版 Chromium、`task-body-webkit2` 候选在 1440／320 验标题、段落及两项清单，真正上传旧用例 JPEG、从带同源绝对地址的旧正文读取并解码 Blob 图片，独立下载原件逐字节相同。候选静态阅读态按需读取进入视口的图片，编辑态才装载编辑器。 |
| 1836、1878、1935、1960 | 长正文、长讨论跳尾、已在末尾及移动端滚动 | `task-scroll-details-c4` 双版 1280 桌面及模拟触屏 375，候选桌面键盘能聚焦末尾，手机本地自然滚动。[详情尾部](TASK-FOLLOW.md) |
| 1984、2027、2079 | 初始和滚动后打开 URL 输入、滚动时跟随触发点 | `task-link-geometry-final2` 双版 Chromium 1440、候选 390，`task-link-geometry-webkit2` 候选同两宽，均通过。开始滚动前后都在触发点附近显示，滚动时跟随且保留焦点；只给选中文字加链接，明确保存一次并独立读回。旧浮层按旧断言容许视口内翻转。 |

复验仅使用隔离工作区和合成任务。实体触屏、屏幕阅读器和系统剪贴板不在通用浏览器证据内。

标签、优先级与链接本轮仅新增复验脚本。三个套件由 `tools/rewrite/task_follow.py` 的 `task-label-receipts`、`task-priority-progress`、`task-link-geometry` 运行，以上同名证据目录含每个版本实图，退出码见同名前缀的 `.exit`。以 WebKit 复验前的 `task-link-geometry-webkit1` 为例，窄屏第二次测量立即读滚动值的断言失败；改为等待真实滚动状态后，双版 Chromium 与候选 WebKit 复验为 0。真实只读拒绝在优先级和进度组覆盖。

列表与详情分别用 `task_follow.py` 的 `list-actions`、`list-favorite-access --version candidate` 和 `task-view-cache`。行操作借用同一任务更新与错误提示。候选 `task-list-favorite-access2` 在 320／390 核查收藏与排序各 44 像素且不重叠，等待受控失败期间第二次实际点按不增加请求。冻结构建 `task-list-actions-build1` 的 Vite、Svelte 零错误零警告和 44 项 Vitest 通过。

`task_follow.py` 的 `description-close` 用旧版任务导航和候选的详情「关闭」检验第 378 行。`task-description-close-base1` 的 .81 两种宽度通过，旧候选弹出离开确认且当时零写入。候选修复复用[打开关联任务时的正文保存](TASK-FOLLOW.md#e132-编辑任务正文后打开关联任务)，核对当前会话和窗口，再处理关闭。`description-close-guards --version candidate` 中，输入法组合时关闭不提交。一次延迟 503 后正文留在编辑器，触屏重复点按不多写，只有主动重试才保存。离线取消离开后继续保留草稿，重连未补发。初次 `guards1` 在异步编辑器加载完成前断网，改为等编辑器可见再切断网络。`task-description-close-related1` 与 `task-description-close-view-cache1` 复查保存正文后打开关联任务及原列表／表格／看板状态，均通过。冻结构建 `task-description-close-build1` 的 Vite、Svelte 零错误零警告和 49 项 Vitest 通过。

`task_follow.py` 的 `task-body` 在每个视口启用独立站点实例与合成库，保留从原试例重用的 JPEG。早期 `task-body-dual3/4` 的候选两宽通过，旧版分别遇到另一个账号使用中文拒绝页以及连续第四次登录返回 429。最终轮接受旧版的实际拒绝语言并分开实例。320 的候选读图先滚到懒加载占位，再验证真实图片解码。截图见 `$L/task-body-dual5/{legacy,candidate}` 和 `$L/task-body-webkit2/candidate`。

`task_follow.py` 的 `task-date-exact` 在 `task-date-exact-dual1` 复现首次空日历格的默认差异，`.81` 保存当地 12:00，旧候选保存 23:59。`task-date-noon-dual1` 修复后双版保存 12:00。第一个日期从未设置改为当天，已设日期从 2 月 1 日改到 5 日仍保留 10:14。候选 `task-date-noon --version candidate` 在 Chromium 和 WebKit 比对账号上海、浏览器纽约的三种日期操作，选格前提示默认值，实际保存后显示当地时分，独立 UTC 回读相符。快速日期仍设到 23:59，手动输入时刻后选格仍保留原输入。上述候选提供截图，构建 `task-date-noon-build1` 的 Svelte 零错误零警告、Vite 与 49 项 Vitest 通过。设备原生日历、系统键盘和读屏未参与。

## 2026 年 12 月 29 日　个人默认截止时刻与深夜选日

修复前的 `pw340aqa` 中，账号偏好已保存为 09:45，但从空任务依次用日历、快捷选日和确认面板设置截止时间，实际仍为 12:00、23:59、12:00。`c9d337c58` 让三处都读取当前账号的 `frontend_settings.default_due_time`。只有合法的 24 小时制 HH:mm 生效。00:00 也有效。空值或旧格式异常沿用原有默认。改动已有日期保留时分秒，主动编辑时刻优先。开始、结束和全天排期保持各自的含义。

- `$L/sol-due340/preference-pw340aqa.log` 保留故障对照。第一次修复测试在弹层渲染前就查询提示文字，`preference-pw341d-b.log` 改为等待可见的精确文字。纽约 375、上海 320、柏林 1366 的 9 个实际结果均为各地 09:45:00。已有的 10:14:37 只换日，时分秒未变。
- `ui-run-341p-chain.log` 记录 Chromium、Firefox、WebKit 的完整日期面板测试，覆盖 60 段正文、键盘和触屏焦点、滚动锁、按日选取和清除、只读用户、上述个人偏好及撤回偏好。确认面板点选时写入 0 次，确认后 1 次。三个独立进程退出码均为 0。
- `due-time-341d-chain.log` 三引擎桌面精确选时通过。`due-time-341n-chain.log` 三次在 21 点以后找不到分步面板内的「今天」。该快捷项按规则在深夜隐藏，测试改用全天可用的「明天」，按当地次日核对服务端回读和面板日期。`due-time-341p-chain.log` 三引擎 390 英文、320 中文全部通过。日历格、快捷预设和手填时间均只写入一次。无偏好时分别是 12:00、23:59、08:42。
- 可复验入口见 [E115](../../web/tests/ui-parity-dates.mjs)、[E131](../../web/tests/task-follow-date-exact.mjs) 和 [日期单元测试](../../web/src/tasks/due.test.ts)。夏令时跳过的本地时间按无效值处理，不顺延一小时。
