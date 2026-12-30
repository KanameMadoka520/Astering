# 任务订阅、周期与迟到回执

使用同一份合成参考数据分别克隆 .81 Go 和 gate138 Rust 临时库。各浏览器通过各自的真实 HTTP 接口写入和读回，浏览器到站外的请求被拦截并检查。390 和 320 像素使用 Chromium 触屏视口。1440 像素使用鼠标、键盘和同文档历史记录。日志和截图位于实验目录 `worklogs/a3`，runner 记录构建清单和浏览器脚本摘要。

| 编号 | 真实操作 | 原有差异或故障复现 |
| --- | --- | --- |
| E123 | 390 像素点每日预设、保存并重载，完成后实际顺延一天且保持未完成。切每月后隐藏间隔且重载保留。 | .81 点预设即写入。3.0 的三种预设纳入属性表单，一起保存。 |
| E126 | 390 像素订阅、重载、取消并重载。只读成员订阅限于自己的账户和目标任务。3.0 另测已写但回执丢失、已核实未写入、两次读取失败后的手动恢复，以及真实评论在撤权前后能否进入原订阅者的通知。 | 旧候选把已读回的新状态报为“订阅未更新”。.81 未向只读成员展示订阅按钮，实际 API 允许个人订阅。 |
| E128 | 1440 像素等待删除时在同文档离开和重返同一任务。放行真实 DELETE 后，3.0 看板与列表都保留重返地址，读回真实 404 后显示已删除。未知任务的 404 沿用普通读取失败提示。另在停留于邻任务时放行回执，双版都保留邻任务内容和地址。 | .81 使用独立任务页。旧候选看板抽屉锁定离开，直到删除回执结束。 |
| E129 | 390 像素每日打卡后查看日历、时间、原时区、记录账号及其月度记录。320 像素只读历史可浏览，配置写被拒。暂停与恢复各发一次配置写入，暂停期间无人为触发的打卡请求。停用后恢复完成按钮，原时间戳保留。撤权后历史读取被拒。 | 候选旧包有记录列表，缺每日日期格且可继续翻到未来月份。完成和普通重复任务需分别显式重开或取消重复，才可启用打卡。3.0 从面板引导现有任务操作，阻挡期间只可浏览历史。 |
| E130 | 在 1440 像素看板用 Control 点击打卡，真实进度写入。将同卡拖向完成列时，界面提示阻止，未发出位置写入，原列与任务完成状态保持。390 视口等真实 UTC 重置后，在原文档读回下一期状态，历史留有上一期的原打卡。 | .81 在放下时提示。3.0 在鼠标停留于完成列时提示。候选月历同时标记带自定义重置时刻的日进度记录。 |

订阅故障只作用于精确写地址和任务详情读取。已写场景先运行真实写入，再以 503 遮挡原回执。撤权则为真实项目成员删除。删除测试将真实请求排队，开始另一次访问后才放行。3.0 从同项目和同任务的已确认删除回执及实际 404 显示删除状态。临时故障期间可核对订阅状态，核对操作只读。

候选版本的看板、列表、停在邻任务和跨日复验分别见 `task-follow-{deletion,deletion-list,neighbor,routine-reset}-final7`。重复、订阅和看板拖放见 `task-follow-{recurrence,subscription,routine-board}-final6`。日历和暂停恢复见 `task-follow-routine-final9`，启用阻挡见 `task-follow-routine-eligibility-final8`。各目录有浏览器截图，同名 `.log` 和 `.exit` 记录双版运行和退出状态。候选 `task-follow-build6` 的生产构建完成，Svelte 检查为零错误、零警告，21 项相关单测通过。

## E132 编辑任务正文后打开关联任务

隔离 `.81` 的 Chromium 在 1440 同项目和 390 跨项目均实际先写回来源正文，再打开已存在的关联任务。在 `task-related-base1` 中，修复前的候选留在来源详情并弹出离开确认，三秒内没有写入。保持线上且权限已核实时，候选现在先完成正文保存，再移动到关联任务。

`task-related-final2` 的两种宽度退出 0。两版校验来源只写一次，实际 API 返回新正文，目标正文保持原内容。`task-related-recovery2` 在 390 触屏通过真实成功写入后遮挡回执的测试。待写状态收到第二次点击时只提交一次。回执丢失后页面留在原任务，草稿可读；取消离开后仍保留文本，读回确认服务端已保存一次。故障使用浏览器拦截，未触发公网。长时间编辑、跨浏览器及 Android 实机另验。

## E132 正文保存、放弃与本机草稿

旧 [正文保存用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/tiptap-editor-save.spec.ts) 覆盖保存后编辑器不报错、快速进入和离开编辑、快捷保存、无改动提示、放弃后无延迟保存、打开关联任务前保存，以及刷新后恢复草稿。改前候选 `task-description-baseline1` 在 1440 桌面及模拟触屏 390 均完成业务写入、放弃和草稿恢复，但有焦点的「编辑描述」按钮收到 Ctrl+S 时没有给出无改动提示。同期 .81 组把开发环境测试属性当成生产控件定位，未完成；正式复验按可访问按钮定位。

候选在描述编辑入口或编辑器收到保存快捷键时反馈是否有待保存的描述。无改动状态使用可见的实时状态区，零写入。输入法正在合成、链接面板的文本字段有焦点，或事件已由下级组件消费时，由对应输入操作掌控。候选快捷键范围限于任务描述；旧版也处理从详情页面正文之外发出的 Ctrl+S。

`task-description-final3` 在 .81 与 gate194 双版 Chromium 的 1440 桌面、模拟触屏 390 均退出 0。相同候选产物的 `task-description-webkit2` 在两个宽度也均退出 0。检查三次实际保存与重开，随后一次 Ctrl+S 写入，放弃并等待六秒零补写。一次后台保存请求被浏览器拦下后，原账号刷新可核对草稿，另一有编辑权的真实账号即使共享浏览器草稿存储也只看到服务端正文，原账号点保存后才新增一次真实写入。模拟输入法组合期间和实际链接文本框聚焦期间均无写入，Escape 回到正文。保留实体输入法、系统软键盘和 Android WebView 边界。

`task-description-build2` 用冻结源码完成 Vite 构建、Worker 类型、47 项任务和看板单测，Svelte 为零错误零警告。首轮 .81 两宽合跑触发第四次登录限流，后续两宽各用独立临时库。候选第一次复验的 390 在刷新时遇到资源 `ERR_NETWORK_CHANGED`，当时页面提供重载入口，正式驱动已可明确重试一次；最终双版复验未触发此恢复分支。截图位于相同证据目录下的 `legacy/`、`candidate/`，包括干净快捷键和同设备另一账号的实际页面。

| 原用例 | 复验操作 |
| --- | --- |
| [一次保存不崩溃](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/tiptap-editor-save.spec.ts#L21) 与 [连续切入、保存](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/tiptap-editor-save.spec.ts#L88) | 三次真实保存、重开及原文回读，检查页面运行错误。 |
| [有改动 Ctrl+S](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/tiptap-editor-save.spec.ts#L180) 与 [无改动 Ctrl+S](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/tiptap-editor-save.spec.ts#L190) | 写入并核对一次保存状态；无改动给出可读提示，零写。候选在描述内处理。 |
| [放弃编辑](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/tiptap-editor-save.spec.ts#L200) | Escape；候选明确确认，等待超过自动保存窗口仍无写，已保存正文保持。 |
| [打开关联任务](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/tiptap-editor-save.spec.ts#L214) | `task-related-final2` 双版。同项目和跨项目都先写回来源，目标正文不变。 |
| [刷新恢复与原账号范围](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/tiptap-editor-save.spec.ts#L227) | 阻断指定保存后刷新，原账号明确提交，另一真实账号持相同本机草稿存储也不显示。 |

## E131 复制任务的回执恢复

`task-duplicate-before1` 和 `task-duplicate-after1` 的 Chromium 双版记录均退出 0。`.81` 在 1440 桌面与 390 触屏使用原复制入口，实际 201 并进入独立任务，新任务正文从服务端回读。修复前的候选先已有一个副本，再让一次真实复制的成功回执在浏览器变为 503。关闭并重开确认框后可以重新复制，真实产生第三个副本。

候选复验从原任务到另一关联任务再返回，全程同一文档。邻任务复制仍可用，回到原任务继续阻止复制。第一次核对读取注入 503，重新核对成功显示两个真实已关联副本，可在独立标签页打开其中之一，始终未再请求写入。用户明确结束核对后才可开始新的复制操作。列表只表明关联关系，不将任一副本宣称为丢失的回执。`duplicate-checked-390.png` 和桌面截图在 `task-duplicate-after1/candidate/`。状态只存当前登录会话的页面内存，整页重载和多标签不会共享恢复状态；跨页写入幂等不在本轮范围内。

## E131 任务详情的截止日期快捷操作

旧 [任务详情用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L877) 用 `d` 打开截止日期，Tab 进入快捷日期，方向键只移动焦点，Enter 才保存。旧候选 `task-date-shortcut-before1` 打开了通用任务编辑表单，截图 `candidate/keyboard-date-opening-1440.png`。同期 .81 已执行日期快捷写入，但浏览器在最后一次冷重载报 `ERR_NETWORK_CHANGED`。修正回读步骤后，`.81` 在 `task-date-editor-final2` 整组通过。

候选保留原本需要启用的单键工作流。`d` 直接打开截止日期面板，从关闭按钮 Tab 进入快捷列表。Enter 选择并确认，鼠标或触摸点选时先保持为草稿。日历和原生时间控件复用同一任务的账号时区，跳过过晚的当天选项，快捷日期按日去重。选择时间并确认后只写截止日期。普通「截止日期」按钮仍允许直接点日历格保存并保留原时间，新增「设置时刻」供明确提交精准时间。已有相对截止提醒时不允许直接清除日期。Escape 放弃待确认的值，焦点回日期按钮。

`task-date-editor-final3` 在隔离 .81 和 gate194 的 Chromium 双版退出 0。1440 用键盘验证 Tab、方向键和 Enter，快捷日期、准确时刻分别只发一次真实 PATCH，重载读回且 Escape 不写。390 实际模拟触屏打开、确认和返回，取消保持原 09:00，保存后独立读回 09:37。候选普通点按选择下一天也只写一次，实际保留 09:37。真正获授只读项目权限的独立账户可看任务，日期入口隐藏，独立写请求被拒。截图在 `$L/task-date-editor-final3/{legacy,candidate}/`，包含键盘入口和手机保存前后。`task-date-editor-build3` 的构建、Worker 类型、Svelte 检查和 29 项单测退出 0，Svelte 零错误零警告。同一 runner 的 `date-shortcut` 在综合构建中补跑 `task-date-editor-consolidated2` Chromium 与 `task-date-editor-webkit4` WebKit，均退出 0。WebKit 首轮 `webkit3` 未加载实验室动态库，复跑使用 `pw-env`。

## E131 任务详情的开始、结束日期与历史

旧 [任务详情用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L978) 明确要求开始和结束各自可打开，Tab 到快捷日期，Escape 退出。[日期回归](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-detail-live.spec.ts#L187) 核对单独清除结束日期及历史的独立截止回退。原候选详情只直接打开截止日期，开始和结束藏在通用任务编辑中。候选现在在详情排期行复用同一个日历。打开后可快速选日或填写时刻，确认前不提交，从原字段还焦。实际写入检查任务权限和打开时的字段状态，全天结束按包含当日显示，服务端仍用不包含结束边界的存储格式。

`task-schedule-dates-final3` 在隔离 .81 与 gate194 的 Chromium 退出 0。1440 两版分别打开开始、结束，Tab、Escape 零写，候选正向保存只写开始日期，原有时分秒保留。390 双版实际清结束只写一次 `/end_date`，重载后另改优先级只写 `/priority`，开始和独立截止均原样。真实历史及页面显示从 3 月 2 日到 3 月 12 日，共十一天。独立只读账号未见写入口且写入实拒。候选 320 触屏更改全天结束，倒置范围零写且解释原因，改用有效末日只发一次 `/all_day_end`，保存显示包含到 5 月 7 日，API 排他边界为 5 月 8 日，独立截止保持。`task-schedule-dates-webkit3` 候选同三宽、同范围通过。截图在同名目录。`.81` 首轮手机日历弹层挂到正文之外，定位器按手机范围修正。两轮发生旧站资产启动的 `ERR_NETWORK_CHANGED`，由原页面重载入口复核。实体触屏和系统时间控件未测。

## E131 · 桌面长正文和讨论跳到末尾

`task-scroll-details-baseline` 在真实 .81 的 Chromium 1280×800 验证长正文、独立长评论、短任务及 375×667 触屏滚动。改前候选读到长正文后仍找不到尾部跳转，`legacy=0`、`candidate=1`。

`task-scroll-details-c4` 用实际 .81 与 gate217 双版退出 0。长正文和长讨论由实际任务与评论 API 保存和读取。长正文通过鼠标跳到可见底部，长评论在候选通过 Shift+Tab 和 Enter 跳转，焦点落在底部标记。到达底部后入口收起，短任务在底部没有入口。375×667 没有额外按钮，Chromium 以真实触屏事件在详情内滚动超过 100 像素。桌面浏览全程没有任务或评论写入。候选将跳转置于详情顶栏，通过局部可见性判断，无需监听页面的每次滚动。截图为 `$L/task-scroll-details-c4/{legacy,candidate}/task-long-{description,discussion}-{before,end}-1280.png` 与 `task-phone-long-description-375.png`。浏览器模拟触屏，未测实体手机、其他引擎或读屏器。[原四项用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L1835) · [隔离启动器](../../tools/rewrite/task_follow.py)

## E131 · 负责人、旧清单编号与已不可读任务

`task-assignees-integrity-final1` 在 .81 与 gate217 的 Chromium 390 均退出 0。项目授权两个成员后，从任务详情搜索并真实添加一人，移除另一人，再保存紧急优先级，浏览器依次只有一次 POST、DELETE 与 PATCH。独立读取及冷重载后，移除者仍未指派，原有保留者的编号及优先级正确。[原负责人用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L602)

`task-legacy-checklist-a2` 的 .81 通过 1440 和 390。早期候选真实保存勾选并冷读回，但独立读取正文时，三项旧格式清单仍无 `data-task-id`，未通过迁移断言。`task-legacy-checklist-final1` 双版均通过 1440 和 390。新版在用户明确勾选的同一次更新补齐编号，未改动的有效编号继续使用。首次打开零写入，两次明确勾选各保存一次，冷重载后 ID 与每项勾选状态准确。[原旧清单用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L1695) · [清单更新](../../web/src/tasks/checklist.ts)

`task-leave-deleted-final3` 在两版 Chromium 1440 退出 0。另一授权成员真实删除任务，当前页保有未保存描述。旧版点侧栏项目返回，候选以合成前台事件触发浏览器真实详情读取，读到 404 后页面清除旧详情并提供返回看板。两版各有一次已发出的自动保存被服务拒绝为 404，未复活任务或保存草稿。候选在获知拒绝后零写入，两版都无确认弹窗，原项目中相邻任务仍在。[原删除后离开用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L577)

三组日志和截图在同名验收目录内。候选冻结构建 `task-checklist-build1` 的 Vite、21 项定向测试与 Svelte 检查成功，Svelte 零错误零警告。复验分别使用 `assignee-persistence`、`legacy-checklist` 和 `leave-deleted-draft`。

## E131 · 任务详情提醒

`task-reminders-baseline1` 在 .81 Chromium 1440／320 执行原选日、相对与自定义提醒。早期 gate217 候选只有编辑任务表单中的提醒设置，未找到任务详情的直接入口。候选在详情增加「设置提醒」，键盘快捷键走同一个提醒面板，仍可从「编辑任务」一起保存。手机打开提醒时无需装载描述编辑器。已有截止、开始或结束日期时优先使用相应日期，新的相对提醒先预置提前一天。没有排期时打开固定时间输入，并可选明天。保留手填间隔、固定时间和日常打卡周期提醒的原校验。

`task-reminders-final2` 在实际 .81 与 gate217 的 Chromium 1440 和 320 均退出 0。五个任务分别测试无排期的固定时间、截止日期前一天、开始日期前一天、截止日期前自定义十天及既有截止日期时改选固定时间。旧版在日历选日后明确 Confirm，候选使用本地日期与时间输入，选日、预置和放弃草稿均零写入。候选明确保存后焦点回原按钮。两版各组合一条真实 PATCH，独立读取固定提醒的日期或相对提醒的秒偏移，原排期保持。真实只读成员可读任务、直接写入返回 403，候选无提醒写入口。320 的点按经浏览器触屏模拟，提醒送达未测。[原七项用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L1274)

复验参数 `reminders`。截图 `task-reminders-final2/{legacy,candidate}/fixed-reminder-before-save-{1440,320}.png`。同一候选构建在 1440／320 的 WebKit `task-reminders-webkit1` 复验相同断言，退出 0。冻结构建 `task-reminders-build2` 的生产构建、21 项定向单测和 Svelte 零错误零警告均通过。

## E131 · 删除工作台打开的任务

`task-home-delete-baseline5` 在真实 .81 的 Chromium 1440 和 390 完成原工作台返回流程，两个尺寸均通过。改前候选确实收到删除 204，仍落在项目视图，未回到原工作台。截图为 `task-home-delete-baseline5/candidate/task-deleted-away-from-worktable-1440.png`。[原工作台用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task.spec.ts#L475)

`task-home-delete-final4` 用 .81 和 gate217 的 Chromium 1440／390 双版通过。各从工作台的真实任务链接进入详情，明确保存并独立读回编辑的正文，取消删除零请求，确认只有一次 204。删除后目标实际 404，相邻任务保持，返回同一个文档中的工作台。候选返回包含逾期和项目筛选的完整原地址，列表重排后焦点回待办标题。`task-home-delete-webkit1` 以同一候选构建在 1440 和 390 通过相同断言。各证据目录含 `task-deleted-returned-to-worktable-{1440,390}.png`。

`task-home-delete-safety3`、`task-home-delete-safety-webkit1` 在候选 Chromium、WebKit 模拟触屏 390 均退出 0。打开不同的关联任务并实际删除后保留项目地址。从工作台打开的删除回执由同一授权请求实际返回 204，再延迟交付；用户在此期间后退打开另一任务，收到旧回执后仍停在后来打开的详情。删除发出前的受控 503 可明确重试，独立读取确认任务仍在。真实 204 转为浏览器 503 后仅复核读取，详情地址保持，页面只提示资源不可用，独立读取为 404。直接打开任务时前一条历史是无站点来源的 `data:` 页面，确认删除后留在同一个项目文档。全程各目标只收到一次删除请求，无合成业务读回。截图在同名候选目录内。

仅当前登录、同一条工作台历史和相同任务可触发返回。导航记录只在内存与当前历史项联用。`task-home-delete-build1` 的生产构建、27 项定向单测和 Svelte 检查退出 0。复验用 `deletion-home` 双版和 `deletion-home-safety --version candidate`，分别可加 `--engine webkit`。真机历史手势未测试。

## E132 · 相邻卡片保稿与回焦

`task-adjacent-baseline6` 在 gate245 的旧候选 Chromium 390 合成触屏上复现。原任务描述保存收到受控 503，点「下一项」并取消离开后仍显示原稿。再次明确保存并关闭详情，焦点却去了刚才取消打开的卡片，验收退出 1。旧候选截图为 `$L/task-adjacent-baseline6/candidate/adjacent-cancel-returned-to-neighbor-390.png`。

`task-adjacent-live3` 与 `task-adjacent-webkit3` 在同一 gate245、Chromium 和 WebKit 的 390／1440 均退出 0。取消切换后关闭详情回原卡。英文界面用浏览器中文组合事件验证输入中点「下一项」没有请求。正常点击时先等待原描述的一次真实保存，等待中再次点按没有写入。成功后打开目的卡，可用上一项和下一项往返，首尾方向不可用。关闭后回到确实打开过的卡片。两引擎另在 390 以同浏览器第二标签真实退出，已发出的原任务 PATCH 返回 200 但暂缓向页面交付。原详情关闭，放行后仍停在登录页，邻任务没有新增读取或修改。独立复登核对原稿只存于原任务。截图在各证据目录的 `candidate/`，包括取消回原位、保存后切卡及退出后的状态。

相邻按钮为 3.0 界面，.81 的相关入口另使用 `task-adjacent-related1` 对照。双版 Chromium 390／1440 从关联任务直接切换，原描述各只真实保存一次。`task-adjacent-build1` 的产物通过 Vite、Svelte 零错误零警告。复验参数 `description-adjacent --version candidate`，WebKit 加 `--engine webkit`，关联任务用 `related-description --version both`。实体输入法和物理触屏未测。[复验脚本](../../tools/rewrite/task_follow.py)

## E129 周期累计量的并发与回执

`task-routine-detail-final1` 与 `task-routine-detail-final3` 在隔离 .81 和 gate194 的 Chromium 1440 退出 0。浏览器时区为洛杉矶，账号为上海。普通任务第一次启用时只写一份每日、午夜、目标一、无单位的配置。双击提交一次，取消和 `t` 复打各提交一次，重开后仍为原任务。普通重复功能在启用期间不可用。此前候选 `task-routine-detail-before2` 已通过这些写入，缺每日只需一次的说明，也未在本期显示实际记录时刻和本人。候选现在在任务详情及本期面板显示任务时区、实际时刻与记录人。记录人沿用原有本人与账号编号规则。

审图发现打卡成功后，候选曾在详情和看板把原来仍打开的任务画成普通完成。从 `task-routine-detail-final2` 的候选组起同时确认详情显示 Open、看板只勾选当期打卡、标题保持普通样式。第二轮 .81 快捷键因测试早于撤销后的可用状态而超时，最终复跑先等按钮恢复可用。

`task-routine-schedule-final1` 的 .81 组和 `task-routine-schedule-final2` 的候选组分别在 1440 与模拟触屏的 320 像素通过。每周从周一 06:30 开始，目标五次，实际记两次，重载、暂停、恢复都保持进度。改每月 31 日、十页后独立从零开始。历史仍有原周编号、两次、单位及未达标状态。完成月目标后改回每日，当前从零开始，历史累计仍为一次。每条完整路径准确七次真实写入。初次候选运行的定位器把含选项的标签当纯文本，尚未开始写入即超时。修正定位后候选两种宽度退出 0。截图 `task-routine-schedule-{final1,final2}/{legacy,candidate}/` 包含重载后的周进度、按月读取的旧周记录和回每日后的累计值。

| 原任务详情用例 | 双版 Chromium 证据 |
| --- | --- |
| [默认时区启用、双击、撤销、单键及普通任务状态](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L152) | `task-routine-detail-final3` |
| [日历日期格、实际时刻和记录人](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L238) | `task-routine-history-final3` |
| [重复任务先取消普通重复](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L277)、[已完成任务先手动重开](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L323) | `task-follow-routine-eligibility-final8` |
| [暂停阻止点击与 `t`，恢复后可打卡](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L364)、[停用恢复 Done 并保留历史](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L411) | `task-routine-history-final3`。复验恢复后原记录时间不变，`task-routine-detail-final3` 另验活动状态可继续打卡 |
| [只读历史无写入口](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L448)、[390 日历、36 像素日期格、时区选择无横向溢出](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L478) | `task-routine-history-final3`。320 独立只读账号，撤权实际拒绝 |
| [普通日重复仍走任务完成并顺延截止](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L506) | `task-follow-recurrence-final6` |
| [1440 和 320 在周、月、日之间改配置并保留历史](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/task-routine-detail.spec.ts#L544) | `task-routine-schedule-final1` 的 .81 组、`task-routine-schedule-final2` 的候选组 |

`routine-progress-before2` 用 gate169 的两个独立账号复现周、月周期的覆盖。在浏览器没有实时连接时，第一人确实保存 4，另一人以相同配置修订的旧表单输入 2，服务端返回 200 并把 4 改成 2。日期按任务的 `Asia/Kathmandu` 时区计算，浏览器时区为巴黎。

`routine-progress-after3` 在 gate194 退出 0。1440 桌面周周期和 390 触屏月周期的过期写入实际返回 409，保存的 4 与本机输入的 2 都保留。首次显式核对读取注入 503，再次读取才显示服务器累计量，继续编辑是单独操作，点保存后才写入。周周期另模拟服务器已保存 3 并返回 200、浏览器随后失去回执。核对读到 3，未重发。月周期实际移除成员权限后的写入和读取都被拒，旧累计量清除，本机输入留在原对话框。对应目录含 `weekly-receipt-checked.png`、`monthly-checked-total.png` 与 `monthly-revoked-total.png`。

隔离接口让两人同时首次写入空周、空月，各只有一笔成功。漏传预期字段或修订收到 422，使用上一周或上一月日期收到 409。撤销后另一人重新达标，旧完成时间不能清掉新记录；新记录确实可在带正确预期时清除。新服务仍接受原请求。新前端只在 `/info` 明确声明 `routine_progress_guards` 时带上两个字段，完成时间保持服务响应精度。真实 .81 的 `routine-progress-legacy1` 周/月原请求均通过，`routine-progress-compat1` 在 gate169 用新前端验证没有能力位时只发送原有三个字段。旧服务保留原来的并发语义。

`gate194` 的服务构建和三项针对性 Rust 单测通过，`routine-progress-build2` 的 Vite、Worker、六项单测和 Svelte 零错误零警告通过。本轮使用 Chromium 合成角色和模拟触屏，未推进系统时钟实际跨周月，也未接实体设备。复跑可指定 `--legacy` 走 .81 API，或用早期候选加 `--observe` 观察旧行为。[隔离启动器](../../tools/rewrite/routine_progress.py) · [浏览器脚本](../../web/tests/routine-progress-race.mjs)

## 复验

```sh
export ASTERING_TEST_PROFILE=gate138
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 \
  python3 -Bu tools/rewrite/task_follow.py subscription "$ASTERING_LAB_DIR/<proof>" "$ASTERING_LAB_DIR/<web>"
```

使用同一个已冻结构建时可依次指定 `recurrence`、`deletion`、`deletion-list`、`deletion-neighbor`、`routine`、`routine-board`、`routine-reset` 或 `routine-eligibility`，每次以全新证据目录运行。跨日用例创建临近重置的每日周期，等待两个服务使用各自真实时钟跨越边界。真实设备、外部推送、系统通知和长时间调度另验。同期写入保护、历史跨周期与链接角色沿用独立契约。 [ROUTINE-CHECKS.md](ROUTINE-CHECKS.md)

`routine-detail` 复验账号默认时区下的每日启用、双击、撤销和单键，`routine-schedule` 穿越周、月、日三种配置。使用 gate194 与 `task-routine-detail-web2` 时，`task-routine-detail-build2` 的生产构建、Worker 类型、47 项单测和 Svelte 零错误零警告通过。

关联任务使用 `related-description` 运行双版对照，使用 `related-description-recovery --version candidate` 单独核对候选的回执故障。

正文连续写入、空保存、草稿放弃和刷新恢复使用 `description-transitions`，候选可再加 `--version candidate --engine webkit`。双版使用相同测试点和真实独立账号。拦截只阻断合成草稿的指定请求。另一账号以独立有效会话打开同一任务，只共享浏览器草稿存储，不沿用原会话 Cookie。

复制任务使用 `duplicate-recovery`。修复前构建加 `--observe` 运行会实际验证重复复制的旧行为。复验使用冻结 `project-background-web2` 和 gate169，生产构建、Worker 类型、25 项单测和 Svelte 零错误零警告见 `project-background-build2`。

## 2026 年 12 月 30 日　刷新后仍须核对复制结果

`new-task-before359a` 用交付包的静态文件和服务程序，在 1440 桌面及 390 触屏下让代理把真实 201 改成 503。原任务已有关联副本，首次点击又成功创建一份。在同一文档中仍受保护，刷新后原包允许重复写入第三份。复现时为 `duplicate-recovery` 另加 `--version candidate --observe-reload`。原有 `--observe` 仍可回看更早的同文档问题。

[标签页核对](../../web/src/core/writeReview.ts)在发送前保存与当前登录及操作绑定的不透明标记。标记中没有任务 ID、用户编号、SID、标题或正文。有效回执、已知拒绝或主动读回后完成核对才解除。访客、缺少 Web Crypto、禁用存储或空间不足时保留同文档保护，回执未知时提示先核对再离开。它不会自动重发，也不替代服务端幂等。其他标签页、设备、新登录和 .81 页面不保证看到这次提醒。

`review-task-359a-{chromium,webkit,firefox}` 使用 `opt357` 和 `pw359a`。每个引擎在两个宽度均验证发出前已有标记，丢回执后重开弹窗与刷新页面都先要求核对。第一次核对模拟 503，第二次查到两条真实关联，能打开已创建副本。只有一次实际复制。完成核对后清除标记，可以另起复制。Chromium 另用 .81 验证正常复制回执及新记录可读。
