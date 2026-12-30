# 项目甘特、列表和表格

本轮以 .81 项目视图的浏览器用例为基线，分别起 Go 旧站和 gate138 Rust 候选。每组使用回环站点、独立的合成库、独立文件目录和合成账户。浏览器实测为 Chromium 1440 及 390 像素，触摸手势由 CDP 送入浏览器。服务端日期、顺序及权限经实际接口回读。人为控制的故障在下文单列。[旧版甘特](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-gantt.spec.ts) · [旧版列表](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-list.spec.ts) · [旧版表格](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-table.spec.ts)

## 甘特图

以手指在任务日期条横滑时，.81 的读者和编辑者都能横向查看日期，两次均无写入。修复前的候选拦截这个手势，两种权限都停在 138 像素处，编辑者的一次滑动触发一次真实日期 PATCH。`project-views-gantt-base1` 保存原操作。修复后由浏览器处理触屏滚动，读者从 76 滑至 150，编辑者从 76 滑至 145，均无写入。读者没有改期按钮，直发接口返回 403。编辑者通过至少 44 像素的排期按钮打开日期表单，明确提交后恰有一次写入。最终截图和退出码见 `project-views-gantt-candidate2`。

桌面两版均可用真实指针拖动日期条至稍晚的位置、保存并重载，原有工期保持。两版各自打开及关闭任务详情后，范围 `dateFrom`、`dateTo` 仍在原地址。3.0 另验证拖动中实时显示日期，独立截止点保持原值，Escape 取消零写入。另一事务真实修改起始日期后，原拖动收到 409，只发一次请求，另一事务的日期保持。首轮手机断言在浏览器的原生惯性滚动仍在进行时点按按钮，未能打开对话框。第二轮等待滚动停止后执行点按。[甘特实现](../../web/src/views/Gantt.svelte)

`project-views-gantt-final5` 在两个版本均退出 0。以 2027 年 1 月 25 日为页面时间，两版的默认范围包含具名的当月和次月。跨年地址 `2026-12-25` 到 `2027-02-05` 同时展示 2026 年 12 月、2027 年 1 月和 2 月。候选将月份放在原有 38 像素高的表头内，并在可见宽度不足的极长区间保留日期刻度。`candidate/gantt-month-headings-1440.png` 是实际跨年页面，候选再跑 390 读者及编辑者的手势和改期。旧版中文月名测试依据旧站输出的一月、二月；`project-views-gantt-final4` 首次使用候选格式匹配旧站，候选已通过而旧断言失败。

## 表格

`.81` 与候选桌面均启用优先级及结束列，再以 Ctrl 组合 `priority,title`。测试通过读取实际 GET 的排序字段和三个任务的行次，确认两条同优先级任务按标题分出先后。旧版桌面使用 Ctrl 或 ⌘，旧版触屏选择列时没有组合模式。候选 390 用户在列面板开启组合后，点按标题可添加次级排序，重开同视图仍保留两层排序。默认普通点击及原有修饰键方式仍可使用。候选还验证可滚动表格区域能获得键盘焦点并横向移动，触摸翻列按钮至少 44 像素。

修复前候选把 `all_day_end=2027-02-02` 直接显示为带排除注记的 2 月 2 日。现在与甘特和日程输入一起显示用户选中的末日 2 月 1 日，实际存储仍为 2 月 2 日。两版只读共享用户可从小屏查阅，真写请求返回 403，候选读者未继承另一角色的表格列偏好。`project-views-table-base2` 提供候选修复前记录。`project-views-table-final4` 两版均退出 0，另外验证隐藏完成状态列、按标题打开实际任务以及旧筛选和搜索地址。旧版表格标题进入独立任务页，候选标题打开当前视图中的任务抽屉。[表格](../../web/src/views/Table.svelte) · [排期日期](../../web/src/views/schedule.ts)

## 列表

`project-views-list-final2` 双版均退出 0。对指定项目的任务集合第一次读入加入 503，屏幕显示读取失败。去掉故障后点重试，真实 GET 成功才显示空项目。55 个实际任务分为 50 和 5 条，首页没有可用的上一页操作，可从第 2 页经浏览器返回首页。在修复前的候选 `project-views-list-final1`，手动翻页替换了原历史项，返回会跑到前一个项目。手动翻页现在保留上页地址，数据变化导致的页码自动收缩仍由原入口修正。

候选 390 按任务标题向上滑是原生纵向滚动且无写入。用独立的 44 像素抓手重排时，界面显示本页目标序号，松开后一次 PUT，重载仍在第七行。数字和位置针对当前页。键盘可打开本页调整菜单，移动请求遇到人为 503 时，保持原次序且无自动重试。重新按 Enter 后仅发一次确认的写入。两版只读用户均能读取共享列表，没有新增和排序手柄，直接调序被真实服务拒绝。[列表与调序](../../web/src/views/List.svelte)

## 列表拖动测量

基线为 `pw144-web`，优化后为 `project-views-v3`，共用 gate138。顺序为基线、优化、优化、基线。每次新建相同的 50 条任务，390 像素 Chromium 开启 4 倍 CPU 降速，把第 39 行向下拖 120 像素，共 12 个指针步进。预热一次后取五次，按 Escape 取消，每次都没有位置写入。脚本在浏览器内计数 `getBoundingClientRect()`，表中耗时是五次中位数。`listperf` 场景可复跑，基线需加 `--version candidate --observe`。

| 日志前缀 | 构建 | 每次 12 帧的行读取 | 行读取计时中位数 | 指针序列壁钟中位数 |
| --- | --- | ---: | ---: | ---: |
| `project-views-perf-a1` | 基线 | 497 | 6.0 ms | 319 ms |
| `project-views-perf-b1` | 优化 | 84 | 0.4 ms | 300 ms |
| `project-views-perf-b2` | 优化 | 84 | 1.8 ms | 278 ms |
| `project-views-perf-a2` | 基线 | 497 | 6.4 ms | 258 ms |

四轮退出码均为 0。二分查找把该拖动路径的行读取减少 83.1%，计时也下降。指针序列壁钟的结果重叠，最快的一轮基线比两轮优化都快，因此没有观察到稳定的端到端加速。`project-views-perf-{a1,b1,b2,a2}/candidate/list-density-390.png` 保留同一拖动的画面。该测量是单页 50 条，不等同于全项目首屏或 10,000 条项目性能。

## 截图隐私

`project-views-privacy-base1` 保存修复前的对照。.81 在 Chromium 1440 和 390 像素均通过示例预览和两种恢复。候选 1440 点同一操作后，只遮住当前视图中的项目与任务，账户入口仍可见，页面没有示例预览。画面为 `candidate/privacy-without-preview-1440.png`。.81 初次资源加载出现 `ERR_NETWORK_CHANGED`，由原页面提示重载一次后通过。

`project-views-privacy-final2` 的双版各退出 0。1440 和 390 的列表截图铺满页面视口，样例保留示例项目、任务和排序标识。候选在表格、看板与甘特也使用独立的固定样例。预览没有真实项目、描述、任务、草稿、可跳转链接或外部媒体。关闭或 Escape 回到同一文档和地址，候选焦点回到原工具栏按钮。两版提交前的草稿均保留，服务端任务说明不变，测到的业务写入和下载均为零。

`project-views-privacy-extra2` 在候选 1366 英文和模拟触屏 320 中文各跑列表和看板，退出 0。浏览器内账户按钮无法取得焦点，搜索和工作台快捷键无动作。另一会话修改已打开任务时，预览仍只显示示例，退出后读回新标题。320 看板用显示设置启动，返回后焦点回到显示设置。浏览器没有发出导出请求。断言针对网页视口，浏览器工具栏、操作系统录屏、实体设备及其他引擎未测。[双版预览断言](../../web/tests/project-views-flows.mjs) · [候选看板和列表断言](../../web/tests/ui-parity-privacy.mjs)

## 项目目录

`project-views-catalogue-base3` 在真实 .81 完成所有断言。旧候选首次打开空目录只有通用提示，且只有归档开关，首次加载把已完成项目列在活动项目中。保留了 `candidate/catalogue-without-empty-state-1440.png` 和 `candidate/catalogue-without-status-1440.png`。

`project-views-catalogue-final2` 双版均退出 0。测试用两个独立合成账户、五个真实项目核对活动、完成、归档和全部计数。完成且归档的一项出现在两类，全部只计一次。确认空目录与无匹配结果不同、子项目显示可见父项、按项目代号搜索、清除筛选后恢复全部，刷新仍保留所选状态。320 单列实测无横向溢出。共享读取的父项和子项都出现在读者目录；直接修改被服务端以 403 拒绝，撤销父项共享后重载两项均消失。候选按账户保存状态偏好，搜索文字仍只存在于本标签页内存。候选的六项项目目录单测和 Svelte 零错误零警告见 `project-views-catalogue-build1`。[目录实现](../../web/src/workspace/Library.svelte)

`project-views-virtual-catalogue-final3` 双版退出 0。用八个真实私人筛选和带真实星标的任务验证目录中的收藏与筛选分区。完成和归档不显示分区，全部可见。搜索同时覆盖正式项目和私人筛选，正式项目计数不含它们。渲染仅用已授权的目录清单，浏览器打开目录期间没有发出单个筛选读取，另一账号 API 读取实际返回 403。候选 320 只陈列六条，上一页地址和焦点在浏览器返回后恢复，入口高至少 44 像素。`project-views-virtual-catalogue-base1` 保存原候选缺少该分区的截图；旧版测试两轮使用文本定位器未命中可见的卡片链接，最终采用可访问名称。候选构建使用同日独立的导航品牌样式，HTML 功能断言只核对目录。类型检查零错误零警告，目录六项单测通过。[候选截图与启动器](../../tools/rewrite/project_views.py)

## 视图管理

`project-views-layouts-base2` 的 .81 通过键盘上移、刷新、下移、只读名单与删除。旧候选显示位置数字输入，缺少相邻调整按钮，留图 `candidate/layouts-without-adjacent-move-1440.png`。两版排序写入分别使用原 PUT 和候选带修订条件的 PATCH。

`project-views-layouts-final1` 双版退出 0。管理员在桌面用 Enter 上移，刷新后顺序保持。候选 390 点击下移时，代理先让 Rust 实际写入，再把回执替换为 503。界面要求重读，原按钮在此期间不能再次提交。人工重读确认为原顺序，无重放。两个版本均让 390 读者看到实际视图，服务端拒绝该读者改名。管理员删除视图后实际任务仍保留。候选在移动前保留手填位置的入口。16 项视图单测和 Svelte 零错误零警告见 `project-views-layouts-build1`。[视图管理实现](../../web/src/views/Layouts.svelte)

W065 的 `project-views-order-before1` 使用实际 .81 与 gate169，1440 Chromium 在旧版把第七项直接拖到首位，只有一次服务端写入，刷新保持。修复前的候选无拖动手柄，截图为 `candidate/view-order-no-drag.png`。候选拖动与相邻移动使用同一个顺序保存流程，拖动仅更新视图位置；落下前可见目标行的插入线。

`project-views-order-after2` 双版 Chromium 均退出 0，`project-views-order-webkit2` 候选也退出 0。候选有未保存表单时保留输入且阻止拖动，Escape 取消和拖动无效位置不落库。跨多行写入使用带原视图版本的单次 JSON Patch。另一次真实写入后遮挡回执为 503 时，禁止重拖，主动重读后展示后端顺序。键盘 Enter 相邻调整保留焦点，390 触屏仍可使用至少 44 像素的相邻调整，读者没有调整入口，服务端拒绝相同写入。`project-views-order-build2` 的构建、Worker 类型、16 项视图单测和 Svelte 零错误零警告均通过。截图在各证据目录下，包括 `view-order-drag.png`、`view-order-saved.png` 和 `view-order-receipt-lost.png`。

复跑使用 [project_views_order.py](../../tools/rewrite/project_views_order.py) 和 [project-views-order.mjs](../../web/tests/project-views-order.mjs)，传入新证据目录和构建目录。候选 WebKit 可指定 `--engine webkit --version candidate`。浏览器中真实鼠标触发桌面拖动，390 使用模拟触屏相邻按钮。此次没有实机数据。

## 项目背景

`project-views-background-final5` 双版 Chromium 1440 和 390 像素均通过。从项目菜单进入设置，上传本机合成 PNG，实际背景接口回读的字节与文件一致。关闭设置后重载项目，项目背景仍可见。进入目录后确认旧版卡片背景、新版展开的项目预览均显示该图片。实际移除后，两个页面重新打开均没有旧背景，项目接口也不再返回背景信息。候选确认框取消时原图仍可见。移除前后的截图为 `background-{before,after}-removal-{1440,390}.png`。首次脚本的旧关闭按钮定位过宽，随后也误选了目录中多个项目标题；最终使用页脚按钮和真实项目标题。图片来源是本机上传，外部图源另见[媒体流程](MEDIA-FLOWS.md)。

`project-background-before3` 在修复前的候选 Chromium 1440 与 390 均复现覆盖。服务端真实接收上传并回 200，另一客户端保存不同图片后，原浏览器收到一次合成网络中断。旧界面自动更新到后来的版本，仍允许应用原图，第二次 200 覆盖了后保存的图片。两次更改均对实际接口返回的图片核对字节。

`project-background-after3` 在相同 gate169 与两个视口退出 0。选图及打开移除确认时各保存当时的版本。上传回执不明后暂停所有写入，重复 Enter 不重发。第一次核对经注入的 503 失败，再点一次读回真正的当前背景、逐字节核对预览，键盘焦点回到当前背景标题。此前的预览被撤下，用户再次明确选图才能写入。两个视口还在另一页换图后从旧确认对话框尝试删除，真实 412 保住新图。390 实际撤权后上传和核对均返回 403，清除题名、预览及对象 URL，返回项目目录可用。[浏览器脚本](../../web/tests/project-background.mjs) · [隔离启动器](../../tools/rewrite/project_background.py)

`project-background-build2` 的构建、Worker 类型、25 项后台与任务单测通过，Svelte 检查零错误和警告。折叠重读和权限证据位于同名截图中，包括 `candidate-awaiting-check-390.png`、`candidate-checked-background-390.png` 与 `candidate-revoked-writer-390.png`。新竞态只在候选和本机图片重演，旧版普通上传移除沿用 `project-views-background-final5`。另一次复跑 `project-background-original1` 的旧版在返回目录时遇到 `ERR_NETWORK_CHANGED`，候选两种宽度通过。真实第三方图源、设备及后端写入幂等不在这轮范围内。

## 项目新建的回执恢复

`project-entry-before1` 在 gate169 的旧候选 Chromium 1440 目录内新建和 390 直达路由都复现重复创建。项目 API 实际返回 201，浏览器代理随后中断该回执。再次提交相同名称后又收到 201，授权目录出现两个不同编号。.81 在两个尺寸正常创建并进入实际项目。

`project-entry-after2` 的双版均退出 0。候选丢失真实 201 后，在同一页面退出并重开项目表单，再提交相同名称、代号和父项目时只恢复核对，未发送第二个 POST。第一次明确查询返回合成 503，表单和重试入口保持；再次点击才从真实授权目录读取，打开正确项目，另一账号请求返回 403。结束核对后可创建不同项目，原名称只有一个实际项目。核对列出相符的项目供查看，页面不把同名结果当成丢失回执。状态限当前页面的登录会话。整页重载、其他标签页与跨会话幂等不在本轮范围。

候选构建 `project-entry-build2` 的 Vite、Worker、6 项相关单测和 Svelte 零错误零警告均通过。手机截图为 `project-entry-after2/candidate/project-{awaiting-check,checked}-390.png`。复跑脚本接收独立证据目录和构建目录，传入 `--observe` 可在早期候选复现原行为。[浏览器脚本](../../web/tests/project-entry-recovery.mjs) · [隔离启动器](../../tools/rewrite/project_entries.py)

## E090 · 项目视图与设置返回

`project-view-return-baseline` 中，Chromium 1440 和 390 像素的 .81 回到上次明确选中的表格。早期候选仍停在 `/projects/:id`，显示账号默认视图。`project-view-return-after2` 双版均退出 0。重新打开裸地址后回原表格，候选数据请求也只指向该视图。候选保留 `?task=` 和片段，Back 一次即回上一条历史项，不必再次经过裸地址。桌面同文档真实换号，新账号先从自己的默认视图进入，在有效共享下仍可明确打开表格。真实撤权后再次打开裸地址不会跳转或显示原任务。390 实际删除已记忆的视图，限制该存储项写入后仍可进入当前默认视图和读到原任务。

浏览器按当前站点及登录账号记住最多 32 个项目的视图编号。只有当前授权项目返回的视图可作为回落目标，已指定的视图优先。搜索、筛选、标题、任务及片段不进入这项持久偏好。存储不可用时在当前登录会话保留可用选择。[视图记忆](../../web/src/views/memory.ts)

`project-lifecycle-c2` 复现候选直接打开删除页后，取消跳到 `/projects/undefined`。删除及复制表单的取消按钮传入点击事件，外层把它误作新项目。修复后 `project-lifecycle-c8` 双版均退出 0。1440 和 390 像素直接打开编辑取消、拒绝及确认放弃草稿、直接保存及经项目菜单改名，真实读回一致。原名称从项目标题、侧栏和最近项目消失。另开已登录标签直达删除确认，点击取消返回有效项目且项目仍可读。候选复制确认框可关闭，最后两版明确删除均只写一次，兄弟项目仍在。截图包括 `project-renamed-in-title-and-rail-{1440,390}.png` 和 `project-direct-delete-return-{1440,390}.png`。

`project-archive-c8` 双版 1440／390 均退出 0。从项目菜单进入归档，取消零写入，确认后仅一次成功写入，保存的任务仍可阅读且不再能新增。两版各自截图 `project-archive-confirmation-{1440,390}.png` 和 `project-archived-task-read-only-{1440,390}.png`。旧版在首轮对话前出现一次站内资源加载重试，点击后继续，归档写请求次数不变。

`project-view-return-settings-before1` 的 .81 通过。在已有裸地址回落逻辑的候选，从表格进项目信息再进编辑，点取消仍错误地回账号默认看板。修复后 `project-view-return-settings-final2` 双版退出 0。在 1440 和 390 明确打开看板、表格，再各自从裸入口回到原视图；经设置取消也回到原表格。任务深链、另一账号、已删除视图和存储受限断言一并复跑。`project-view-return-build2` 的构建、22 项视图及路由单测通过，Svelte 报告零错误零警告。Vitest 读取旧版生成代码时仍报告独立源副本缺少旧 Vue tsconfig。[设置返回](../../web/src/workspace/ProjectEntry.svelte) · [浏览器操作](../../web/tests/project-entry-recovery.mjs)

| [旧 E090 用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project.spec.ts) | 双版证据 |
| --- | --- |
| 第 18 行新建，第 32 行记住上次视图 | `project-entry-after2`、`project-view-return-settings-final2` |
| 第 49 行各入口同步改名，第 81 行删除，第 101、112、132 行直开编辑保存、取消和留稿，第 145 行直开删除取消 | `project-lifecycle-c9`，桌面和触屏均持续核对原项目与兄弟项目。候选保存后以实际数据回读替代旧通知文案断言。 |
| 第 160 行归档，第 175 行背景上传与移除 | `project-archive-c9`、`project-views-background-final5`。背景是案例中的本机 PNG。 |
| 第 235 行读取全部十个项目 | `project-catalogue-c11` 两版均退出 0。1440／390 各检查十个实际项目及末项滚动定位。截图为 `project-directory-complete-{1440,390}.png`。C9 和 C10 各有一版因驱动按错链接结构失败，C11 使用两版各自的标题定位。 |
| 第 246、287、365、375 行归档开关、状态与搜索、320 单列、欢迎空状态、完成归档重叠 | `project-views-catalogue-final2`，另验真实只读及撤权。 |

项目专项在 gate217 可用 [隔离启动器](../../tools/rewrite/project_entries.py) 传入新证据目录、构建目录及 `--view-return`、`--lifecycle`、`--archive` 或 `--catalogue` 分别复跑。使用 Chromium 1440 和 390 模拟触屏。

## 侧栏个人筛选与收藏

`project-views-filter-rail-base1` 的 .81 通过侧栏收藏、刷新与取消。旧版在收藏分组及原位置同时显示该条目。早期候选的授权项目集合已返回本人筛选，从项目目录打开侧栏仍无此入口，保留 `candidate/filters-rail-missing-1440.png`。最终 `project-views-filter-rail-final3` 双版退出 0。候选保留一个可操作条目，收藏置于该分组前方。

候选桌面打开侧栏时没有额外读取单个筛选。Enter 收藏仅一次 PATCH，焦点保留，刷新和返回项目目录后验证持久状态。打开筛选显示当前项；截图隐私模式卸载整段个人筛选，退出时恢复。实际取消收藏返回 200，浏览器代理随后丢弃回执。再次触发没有新的 PATCH，主动刷新才从服务端显示已取消。另一账户直接读取返回 403；实际删除筛选后，收藏操作的前置读取发现 404，即清除入口，未再写入。

候选 320 像素模拟触屏只陈列六条，关闭并重新打开移动导航保持第二页，星标按钮高 44 像素。收藏后跳至新位置，并实际回读。随后在同一文档中记住并切换到另一账户，新账户的中文导航没有前一账户的筛选。桌面及移动截图保存在 `project-views-filter-rail-final3`。构建的 Svelte 检查为零错误零警告，18 项筛选单测见 `project-views-filter-rail-unit1`。移动触屏未用真机。[侧栏筛选](../../web/src/filters/FilterRail.svelte) · [旧版侧栏用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/saved-filter-favorite.spec.ts)

## 个人筛选的父子任务

`project-views-saved-hierarchy2` 双版均退出 0。使用真实关系和筛选读入列表，1440 只匹配父任务时，未匹配的子任务显示在父项下且只有一行。320 只匹配子项时，该子项作为一条顶层记录，未匹配的父项不可见。两组刷新后都保留断言，另一账号直接读取私人筛选返回 403。测试显式打开列表视图，避免候选使用账号偏好的其他视图。已授权子项能否显示私有父项名称另由候选层级脚本验证。[旧版个人筛选父子用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/saved-filter-subtasks.spec.ts) · [跨项目父子关系](../../web/tests/ui-parity-hierarchy.mjs)

## 收藏、个人看板与源项目的更新

`project-views-cached-projection3` 与 `project-views-cached-projection4` 的 .81 通过完整的 1440 桌面流程。候选相同场景的最终 `project-views-cached-projection5` 退出 0。两版从实际收藏列表改标题，刷新后保留。再从实际个人筛选看板编辑，收藏列表、源看板和个人看板的授权接口均读到新标题。直接从源看板移动到另一项目后，原看板客户端与服务端均移除原卡，收藏仍在。刷新收藏及重进原看板再次核对。截图为 `favorite-edit-1440.png`、`saved-board-edit-1440.png`、`favorite-after-move-1440.png`。

旧用例另用数据库夹具为收藏项目 `-1` 建立手动看板。早期候选仅允许三个内建视图，读该夹具返回 403。2026-12-29 的 gate169 与 pw168 联测通过。用 `tools/rewrite/lab run python3 -B tools/rewrite/project_views.py projection "$ASTERING_LAB_DIR/projection-review" "$ASTERING_LAB_DIR/pw168-web" --version both` 在两个临时库复验，输出目录每次使用新名称。记录 `proj169b` 中两版在编辑后都直接读取手动栏目里的任务并验证移动结果。候选还对照内建列表以及 [收藏看板权限用例](../../tools/rewrite/favorite_projection.py)。

收藏仍只有列表、甘特图、表格三个内建入口。兼容读取已存手动栏目的前提是全部栏目均可归属当前登录用户。未归属、混合作者、他人视图、无栏目、规则看板和非用户身份均不开放。即使任务排过位置，仍须同时满足本人收藏和来源项目可读。测试覆盖另一用户收藏同一任务、取消收藏、撤销共享后残余映射、分页统计和拒绝写入。

[旧版伪看板缓存用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/task-cache-pseudo-boards.spec.ts) · [候选缓存与第二页](../../web/tests/ui-parity-projection.mjs)

## 复验方式

### W065 项目视图表单

| 操作 | .81 和候选实证 |
| --- | --- |
| 创建列表、输入普通文字、编辑类型和筛选 | `project-views-forms-search-final`。1440 像素创建列表，普通文字通过服务端保存为 `filter.s`，真实任务查询返回两条匹配任务。320 像素重读同一视图，改为表格并改用截止日期与优先级规则，关掉包含空值后查询只返回一条。再改为甘特图、启用包含空值并刷新核实。每版三次写入，候选旧构建把普通文字作为表达式提交并返回 422，见 `project-views-forms-search-a.log`。 |
| 校验失败、保存前断线、成功回执丢失 | `project-views-forms-recovery-confirmed`。320 像素输入无效日期表达式，真实服务拒绝，.81 返回 400，候选返回 422。代理阻断下一次请求，返回 503，独立客户端确认服务端仍为旧值。候选先重新读取、保留草稿，用户再点保存，.81 直接保留草稿供显式重试。首次给视图设置非空筛选，保存真实返回 200，代理丢弃成功回执。候选点击重新读取确认标题及规则，.81 刷新页面确认。真实回读没有重发写入。 |
| 新建列表视图成功后丢失回执 | `project-views-create-receipt-b.log` 退出 0。390 触屏的项目管理员在私人项目新建列表视图并设置 `priority >= 3`，两版的真实服务均返回 201，代理把浏览器收到的响应替换为 HTML 503。候选暂禁保存，取消重新读取时保留表单，用户再次明确选择重新读取后找回已保存视图。旧版手动刷新后找回。两个账号独立读回一个相同 ID、标题和筛选规则，各只发送一次 POST。截图在 `project-views-forms-create-receipt-b/{legacy,candidate}/`。 |
| 独立成员失去私有项目权限 | 同一恢复流程中，原项目拥有者撤销另一登录账号的管理员授权。已打开表单的另一账号尝试改名，两个服务都返回 403，服务端保留原视图。新版立即隐藏表单和旧视图名称，旧版刷新后清除。恢复流程每版五次写入尝试，含拒绝与模拟网络故障。 |
| 原本没有筛选条件的视图，两端同时首次写入 | `project-views-forms-concurrent-a`。1440 的拥有者和 320 的管理员在原过滤值为空时各填一条不同规则，两次浏览器请求到达后同时放行。旧版间隔 58.7 ms，两次都返回 200。候选间隔 22.5 ms，分别返回 200 与 409。回读精确匹配成功端的规则，失败端保留本地编辑、提示重读并禁用再次保存。真实候选请求均断言 PATCH 的更新戳和空筛选值。Rust 在锁住项目和视图后比较更新戳，保存时间使用 `clock_timestamp()`，真实回执含小数秒。本用例没有修改数据库时钟或人为造出完全相同的写入时间戳。 |

截图在上述证据目录内，分别为 `view-list-search-saved-1440.png`、`view-gantt-filter-reloaded-320.png`、`view-before-retry-320.png`、`view-after-confirmed-read-320.png` 和 `view-after-revocation-320.png`。最终候选布局另见 `project-views-forms-search-visual`，窄屏规则可以完整换行显示。候选表单可分别编辑文字搜索与规则。恢复组的 .81 初次读取因 Chromium 网络变化显示重新加载入口，重试该次只读导航后通过。截图与操作使用 Chromium 及模拟触屏，未实测物理设备和多指触摸。看板规则及拖动见此前独立用例。

冲突提示截图见 `project-views-forms-concurrent-visual/candidate/same-second-view-conflict-1440.png`。第二次候选运行由另一端先提交，真实结果为 409/200，仍仅保留成功端的规则。

`project-views-create-receipt-focus-before.log` 在 390 证实重读按钮失焦，`project-views-forms-create-receipt-b/candidate/view-first-create-missing-receipt-390.png` 显示吸底保存栏盖住错误提示和重读按钮。布局先修复后的 B 轮在 320 放大字号时触发项目目录重读 503，整个视图设置被卸载，见 `project-views-forms-create-receipt-focus-b/candidate/failure.png`。最终 `project-views-create-receipt-focus-c.log` 退出 0。390 × 900 原字号、320 × 740 和 768 × 360 的 200% 根字号都从真实 201 换成的 HTML 503 恢复，重读按钮获得焦点、位于视口内且点击点无遮挡。窄屏和低屏表单底部随正文滚动。320 的首次显式单项目 GET 又被替换为 HTML 503，恢复区仍在，输入值保留，再次明确点击后确认服务端唯一列表视图，从未重发 POST。实图见 `project-views-forms-create-receipt-focus-c/candidate/view-first-create-{missing-receipt-390,reload-failure-320,missing-receipt-768}.png`。

`project-views-recovery-isolated-c.log` 双版退出 0，回归原有编辑恢复。候选真实权限撤销后的写入和单项目重读均被拒绝，旧草稿及私有视图名消失；普通 503 重读失败只阻止再次保存。真实保存后丢失 200 的恢复依然只重读，已提交的标题和规则可查。`drive-views-layout-b-type.log` 为 0 错误、0 警告，构建成功。视口与大字号由 Chromium 模拟。

```bash
export ASTERING_TEST_PROFILE=gate224
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_views_forms.py pw237-views project-views-forms-search-new search
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_views_forms.py pw237-views project-views-forms-recovery-new recovery
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_views_forms.py pw237-views project-views-forms-concurrent-new concurrent
export ASTERING_TEST_PROFILE=gate245
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_views_forms.py drive-views-layout-b project-views-forms-create-receipt-new creation-receipt
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_views_forms.py drive-views-layout-b project-views-forms-recovery-isolated-new recovery
```

### 既有视图验收

已准备隔离实验室、gate138 和候选生产构建后，在仓库根执行。下列目标目录应尚不存在。可选择 `table`、`list`、`gantt`、`privacy`、`catalogue`、`background`、`layouts`、`filterrail`、`hierarchy`、`projection` 或 `virtualcatalogue`。仅复验一版可加 `--version legacy` 或 `--version candidate`。

```bash
export ASTERING_TEST_PROFILE=gate138
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_views.py gantt "$ASTERING_LAB_DIR/project-views-gantt-repeat" \
  "$ASTERING_LAB_DIR/project-views-v4"
```

前端清单和脚本 SHA-256 随日志记录。双版及候选运行的截图在同名证据目录下。仅对 .81 自己显示资源加载失败入口的情况，启动脚本允许一次页面重载并记录。没有使用真机、实体读屏器、生产数据或真实用户账户。分钟级网络抖动、多人同时写入列表顺序、其他浏览器及全部旧列偏好组合尚未覆盖。[本轮启动器](../../tools/rewrite/project_views.py) · [操作与断言](../../web/tests/project-views-flows.mjs) · [既有多引擎视图与层级](VIEWS.md)

`project-views-build4` 的前端生产构建、Svelte 检查和视图单测均通过。Svelte 报告零错误零警告，15 项视图单测通过。

## E167 · 360 像素的导航与四种项目视图

按[旧测试第 98 行](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/user/settings/tcy-mobile.spec.ts#L98)在 360 × 800 模拟触屏重跑实际 .81 与 gate245。`project-views-mobile-pages-b.exit=0`，Chromium 双版均通过。从首页触摸实际导航按钮，打开站点抽屉，从中进入阿罗娜，保留原文档并显示输入框。然后访问项目目录及同一真实项目的列表、甘特、表格和看板，四种视图都找到同一已保存任务。独立任务链接中核对确切标题，打开通用设置后再次访问相同任务，独立读取确认标题保持。两个浏览器路径均无业务写入。合成项目和任务由各自临时库的 API 建立。

两版首页、打开的导航、阿罗娜、项目目录、四种视图、独立任务及通用设置这十个页面或状态的外层滚动宽度均为 360 像素。候选甘特及表格可在各自区域内横滚。截图分别位于 `project-views-mobile-pages-b/{legacy,candidate}/mobile-pages-*-360.png`。A 轮首次使用不同界面的英文标题定位，分别在旧版的账户语言和候选的助手标题结构失败，B 轮按真实抽屉链接及输入区切换验证。此例不涉及系统菜单、安装或实体设备。

```bash
export ASTERING_TEST_PROFILE=gate245
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_views.py mobile-pages "$ASTERING_LAB_DIR/project-views-mobile-pages-review" \
  "$ASTERING_LAB_DIR/board/bundles/board-task-read-earlier-a2"
```

## 2026 年 12 月 30 日　新建项目回执丢失后刷新

`new-project-before359a` 的 1440 和 390 在原自用包中均复现。服务器返回真实 201，浏览器未收到回执。关闭后在当前文档重新提交会要求核对，同标签页刷新后重复输入相同标题却又创建了项目。

[创建表单](../../web/src/workspace/ProjectForm.svelte)复用[任务复制的核对标记](TASK-FOLLOW.md#2026-年-12-月-30-日刷新后仍须核对复制结果)。用提交时的标题、标准化项目代码和上级项目匹配，按登录隔离，浏览器仅保存不透明标记。旧页面未预留标记的操作仍应人工核对。该保护只拦截当前标签页内匹配的操作，未提供跨标签页、跨设备的唯一性约束。

`review-project-359a-{chromium,webkit,firefox}` 使用 `pw359a` 和 `opt357`。两个宽度在三个引擎分别核对了请求前标记、关闭重开、刷新、列表首次失败再读取、已存项目链接、其他账户拒读和结束核对后另建项目。原项目只有一份，明确成功后不留标记。Chromium 另测了 .81 正常创建。复验运行 `tools/rewrite/project_entries.py` 时传入新证据目录、构建目录、`--version candidate` 和 `--engine`。复现修复前的刷新问题再加 `--observe-reload`。
