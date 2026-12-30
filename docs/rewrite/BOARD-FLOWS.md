# 看板交互与拖排复测

对照 `.81` 的 `project-view-kanban-hierarchy.spec.ts`、`project-view-kanban-mobile.spec.ts` 和 `project-view-kanban.spec.ts`。旧流程分别检查同栏及跨栏父子上下文、标题可读性与移动后焦点、分页及读写权限。3.0 的既有验证见 [BOARD.md](BOARD.md)、[父子流程对照](UI-PARITY.md#e085e093e113-父子上下文与子任务预览)和 [Arona 看板排序](ARONA-LIVE.md)。

## 拖动预览

原实现逐个测量已挂载行来计算落点，并在每帧清空后重新设定放置标记。候选先命中指针所在的卡片行，只测该行和必要的下一行。指针在行间空隙或空白处时继续从已挂载行计算。放置标记仅在内容或坐标变化时更新。卡片尚未挂载的非空栏显示未加载提示。

同一份只读复本中按 A1、B1、B2、A2 顺序启动四次 `gate127`，前端 A 与 B 只差 [drag.svelte.ts](../../web/src/board/drag.svelte.ts)。采用地貌样本库 30 栏、10,000 张卡、每栏起始读取 25 张和紧凑布局。Chromium 153.0.8010.12 桌面 1366 × 1100 用鼠标，390 × 844 用 Chrome 触摸输入及 4 倍 CPU 降速模拟。排除一轮热身，每个宽度有五轮来回拖动。逐次断言上、下半卡片的指示线纵坐标，取消拖动后检查标记清除及零请求写入。

| 顺序 | 桌面行矩形读取 / 165 次 | 桌面 p50 / p95 毫秒 | 390px 行矩形读取 / 45 次 | 390px p50 / p95 毫秒 |
| --- | ---: | ---: | ---: | ---: |
| A1 | 1,095 | 11.1 / 17.3 | 165 | 29.8 / 69.1 |
| B1 | 250 | 13.0 / 17.4 | 70 | 31.8 / 70.1 |
| B2 | 250 | 3.5 / 17.3 | 70 | 30.9 / 57.1 |
| A2 | 1,095 | 12.6 / 17.5 | 165 | 31.9 / 56.7 |

读取行矩形次数在两个尺寸分别下降 77.2% 和 57.6%。桌面 p95 在 17.3–17.5 ms，390px 两个后跑样本的 p95 均更低，当前数据无法确认候选带来稳定的帧延迟改善。延时口径是原生 `pointermove` 时间戳到下一次 `requestAnimationFrame` 回调，受绘制节拍和输入派发影响。行矩形调用次数也无法直接换算成强制布局次数。测试量化已挂载卡片的拖动预览，实际写入另有浏览器流程，真实低端手机的体验仍待验证。

证据保存在 `$L/board-parity-drag3.{log,exit,hash}`，退出码为 0。每个次序 `board-parity-drag3/{1,2,3,4}/results.json` 保存原始汇总，并有 `drag-1366.png` 和 `drag-390.png`。人工查看同一触摸落点，拖动浮标和栏内指示线均可见；A1/B2 对应尺寸的截图文件逐字节相同。对照构建记录位于 `$L/board-parity-drag-build.{log,exit}`。

```bash
tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/board_parity.py drag \
  "$L/board-parity-drag-new" "$L/board-parity-drag-a" "$L/board-parity-drag-b" \
  "$L/board-parity-drag-b" "$L/board-parity-drag-a"
```

脚本使用新的输出目录，并校验四次构建目录符合 A/B/B/A。请先设置 `ASTERING_LAB_DIR=$L`、`ASTERING_TEST_PROFILE=gate127`，为 A/B 指定已构建的版本。浏览器测试脚本为 [board-parity-drag.mjs](../../web/tests/board-parity-drag.mjs)。

## 浏览器与服务端写入

- 1366px 下单栏 32 张卡。首次读取的 503 显示重试，第二页单独的 503 保留 25 张，键盘重试将焦点放在第一张新增的卡；End 和 Home 可继续定位。拖动第 32 张到第 29 张前，实际服务收到一次 `PUT`，重读第二页确认顺序，仍可访问加载范围。
- 行内标题保留在内存。看板读取 503 时编辑区域暂停，键盘操作没有发起额外写入；重读看板和目录成功后，同一标题草稿提交一次。模拟离线时关闭重试按钮，恢复连接会复核；明确 403 立即移除缓存卡片，成功重试才重新展示。另一授权客户端跨栏移动这张卡时，原页面重新读取后可在新栏用 F2 恢复草稿。
- 用 Alt+M 移到第四个已折叠栏目，到达后展开并聚焦实际任务。390px 的 Chromium 原生触摸在标题长按 600 ms 后继续竖向滚动，期间没有打开任务或拖排。320px 用 CSS 将根字号调到 200%，标题换行仍可见，页面无横向溢出。
- 目录读取返回 503 时保留已打开看板草稿并暂停写入。通过真正的共享权限修改将编辑者降为读者，恢复后的看板先更新权限，之后移除写入口。读者尝试键盘 F2、Alt+M 无响应，服务端拒绝该账号的跨栏 `PUT`，写者复读确认任务未移。撤销读者访问权后重载，旧卡不可见。
- 分组中两张同栏子卡显示外栏父项的上下文；键盘收起和展开可复原。将子卡移动到父卡所在栏后，该子卡接收焦点，剩余一张子卡恢复单独的父级路径显示。将另一张子卡标记完成会移至完成栏，父卡显示直属子任务 1/2。键盘聚焦家族后标题接收焦点，Escape 回到实际父卡。

使用隔离库、新项目、合成任务和实际 `gate127`。页面故障由测试控制首次、指定分页或目录响应，其余请求走真实 API。最终证据为 `$L/board-parity-flows7.{log,exit,hash}`，退出码为 0。截图位于该运行的 `1/`，包括 `draft-retained.png`、`unfolded-destination.png`、`touch-hold-and-scroll-390.png`、`read-only-320-text-200.png` 和 `cross-column-family.png`。`board-parity-flows-build5.{log,exit,hash}` 记录冻结构建、Svelte 零错误零警告和 26 个看板单测。实体设备、系统页面缩放和旧版语音导航未在这轮重放。

```bash
tools/rewrite/lab run flock "$L/interactive.lock" nice -n15 python3 -Bu tools/rewrite/board_parity.py flows \
  "$L/board-parity-flows-new" "$L/board-parity-flows-v5"
```

每次运行创建新输出目录。请为最后一个参数指定对应的前端构建，脚本保留其 manifest 哈希。执行步骤见 [board-parity-flows.mjs](../../web/tests/board-parity-flows.mjs)。

## E085 重叠筛选列与任务来源权限

`board-hierarchy-columns-base2` 使用 `.81` Go 与 gate169 Rust，两个独立临时库均通过。1440 Chromium 在真实规则列 `Open` 和 `All` 各显示同一张匹配卡，已完成卡只在 `All`，两列均无手动移动控件。实际完成子任务后，`Open` 移除卡片，`All` 保留它，父项显示两项均完成。`.81` 要等下一次看板读取才移除，候选在同一页面即时更新。

390 触屏通过真实个人筛选混合本人任务与读者项目的任务。两版允许完成本人的任务，保留只读任务及其状态，来源项目拥有者复读确认只读任务未改变。真实撤权后再次读看板，旧卡移除，而且原读者直接读取被拒。测试仅在临时库补入旧专案使用的手动列位置。证据各含 1440 规则列和 390 混合权限截图。使用 [board_parity_hierarchy.py](../../tools/rewrite/board_parity_hierarchy.py) 的 `--case columns`，参数为新证据目录和候选构建目录。未覆盖实体设备及其他引擎。

## E113 任务层级与解除关系

`board-hierarchy-relations-base2` 中 `.81` 的两种宽度可直接打开任一直属上级；修复前的候选只有无操作的 `Parents 2`，截图留在 `candidate/parents-in-list-1440.png`。候选列表为单项提供打开按钮，多项放在可展开的父项列表里。名称取自已授权关系。对源任务可访问、父项不可访问的旧关系，真实读取返回 403 或 404，UI 未显示名称或入口。

`board-hierarchy-relations-final3` 双版均退出 0。1440 键盘、390 触屏打开第二父项，候选按 Escape 返回来源标题。子项只出现一次，收起主要分组后普通关联保持在原层。标记孙项完成后，直接进度更新，中间任务维持未完成；320 及不同引擎未复跑。生产构建与类型检查见 `board-hierarchy-build3`，Svelte 零错误和零警告。使用同一 runner 的 `--case relations`。

同一 `relations` 用例在 `board-unlink-relations2` 双版 1440／390 补齐跨视图组合。列表中实际标记孙项完成，独立读取确认中间任务仍未完成。看板及表格的子项摘要均展开该孙项且地址不变。表格重载后仍显示同一完成数。只可访问现有项目的账号在使用实际被拒的第三父项关联时看不到私有名称。两版各附 `hierarchy-board-{1440,390}.png` 和 `hierarchy-table-{1440,390}.png`，均退出 0。

旧 [任务层级用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/task/hierarchy.spec.ts)要求从打开的看板详情解除父子关系，关闭后背景看板立即清掉层级标记，并在冷重载后保持。`board-unlink-original1` 的旧候选在点开卡内子任务摘要后误开详情。该轮 `.81` 使用的旧按钮测试定位器不存在，换用实际可访问按钮名称后通过。

`board-unlink-final1` 在隔离 `.81` 和 gate194 的 Chromium 1440／390 均退出 0。点开表格、看板内的原生子任务摘要可以看见子项。桌面 Ctrl 点击展开控件只切换摘要，Enter 正常打开。390 实际模拟触屏点击候选摘要的图标子元素，仍停在原看板地址。取消解除时两条关系记录和网络写入均未改变，确认后仅有一次 `DELETE` 204。Escape 回同一文档和原看板地址，候选保留原卡节点并复原标题焦点。看板立即清除这一对子项标记，冷重载及对应表格同样无旧摘要。两条原任务、任务所属项目、未完成状态和另一对无关任务的双向关系均由独立接口读回确认。

复跑使用 [board_parity_hierarchy.py](../../tools/rewrite/board_parity_hierarchy.py) 的 `--case unlink`。截图位于 `$L/board-unlink-final1/{legacy,candidate}/`，包含解除前表格、确认框及返回后的看板。相同候选资产 `board-unlink-web1` 的 `board-unlink-card-regression1` 验证两版正常点卡体、Ctrl 点任务编号实际完成和触屏点击仍可用。`board-unlink-build1` 构建、Worker 类型、Svelte 检查和 26 项单测退出 0，Svelte 零错误零警告。此链路未在实体触屏和非 Chromium 引擎上执行。

## E087 封面随滚动读取

`board-media-base2` 以 20 个真实 PNG 附件和 20 张任务卡对照 .81 与 Rust gate169。1280 × 500 和 390 × 844 中逐次向下滚。两版各请求 20 个预览，每张一次，实际解码成功；读者被撤权后请求预览被拒，重载看板不保留旧封面。旧版首屏请求 5／7 个，候选修复前分别为 4／4 个，包含视口外的虚拟行。

`board-media-paired1` 在同一个提交构建 A 和 B，唯一运行时差异为 `Cover.svelte`。四轮分别还原同一份合成数据库、上传同一份 PNG 并串行运行 Chromium。桌面原速，390 触屏模拟将 CPU 放慢四倍。候选将虚拟行封面首次请求推迟到真实滚动视口可见后。结果证据各含首尾截图、请求汇总和实际恢复截图。A1 与 B1 的两种宽度首屏截图逐字节一致。

| 顺序 | 1280 请求数、视口外请求数、首次解码毫秒 | 390 请求数、视口外请求数、首次解码毫秒 |
| --- | --- | --- |
| A1 | 4 / 2 / 769 | 4 / 1 / 1973 |
| B1 | 2 / 0 / 688 | 3 / 0 / 1799 |
| B2 | 2 / 0 / 700 | 3 / 0 / 2219 |
| A2 | 4 / 2 / 897 | 4 / 1 / 2133 |

候选初屏请求在桌面和触屏减少 50% 和 25%，四轮向下浏览仍各取满 20 个封面，虚拟行数量不变。首次解码为打开页面到第一张图片的真实解码确认，包含导航、接口响应及浏览器绘制等待。桌面这两轮较短，触屏一快一慢，样本不足以确认总体显示加速。候选预览仍使用 `private, no-cache`。隐藏封面后原对象 URL 在同文档已不可读，单次 503 只在用户重试时再次执行。所有四轮和候选生产构建均退出 0，Svelte 零错误零警告。样本不包含实机、无线网络或大尺寸照片。

第一次候选只读交叉回调的第一条记录。`board-media-batched-before` 在真实页面给封面交叉观察器一批先离开后进入的记录，旧候选漏读首屏，退出 1。最终构建读取末条记录，已开始的请求保持一次。`board-media-batched-final` 另送迟到的重复回调，1280 和 390 每个封面实际仍读取一次。`board-media-native-final` 在原生观察器下复验两宽，首屏为 2／3 次请求，视口外均为 0，两组累计均为 20。以上最终两次和 `board-media-build2` 均退出 0，Svelte 零错误零警告。无观察器时封面组件回退到直接读取，此分支未在整页测试中模拟。

```bash
tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/board_parity_media.py \
  "$L/board-cover-new" "$L/<candidate-build>" --version candidate --only-visible
```

另指定 `--coalesced` 可除去原生回调合批时机的不确定性。页面和图片仍由真实服务提供。证据目录含首尾画面、预览请求记录和手动重试截图。

## E086 触屏横滚后放下

`board-touch-final3` 和 `board-touch-repeat3` 使用 gate169，390 英文和 320 中文 Chromium 触屏、四倍 CPU 降速，两轮均退出 0。手指从卡片拖动把手到视口边缘使看板横滚，在第二列指定卡之前看到放置指示线。松手产生一次移动 PUT，真实接口回读卡位于目标卡前且仍未完成。同文档取消拖动，再拖到已达上限的第三列，提示已满，两次均无新增写入。脚本检查指针事件为浏览器受信任的触摸事件，以及手势结束时无详情弹窗、无意外导航。`board-touch-final2` 首次在 320 因脚本的移动坐标越过安全区失败。最终脚本在两列的可见交集内计算脱离自动滚动区的触点。截图位于证据目录的 `1/`，包括 `touch-drop-marker`、`touch-drop-stored`、`touch-drop-full` 的两种宽度。此回归针对候选触屏拖放。旧版独立用例使用列选择器，实体手机未测。

```bash
tools/rewrite/lab run flock "$L/interactive.lock" nice -n15 python3 -Bu tools/rewrite/board_parity.py touch \
  "$L/board-touch-new" "$L/<candidate-build>"
```

## E086 看板中的语音指令

`board-voice-before1` 使用真实 .81 和 gate169 的同类合成项目，六栏，两栏各 30 项。.81 在 390 与 1440 通过候选修复前的对照。旧候选在 390 输入「往下翻一屏」后报告此视图不支持语音控制，当前栏 `scrollTop` 仍为 0。截图为 `candidate/voice-column-down-390.png`，该轮候选退出 1。

最终实现从看板已有的当前栏标记定位纵向滚动区，同一看板上的列命令复用原有栏目按钮。`board-voice-final2` 两版均退出 0，测试脚本哈希前后一致。390 和 1440 实测从文字指令翻一屏、回顶部、定位最后一列及上一列、按名称选 Review、返回首列。候选另验证 Alt+J 获得输入焦点，切换到另一个有长列表的栏目后纵向命令只滚该栏，手动切栏后的相对命令按当前栏推进，即使地址仍有之前的栏目参数。首尾越界仍留在原栏。两版没有项目或任务写入，也没有调用模型意图端点。证据各含 `voice-column-down-{390,1440}.png` 和 `voice-column-review-{390,1440}.png`。此组用正式语音面板中的文字入口，未使用麦克风或外部识别服务。

`board-voice-build1` 的生产构建、Worker 类型和 Svelte 检查均退出 0，Svelte 零错误零警告。使用同一[双版脚本](../../tools/rewrite/board_parity_hierarchy.py)的 `--case speech` 可复跑。

## E087 普通周期任务拖入完成列

`board-recurrence4` 在 .81 和 gate169 的 1440 Chromium 均退出 0。按旧用例拖动每周重复任务进入完成列。两版移动 PUT 返回默认栏和仍未完成的任务，原页面未重新加载，实际读取只在默认栏找到该卡。新截止时间为完成时刻后一周，开始和结束日分别仍比截止时间早两小时和晚一小时。.81 的直接移动回执与回读在秒以下精度有差异，按同一秒窗口核对。读者可以继续读取任务，手工发出的移动 PUT 被拒。候选发送观察到的原完成时刻，按同一请求重放得到 409，复读截止日和完成时刻均无变化。候选运行时曾用页面重试入口恢复一次模块读取。截图保存在 `$L/board-recurrence4/{legacy,candidate}`，[双版脚本](../../tools/rewrite/board_parity_hierarchy.py)使用 `--case recurrence`。

## E087 描述标志与栏目计数偏好

`board-indicators-before1` 用实际接口清除 `frontend_settings.always_show_bucket_task_count`，再分别验证未设置和明确关闭。.81 在 1440 和 390 Chromium 都隐藏无上限栏的计数和仅含 `<p></p>` 的描述标志。修复前的候选在 1440 两处均显示，退出 1。初始截图为 `candidate/column-indicators-initial-1440.png`。两版均以有内容的描述和带容量上限的栏目作对照。

`board-indicators-after1` 使用相同步骤在 .81 与 gate169 各跑 1440 和 390，均退出 0。空描述和 `<p></p>` 无标志，有内容的描述仍可见。未设置或明确关闭时隐藏普通计数，容量栏继续显示 `2/10`。旧版在账户设置保存计数偏好，候选从看板显示设置直接开关。1440 按空格，390 触屏点按，开启后实际回读并在重载后显示 `3`，再关闭即隐藏。候选延迟第一次写入并立即再按空格，服务端只收到一份计数偏好的合并补丁。同时从另一客户端实际修改评论排序，回读确认评论排序、既有优先级及时间格式全都保留。候选没有把其他账户设置随开关写回。

截图位于 `$L/board-indicators-after1/{legacy,candidate}/column-indicators-{initial,enabled}-{1440,390}.png`。`board-indicators-build1` 的生产构建、Worker 类型、Svelte 检查和 29 项单测均通过，Svelte 零错误零警告。使用同一[双版脚本](../../tools/rewrite/board_parity_hierarchy.py)的 `--case indicators` 可复跑。此组不包含实体触屏或真实多人同时修改同一个计数值。

## E087 点按卡片与修饰键完成任务

`board-card-click-before3` 使用相同浏览器步骤对照 .81 和修复前的 gate169 候选。Chromium 1440 真实点击卡片留白后，旧版打开任务；按住 Ctrl 点击编号，服务端收到一次 PATCH，卡片进入完成栏。390 Chromium 模拟触屏点卡片留白也打开详情。旧候选前两步都没执行，退出 1。各有 `card-body-click.png` 和 `card-modifier-click.png` 记录。

`board-card-click-after2` 双版均退出 0。1440 验证点卡身和修饰键点编号，完成后原文档保留，实际任务状态及完成栏位置重载一致。390 的触屏点按打开原任务。候选另验证键盘 Enter 打开，关闭后焦点回标题；父项按钮仍聚焦对应父卡，移动按钮仍打开专用面板，普通点编号进入行内改名。改名时修饰键点卡体、截图预览遮挡下点击以及只读账号按住 Ctrl 点编号均无写入。只读账号仍可用 Enter 打开详情，真正回读显示任务状态未变。

`board-card-click-build2` 的生产构建、Worker 类型、Svelte 检查和 15 项看板单测均退出 0，Svelte 零错误零警告。使用同一[双版脚本](../../tools/rewrite/board_parity_hierarchy.py)的 `--case card-clicks` 可复跑。最终截图保存在 `$L/board-card-click-after2/{legacy,candidate}/`，候选附 `card-read-only-details.png`。同构建 `board-card-click-touch2` 用 390 和 320 模拟触屏及四倍 CPU 降速复验横向滚动后真实落位、取消及满栏。只有落位产生一次移动请求，拖动未误开详情。浏览器按 Linux 的 Ctrl 键验证修饰操作，触屏为 Chromium 模拟设备。

## E037 任务详情的极窄工具栏

使用相同测试与 gate169 构建前后对照。`board-task-toolbar-before4` 在 320 英文、中文及英文根字号 125% 测得工具按钮中心分别跨 49.59、49.59、51 像素，最后的定位按钮分到下一行。390 英文的五项操作已在同一行，订阅文字可见。基线退出 1，准确指向三个 320 组合。

`board-task-toolbar-after1` 退出 0。三组 320 的订阅、收藏、快捷键、复制标题和定位按钮中心均在同一行，五个按钮都处于视口内且高度至少 44 像素。只有任务详情在 360 像素及以下收起按钮文字。正向和反向 Tab 可让订阅按钮显示完整本地化提示，支持键盘空格取消订阅。三组都核对图标、`aria-pressed` 与真实接口的订阅状态同步。390 英文仍显示文字和原有单行工具布局。

`board-task-toolbar-build1` 的生产构建、Worker TypeScript、Svelte 检查和 25 项单测均退出 0，Svelte 零错误零警告。截图位于 `$L/board-task-toolbar-{before4,after1}/candidate/`，候选另有 `task-toolbar-focus-320-*.png`。使用[浏览器脚本](../../tools/rewrite/board_parity_hierarchy.py)启动 `--case toolbar --version candidate`，分别传入构建前后的产物复跑。测试使用模拟触屏和网页根字号，实体设备、系统字号和软键盘仍需验证。[Android 对照](ANDROID.md)

## E088、E103 列表边界与任务选栏

`board-parity-edges-initial4` 使用独立 .81 和 gate169，在 Chromium 双版退出 0。1440 的着色项目确有 `rgb(0, 219, 96)` 导航色点，同项目的任务行不使用该颜色。用 55 条真实任务验证第一页的上一页不可用，尝试按下时 URL 和任务读取都不变。第二页显示第 55 条且不再显示第 1 条。不存在的项目实际接口在 .81 返回 404，候选返回 403，双版页面均说明不可用并可返回项目目录。

同组从一个确实没有看板视图的项目打开任务，双版都不显示栏目选择。另一个手动看板的任务有 12 位夹具负责人。.81 在 1440 确认下拉菜单实际盖住移除按钮，用交叉区域的浏览器命中测试验证菜单在前，选栏后收起菜单。候选在 390 以原生选择框预选，预选阶段无写入。Tab 到确认按钮，按 Enter 后只发一次真实 PUT。从实际接口读取栏目更新和 12 位原负责人，两个版本都保持完成与日期动作。原生选择框的弹出界面由浏览器管理，候选检查正文按钮和键盘顺序。

使用[双版启动器](../../tools/rewrite/board_parity_edges.py)和[浏览器步骤](../../web/tests/board-parity-edges.mjs)复跑。日志与退出码在 `$L/board-parity-edges-initial4.{log,exit}`，两版截图位于同名目录。早期运行修正了侧栏初始折叠、真实 403 状态及旧下拉与负责人区域未交叉的夹具。真实设备上的操作系统选择面板仍未验证。

## E085–E087 · 旧用例的证据和剩余差异

| 旧用例 | 已实测或已实现的行为 | 剩余差异和验证 |
| --- | --- | --- |
| [E085 隐藏父级提示与折叠中搜索](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-hierarchy.spec.ts#L116) | `board-parents-after1` 双版关闭提示后卡片变矮、关系仍在、重载后保持。`board-long-groups5` 双版复验搜索时临时展开已收起的分组，未匹配上级只显示为参考，退出搜索恢复折叠。 | 候选从显示设置进入父级提示开关。列表的多个直属上级和来源授权另有 `board-hierarchy-relations-final3`。 |
| [E085 多列长层级](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-hierarchy.spec.ts#L138) | `board-long-groups5` 双版验证四列、28 个直属子项、跨分页折叠、父链、两张互为上级的历史记录、实际完成和移动、聚焦范围、排除数量及多层 Escape。 | 候选从移动对话框选择目标，旧版用原生选择器。候选按可见范围挂载卡片，验收并用显示位置、可访问列表项总数及独立服务端读取。 |
| [E085 重叠规则列和来源授权](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-hierarchy.spec.ts#L263) | `board-hierarchy-columns-base2` 已双版验证匹配卡同时在两列、无手动移动、完成后精确移除一处，以及混合来源权限和真实撤权。 | 候选完成后即时重算，.81 在后续读取更新。已测范围为 1440 规则列和 390 个人筛选。 |
| [E085 长中文标题](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-hierarchy.spec.ts#L327) | `board-long-groups5` 双版验证 390 共有长前缀的两个子标题及上级名称、三个约 44 像素的触点、聚焦标题和整板无横向溢出。候选另有 320 的 200% 网页字与只读卡片布局。 | 本组为 Chromium 模拟触屏，未接实体设备。 |
| [E086 语音导航](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-mobile.spec.ts#L56) | `board-voice-final2` 双版验证两个宽度的正式文字指令、首尾边界、单栏翻页和零业务写入。 | 麦克风、识别服务和实体设备不属于该看板测试。 |
| [E086 窄屏选栏、录入和阅读](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-mobile.spec.ts#L111) | `board-mobile-distance-final{390,320}` 使用双版模拟触屏，验证长标题、至少 43.5 像素的触点、折叠的第六栏随跳转及实际移动重新打开，用可见按钮只创建一条任务，两项均重载保留。候选实际直接拖放另有 `board-touch-repeat3`，满栏和取消不写。 | 旧版用原生选择器，候选通过栏导航和移动对话框。 |
| [E086 桌面移动和读者导航](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-mobile.spec.ts#L210) | `board-parity-flows9` 候选以键盘移到目的栏并回焦，实际链接达详情。`board-mobile-distance-finalreadonly` 双版 390 以真实成员导航六栏并保留长标题，无移动、设置或新增控件，独立删除请求拒绝。 | 实体设备未测。 |
| [E086 读取和建栏恢复](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-mobile.spec.ts#L252) | `board-parity-flows7` 已覆盖开板和翻页 503、保留先前卡片、键盘重试聚焦并回读。`board-lanes-after2` 实际慢建栏时关闭再进抽屉保留输入，只写一次，实际已写无回执时需核对。`board-lifecycle7` 合跑分页和第六栏目切换。 | 旧版通过导航去新建栏，候选通过抽屉进入，见下述实证。 |
| [E086 删栏后授权刷新](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban-mobile.spec.ts#L333) | `board-lifecycle7` 390 双版实际删第六栏，随后一次 GET 返回受控 403。清空旧卡后手动重试，显示剩余五栏及实际移回默认栏的任务。重载无已删栏目。 | 真成员撤权另外见 `board-lanes-after4`，本例限制为删除后刷新一次返回受控 403。 |
| [E087 建栏、限额、改名和删除](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban.spec.ts#L122) | `board-lifecycle7` 1440 和 390 双版连续实际建第六栏、配置容量 3、改名、重载再删并验证原任务编号与目标栏。 | 候选编辑栏目抽屉代替旧内联标题和下拉。 |
| [E087 完成及移到另一项目](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban.spec.ts#L275) | `board-card-click-after2` 双版点卡打开以及 Ctrl 点击实际完成，卡片移至完成栏，独立接口和重载均保留。用普通源看板复跑 `board-cross-project-final1`，1440 与 390 每版每宽一次移动，源五栏清原卡且其他五张不动，目标按原编号显示并保持收藏和完成状态，真实重载均正确。 | 旧版返回键回源看板，候选在确认和成功回执后返回。收藏列表另有[独立对照](PROJECT-VIEWS.md)。 |
| [E087 筛选、搜索与删任务](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban.spec.ts#L407) | `board-priority-query-final2` 双版 1440、390 先按旧 `s` 搜索确认真实删除与地址保持，再读旧 `filter=priority >= 4`。两张优先级 4、5 的原卡可见，优先级 1 隐藏，真实请求传出原规则，筛选零业务写入。 | 候选 390 先用栏导航定位目标栏后检查卡片。两个版本的桌面筛选入口均可见。 |
| [E087 封面、描述标志及计数](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-view-kanban.spec.ts#L462) | 真浏览器双版对照了单次封面读取、非空文字、空正文和空段落、未设或关闭计数、保留容量计数及打开后重载。 | 候选在同一看板显示设置中保存计数偏好，旧版在账户设置。共同验证的尺寸和模拟边界见上文。 |

## E086、E087 · 建栏回执丢失

`board-lanes-baseline2` 在隔离 .81 和 gate194 的 Chromium 双版退出 0。1440 和 390 在旧版正常建栏，各只有一笔浏览器写入。候选第一次建栏实际返回 201，浏览器丢弃响应。此时服务端已有一个栏目，候选虽显示未收到回执，仍允许立刻再次提交，最终服务端存有两个同名栏目和两个不同编号。证据目录含 `create-receipt-lost-{1440,390}.png`、`create-receipt-duplicated-{1440,390}.png`。首次运行的旧版移动选择器命中两项，候选旧提示的预期文本不精确，复跑修正定位后获得上述证据。

`board-lanes-after2` 用相同服务在 Chromium 1440 及 390 通过最终 .81 与候选复验。候选在写前记录有权读取的同名栏目编号。实际 201 回执丢失后，连续 Enter 及关闭再开保持一个请求与原输入。核对第一次读目录注入 503，仍需用户重试，第二次目录实际返回只增加一个同名编号，原来已经存在的同名栏目不会作为新结果。可定位已找到的栏目，或明确再建同名栏才会写第二次。等真实的慢建栏响应时关闭再进入抽屉，两宽都保留草稿，仍只发一次写入。

候选另验证写前读取 503 时没有写请求，明确 409 拒绝时显示失败，注入 500 时先核对；没有发现同名栏目仍按结果未知处理。390 的独立所有者真实撤下成员访问，成员的核对 GET 被拒，旧共享卡片清除，未显示结果和再次新建入口。关键截图为 `$L/board-lanes-after2/candidate/create-receipt-checked-390.png` 与 `create-receipt-access-revoked-390.png`。生产构建、Worker 类型、Svelte 零错误零警告、169 项单测见 `board-lanes-build2`，退出 0。

核对只读分页栏目信息，按精确同名筛选，并按当前文档的账号会话、项目与视图隔离。另一个客户端恰好同名新建时，名单提供候选编号供位点核对，不能证明原请求已提交。整页重载、跨标签页、实体设备和非 Chromium 未覆盖。[隔离启动器](../../tools/rewrite/board_parity_lanes.py) · [浏览器脚本](../../web/tests/board-parity-lanes.mjs)

`board-lanes-after4` 复验原双版并新增迟到的写前目录查验。1440 和 390 在同一文档从看板切换至列表，真实目录 200 在切换后才交付，原看板与新视图均未提交栏目创建。1440 另在已收到目录、尚未交给页面时从账号菜单真实换号。文档未重载，原私有看板消失，迟到 200 未触发写入。独立请求复查原看板未出现该列。`board-lanes-build3` 生产构建、Worker、169 项测试及 Svelte 零错误零警告。早期运行的换号判断只接受英文字样，修正为接受真实中文按钮并核对账号名称后，最终整组退出 0。

## E086、E087 · 第六栏生命周期和只读导航

`board-lifecycle7` 在隔离 .81 和 gate194 的 Chromium 1440 及 390 均退出 0。390 先加载第一栏第 25 至第 31 张卡片，定位实际末项，再新建并导航到第六栏。两宽各实际写入一次新建、设置容量为 3、改名及确认删除，重新读取验证名称与容量。删除前在该栏用真实 API 放置一条独立未完成任务。真实删除后仍可按原编号读取，已移动到默认栏且未完成。390 各版在删除后发出的那次看板请求收到受控 403，先清除旧卡，主动重试才显示剩余五栏。两宽重新加载后仍不见被删栏目。

`board-lifecycle-readonly2` 将真实只读成员放在独立新站点会话，两版 390 均退出 0。依次导航五个栏目，没有搬移、栏设置或新建入口，服务端拒绝该成员的删除请求，目录仍为五栏。旧版该账号真实界面使用中文，脚本按界面标签选择。早期同一旧站点连续登录触发 429，生命周期和只读导航从本轮起分开使用独立站点副本。截图 `$L/board-lifecycle7/{legacy,candidate}/` 含 `first-column-loaded-390.png`、`sixth-column-renamed-{1440,390}.png` 和 `denied-refresh-private-cards-hidden-390.png`。用[同一启动器](../../tools/rewrite/board_parity_lanes.py)的 `--case lifecycle` 或 `--case lifecycle-readonly` 及[浏览器步骤](../../web/tests/board-parity-lifecycle.mjs)复跑。触屏使用浏览器模拟。

## E086 · 切栏后续写未提交的栏目名

`board-column-draft-before2` 用 390 候选旧构建复现。实际从第 25 张读取到第 31 张，用可见提交按钮新增任务，并将长标题任务移到重新展开的第六栏后，输入准备新建的第七栏名称。通过关闭按钮给主板留出操作空间，再跳到第一栏后重开，新建栏输入变空。旧版在跳栏并重开原内联输入时保留同一未提交名称。

候选在同一看板保留未提交的栏名。关闭抽屉或按 Escape 后可继续输入，明确取消会清掉普通草稿。普通草稿存在当前看板内存，离开视图、换账号或者重载会结束该草稿。已经发出但没有回执的建栏仍须核对结果。权限或视图失效时，读回不会触发新写入。

`board-column-draft-final390b` 和 `board-column-draft-final320b` 在 gate194、Chromium 模拟触屏，对照 .81 的英语 390 和中文 320，均退出 0。初始长标题旁的移动按钮和列选项均可操作，栏目跳转控件最小为 43.5 像素。两个宽度均真实浏览第 31 张，从第二栏可见按钮新增一次任务，并切到折叠第六栏读回同编号卡片。第七栏从上一次关闭前保留的名称实际建成且仅一次写入。重载后两项新增和一次移动都可读。候选另验明确取消清除、按 Escape 关闭可恢复、手动重载清除。390 首趟浏览器定位自动滚动点到了邻近卡片，最终复验在栏内先滚到按钮，单独检测浏览器实际坐标命中后发真实触屏点击。

`board-column-draft-finalreadonly` 双版均通过 390 真实读者导航六栏、长标题与无写控件。独立删除请求拒绝且服务端仍为六栏。日志和截图在各自同名目录，两种宽度查看 `mobile-distant-titles`、`mobile-distant-moved` 和 `mobile-column-draft-saved`，只读查看 `mobile-readonly-last-column-390.png`。用[同一启动器](../../tools/rewrite/board_parity_lanes.py)的 `--case mobile-390`、`--case mobile-320` 或 `--case mobile-readonly` 复跑。生产构建、Worker 类型、26 个看板单测及 Svelte 零错误零警告见 `board-column-draft-build2`。真实设备仍待复验。

`board-column-draft-regression3` 双版 1440 和 390 退出 0。候选延迟读取期间关闭抽屉保留同看板草稿且只写一次，换视图后原输入清空且迟到响应零写入。实际同文档换账号后，新账号可写看板的新建栏从空白开始。390 真实撤销共享后读取拒绝、旧板移除，未重发前一已成功但丢掉回执的写入。另对照失败复核、相同名称的旧栏、明确再次创建、明确拒绝与未知结果。

## E087 · 在旧搜索地址下删除任务

`board-deletion2` 在隔离 .81 和 gate194 的 Chromium 1440 及 390 均退出 0。使用 `?s=Ferry#main-content` 进入五栏看板，选中第二栏的命中项。取消确认时任务实际可读，重新确认后只有一笔 204，独立读取返回 404。同列另一个命中项和一个未命中项仍存在。返回、重载及浏览器后退均保持精确的搜索地址与五栏，不再打开已删详情。390 重载后重新以栏目导航定位，验证保留的命中项。截图 `$L/board-deletion2/{legacy,candidate}/filtered-board-after-deletion-{1440,390}.png`。第一次验收在旧站重载时漏查可见重试入口，候选移动端也需要重新定位才会挂载非当前栏。最终旧版 390 使用一次页面提供的恢复按钮。使用[双版启动器](../../tools/rewrite/board_parity_edges.py)的 `--scenario deletion` 和[浏览器步骤](../../web/tests/board-parity-edges.mjs)复跑。

## E087 · 旧优先级筛选和普通看板跨项目移动

`board-priority-query-final2` 使用同一旧搜索夹具追加优先级 1、4、5，查看 1440 的筛选入口并打开原用例的优先级深链。双版 1440 和 390 都查询 `priority >= 4`，显示实际优先级 4、5 的任务，排除优先级 1 和刚删任务。筛选过程未写项目、视图或任务。第一趟脚本将页面启动的会话请求也计为业务写入，第二趟限定到这三种接口。截图为 `old-priority-query-after-reload-{1440,390}.png`。

`board-cross-project-final1` 用两版真实项目及独立数据库，在 1440、390 从普通手动看板的任务详情搜索目标项目。旧版选择后确认服务端响应并后退，候选显示目标编号并在用户确认后提交。每组仅一次成功写入，源看板五栏都没有原卡，同项目五个同组任务的编号集合不变。目标看板实际出现同一编号，收藏及未完成状态保留。两侧重载各自读回。每版有 `move-project-choice`、`move-project-source-clean` 和 `move-project-destination-reloaded` 两种宽度的截图。两组退出码均为 0。用[同一启动器](../../tools/rewrite/board_parity_edges.py)的 `--scenario deletion` 或 `--scenario project-move` 复跑。

## E085 · 看板上的其他直属上级

`board-parents-baseline1` 用 gate194 复现候选分组选项中的功能差异。已加载子任务只有一张卡，可看到直属进度，但缺第二上级名称。旧 .81 已显示名称，首次同组后段因两个父级链接同时匹配了测试选择器而退出 1。最终改用明确首项选择器并执行相同的授权检查。

`board-parents-after1` 在隔离 .81 和 gate194 的 Chromium 1440 及 390 均退出 0。两个已授权的实际父任务中，候选在子项的固定位置显示另一项名称，直接读确认私有第三项 403 或 404 且界面不出现该名称。子卡只出现一次。关闭提示后卡片实测变矮，重载后保持，真实任务的父子关系编号不变。重新开启立即出现提示，无全页横溢。截图为 `$L/board-parents-after1/{legacy,candidate}/board-alternate-parent-{1440,390}.png`。`board-recovery-build1` 生产构建、Worker 类型、77 项单测和 Svelte 零错误零警告通过。此组不包含多级分页的全部组合或实体设备。使用[同一启动器](../../tools/rewrite/board_parity_hierarchy.py)的 `--case parent-hints` 复跑。

## E085 · 聚焦范围、返回及长层级

原候选 `board-long-groups2` 在 1440 的四栏看板聚焦时给出通用的匹配数与隐藏数，缺载入总数、列内排除原因及上级任务入口。补入口后 `board-long-groups4` 又复现连续按两次 Escape 会把上级详情和任务组一并退出。.81 已可连续按键关闭详情并保留任务组。

最终 `board-long-groups5` 在隔离 .81 与 gate194 的 Chromium 双版退出 0。1440 共 37 张卡，第一栏第一页已加载 25 张子项，上级仅作为参考。折叠后读第二页，上级卡出现并保持折叠，进度显示 2／28；真实完成另一组的一项任务后仅该项移入完成列，父项仍未完成。聚焦时四栏共显示 4／37，第一栏说明 28 张卡不在该组。进入父项后连按 Escape 保留任务组，候选焦点回聚焦标题中的按钮。从标题退出后两版都回到原卡上的聚焦按钮。已折叠分组的搜索恢复、历史循环记录无重复、实际移动成功后目的卡聚焦、服务端顺序值不变，以及重载后的分组展开和新栏归属均通过。

390 模拟触屏验证父子长中文标题完整、三个触点实测至少 43.5 像素、聚焦标题和全页无横向溢出。桌面截图是 `long-family-scope-1440.png` 和 `moved-and-reloaded-1440.png`，手机是 `long-chinese-titles-390.png` 与 `long-chinese-focus-390.png`，证据位于 `$L/board-long-groups5/{legacy,candidate}`。`board-long-groups-build2` 的生产构建、Worker 类型、26 个单测及 Svelte 零错误零警告通过。使用[双版启动器](../../tools/rewrite/board_parity_hierarchy.py)的 `--case long-groups` 和[浏览器步骤](../../web/tests/board-parity-hierarchy.mjs)复跑。菜单行为按各版本真实界面运行，本次未测试实体设备。

## E086、E103、W070 · 筛选中移栏、返回卡片和撤权

`board-filtered-move-a3` 复现候选在 390 下点按打开任务，选择新栏目，写入成功并按 Escape 关闭详情。目标栏目已打开，原搜索和优先级仍有效，但浏览器把焦点交给了旧深链的 `#main-content`，没有回到已移动任务。候选现在在带片段的历史返回后还焦，浏览器已经将焦点留在其他控件时尊重该选择。

`board-filtered-move-c2` 在实际 .81 与 gate217 的 Chromium 390 模拟触屏中双版退出 0。四条合成任务的真实优先级和名称决定命中结果，确认后浏览器各发一次真实移栏写入，关详情和重新点开均保持搜索及优先级。候选带 `#main-content` 与无片段两种入口均回到正确卡片，无片段的详情使用 Escape 关闭。真实只读成员只能看已授权任务，直接移栏被拒。所有者撤权后，候选授权项目列表移除项目，旧版具体请求拒绝，另有两版单独的真实任务读取拒绝。只读与撤权步骤无成功写入。证据为 `$L/board-filtered-move-c2/{legacy,candidate}/`，生产构建、49 项单测、零 Svelte 错误和警告见 `task-mobile-build-c1`。用[同一启动器](../../tools/rewrite/board_parity_edges.py)的 `--scenario filtered-move` 和[浏览器步骤](../../web/tests/board-parity-edges.mjs)复跑。实体设备及其他引擎未测。

## W070 · 任务详情的关闭与页末跳转

在 gate245 的万卡合成项目打开任务详情，桌面页末跳转出现后，原构建把单键操作从仍获焦的关闭按钮转交给页末按钮。隔离 Chromium 基线在 1366 复现，关闭按钮按 `?` 无反馈，页末按钮会打开快捷键帮助。修正将焦点边界绑定到实际关闭按钮。

候选在 390 和 1366 验证关闭按钮上的 `?` 打开帮助，启用单键操作后 `E` 打开正文编辑器。桌面页末按钮上的 `?` 和 `E` 无快捷动作，Enter 滚到内容底部并将焦点交给目的标记。两宽关闭详情均回到原卡片，浏览器无业务写入。结果在 `$L/sol-board-close-keys-before1.log` 和 `$L/sol-board-close-keys-native2.log`，两次退出均为 0。

## 项目列表和看板的读屏导航

项目列表和看板用现有项目名作为一级标题。列表的完成、收藏和调整顺序按钮保留原行动名称，用所在行的任务标题作为读屏描述。内联修改标题时，描述仍引用已保存的标题。脱敏时隐藏行操作，项目名和任务名使用通用标签。

`accessibility-f` 在 gate245 的 Chromium 320、1366 两宽通过。可访问性树确认两种视图的一级标题与项目名一致，两个任务的完成和收藏按钮各读出正确任务描述。进入两种视图的脱敏模式后，可访问性树和名称属性中均查不到三个合成专名，浏览器文档标题为 `Astering`。同一构建的 1366 补测确认按 F2 进入内联更名、聚焦编辑器及按 Escape 取消后，完成与收藏始终描述对应任务，且没有业务写入。证据在 `$L/accessibility-f/{320,1366}-summary.json` 和 `$L/sol-board-ax-edit2.log`。使用[隔离启动器](../../tools/rewrite/accessibility_audit.py)的 `accessibility-f-web accessibility-repeat --strict` 参数复跑读屏核对。
