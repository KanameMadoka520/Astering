# 星图旧测试逐项对照

键按旧文件中声明顺序编号。E023 有 18 组，其中第 07 组分别在 1440 和 320 像素运行。E024 的 22 组包括 7 组历史操作。实证栏使用[流程证据](COMPASS-FLOWS.md)中的编号或现有浏览器取证目录。尾项栏的「—」表示已有证据覆盖这一组的业务操作。样式或文字变化单列，设备模拟与临时故障会明确标明。

## 书库 · W041–043

旧断言见[书库测试](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/compass/library.spec.ts)。

| 键      | 旧步骤                                                     | 已有实证                                                                                                              | 尾项                          |
| ------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| E023.01 | 空账号通过欢迎页快速建私人星图，五类起笔，再进打开已建空间 | library-navigation H/J，欢迎隐私说明、五种入口、真实创建、再次进入仍只有一个空间。候选模拟丢失回执后重读，零重复 POST | —                             |
| E023.02 | 未记忆时首选私人空间，切到团队后根路径记住团队空间         | library-navigation H/J 和 space-switch-c，分别验证首选私人、打开团队并记忆、独立账号只看到获授权的空间、撤权后回私人  | —                             |
| E023.03 | 查询、分类和排序写入地址，刷新及后退仍有效                 | library-fix-d2 合并筛选、320 中文搜索及 Escape。library-navigation H/J 点分类/标签深链，后退，修改排序后刷新仍在      | —                             |
| E023.04 | 分类和标签交集，逐一移除筛选 | `library-tails B` 双版用实际分类和标签选项验证交集、重载后保留、依次清除并恢复行。候选在筛选面板提供键盘和触屏快捷选项 | — |
| E023.05 | 越界页回落                                                 | library-fix-d2                                                                                                        | —                             |
| E023.06 | 新筛选等待时保留旧结果及 busy，完成后回读                  | library-fix-d2 320、1366，各一次读取                                                                                  | —                             |
| E023.07 | 1440 和 320 离线换分类，在线恢复 | `library-fix-d2` 覆盖 320；`library-tails B` 双版 1440 实际浏览器离线保留旧列表，在线后成功读一次所选分类 | — |
| E023.08 | 首次读失败、提示重试、恢复                                 | library-recovery-b，路由模拟响应失败                                                                                  | —                             |
| E023.09 | 已访问分类立即显示，其间后台刷新                           | library-recovery-b，慢请求受控                                                                                        | —                             |
| E023.10 | 缓存刷新失败保留旧行，手动重试                             | library-recovery-b，真实回环读中模拟 503                                                                              | —                             |
| E023.11 | 三条置顶、文字采用题记/副标题/正文开头、按序进入文章       | library-navigation H/J 验证题记优先、无题记看副标题、只含正文取开头、按置顶排序并点开阅读                             | —                             |
| E023.12 | 七条置顶先显示六条，查看所有、刷新及清除                   | library-paths F 双版在 320 与 1440 像素刷新保留七条及筛选锚点，清除后恢复八条和六条指引 | — |
| E023.13 | 长序言可展开并折回                                         | space-switch-c 展开后读到第 24 段、折回并量化高度，settings-review-i 保存及重载                                       | —                             |
| E023.14 | 归档、回收、恢复，手工确认永久删除                         | recovery-fix-b 真实写入。library-paths F 核对归档入口、两种状态阅读及原 URL 返回。library-paths-access F 双版拒绝另一账户读或恢复 | — |
| E023.15 | 全库与归档的 Markdown 下载，取消零下载                     | markdown-export-after 核对原下载内容、取消和焦点；export-access C 下载 53 条并排除回收，团队授权在最后一个已读取正文交回浏览器前撤销，候选复核拒绝下载 | — |
| E023.16 | 普通队员可写、不可改设置或永久删除                         | team-contribution C 验证权限，library-restore B 双版在 320 像素直接恢复，成员 DELETE 403、保留完整正文 | — |
| E023.17 | 另一人私人空间与不存在空间显示同一结果                     | library-navigation H/J，另一个合成账号打开他人空间与不存在空间，同提示且没有私人标题                                  | —                             |
| E023.18 | 390 明暗主题，长标题、分类、回收区可用 | `library-tails B` 双版 390 点按标签、查看极长标题与分类、从筛选结果进回收并看到恢复及永久删除；零写入，无横溢。`library-tails-contrast D` 验证所选标签字与计数在明暗均清晰 | 实体设备未测 |

`compass-flow-library-tails-b` 用 Chromium 在 .81 和 gate193 复验，退出 0。1440 证据为 `{legacy,candidate}/1440-{intersecting-topics,library-offline-kind,library-reconnected-kind}.png`。390 证据为 `{legacy,candidate}/390-{light,dark}-{long-topic-result,long-trash-row}.png`，候选另有筛选弹窗和回收条目操作截图。书库、条目读与权限核对使用实际服务。A 首轮 .81 全部通过并在一次容器网络变化后安全重读，候选断言同时命中阅读页和弹窗两个同名按钮，退出 1。B 限定弹窗后两版均通过。

复看 B 的 390 明暗截图发现选中标签中文字很难辨认。`compass-flow-library-tails-contrast-before` 候选旧构建自动确认背景透明，退出 1。修复后复用书库选中态反色，文字及计数在亮色为 17.78:1，暗色为 13.27:1。用 `pw222` 的 `compass-flow-library-tails-contrast-d` 重走双版旧用例，退出 0。修复截图为 `candidate/390-{light,dark}-long-topic-picker.png`。

```sh
export ASTERING_TEST_PROFILE=gate193
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/compass_flow.py pw222 compass-flow-library-tails-local chromium library-tails
```

## 阅读 · W046–047 与历史入口

旧断言见[阅读测试](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/compass/reader.spec.ts)。

| 键      | 旧步骤                                               | 已有实证                                                                                                         | 尾项                                                |
| ------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| E024.01 | 正文、题记、元信息、分类标签、个人署名省略、返回空间 | `reader-links` 双版点击书库、分类、标签和页尾历史，回退原文，无多余目录。团队署名显示名字 | — |
| E024.02 | 空文章邀请起笔，有题记时正常展示                     | reader-fix-d2                                                                                                    | —                                                   |
| E024.03 | 桌面目录、阅读进度和当前节与滚动同步，URL 不变 | `reader-progress-c` 双版 1440 桌面点击第二节后焦点、唯一 `aria-current` 和非零进度一致，滚轮到末尾时进度为 100%，只有第三节为当前，地址不变。 | — |
| E024.04 | 手机目录可展开，长文本和操作无横溢                   | reader-fix-d2 320 跳转及双图，`reader-links` 双版 Chromium 原生触控事件实际滚动长文                         | 物理手机手势 |
| E024.05 | 真置顶、重载后仍置顶、取消且正文不变                 | reader-continuity D，置顶、刷新、取消，各生成一个修订，正文相同                                                  | —                                                   |
| E024.06 | 归档后可读，恢复后回书库                             | recovery-fix-b 真写入                                                                                            | —                                                   |
| E024.07 | 回收要确认、移除置顶、只读至恢复                     | recovery-fix-b 真写入、取消零写入                                                                                | —                                                   |
| E024.08 | 仅回收条目可永久删除，明确确认后到回收区             | recovery-fix-b 候选以标题确认，`reader-delete-race` 双版拒绝过期永久删除，保留新修订、历史和图                   | —                                                   |
| E024.09 | 团队署名、队员可回收、仅队管员永久删除               | team-contribution C，成员与管理员两身份保存、署名、回收、恢复、拒绝永久删除、重新授权                            | —                                                   |
| E024.10 | 私人文章、不存在文章和历史同样拒绝                   | reader-continuity D，两个账号实查，私人、缺失、历史同用拒绝提示，无正文和无效重试。history-revoke-h 验证撤权清理 | —                                                   |
| E024.11 | 首次文章读取失败，提示重试后成功                     | reader-continuity D，GET 经回环返回受控 503，点 Retry 读取正文                                                   | —                                                   |
| E024.12 | 置顶已落盘，背景 GET 失败保留正文和提示              | reader-continuity D，置顶真 PUT 后模拟 503，保留正文和置顶，重试无额外 PUT                                       | —                                                   |
| E024.13 | 纯 Markdown 包含完整正文和元数据，关闭后还焦点       | markdown-export-after 核对单篇文件名、完整 Markdown、front matter 及焦点。media-fix-c 核对单篇图文 ZIP           | —                                                   |
| E024.14 | 浏览器打印只含文章                                   | contrast-fix-c 候选真实 A4                                                                                       | 原打印检查是浏览器媒体模拟，实体打印机未测          |
| E024.15 | 字体字号切换并记忆                                   | reader-fix-d2 无衬线、大号及重开，`reader-links` 双版 320 实选小号并刷新回读                                  | — |
| E024.16 | 所有修订及最初/当前内容                              | history-pages B 双版在 390 像素跨历史页、重试、读到最初正文并回到原列表页。history-revoke-h 同时覆盖历史原图          | —                                                   |
| E024.17 | 恢复旧版生成新修订、保留置顶和当前状态及正文         | history-navigation A，另测已归档置顶条目恢复，原正文回读并新增一个修订                                           | —                                                   |
| E024.18 | 远端修改导致 409，复查再由用户确认                   | version-conflict-after-b 真实 409、单次请求、保留本机草稿                                                        | —                                                   |
| E024.19 | 还原前提醒本机存在草稿                               | version-conflict-after-b 对草稿提醒及处置取证                                                                    | —                                                   |
| E024.20 | 条目在回收区时版本不可恢复，先回到条目               | history-navigation A，回收条目的历史深链拒绝恢复并保留原修订                                                     | —                                                   |
| E024.21 | 不存在的修订明确提示，当前修订仍列出                 | history-navigation A，真实缺失修订 404，列表保留当前版本且无恢复动作                                             | —                                                   |
| E024.22 | 390 历史列表与快照单栏，前进后退跟地址和焦点         | history-navigation A，390 触屏、列表/快照切换、焦点和浏览器后退                                                  | —                                                   |

## 写作台 · W045、W047

旧断言见[根路径操作](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/compass/compass-core-root.spec.ts)和[编辑器测试](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/compass/editor.spec.ts)。

| 键      | 旧步骤                                                     | 已有实证                                                                                           | 尾项                             |
| ------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------- |
| E018.01 | 新建成功，另端修改产生 409，保留本机后再保存，恢复首个版本 | `core-chain` 双版均从 320 触屏新建同一原则开始。另一标签保存后触发真实 409，保留草稿只改本地，再主动保存与恢复。独立标签回读从修订 1 到修订 4 的完整结果。 | — |
| E018.02 | 首稿离开、重开，离线保存失败后手动重试                     | first-draft-a                                                                                      | —                                |
| E022.01 | 新条目详情与正文用 Ctrl+S 持久化，停留编辑台               | editing-final-d 连续 Ctrl+S 保持焦点。team-contribution C 在 320 触控建档。writer-focus 双版从标题用 Enter 进入副标题和题记，Ctrl+S 持久化后保留标题选区。create-safe-final B 验证创建成功但失去回执时，同一次创建只保留一个条目 | 物理手机长按选区与软键盘 |
| E022.02 | 改旧条目新增修订并保留归档和置顶                           | writer-touch G/I，320 触控真写已归档置顶条目，修订增加且两种状态均保留                             | —                                |
| E022.03 | 空标题或超字数聚焦字段，零提交                             | writer-limits-after，客户端表单                                                                    | —                                |
| E022.04 | 回车、逗号、重复、数量及长度、顺序                         | `writer-tags` 双版验证第 25 个标签、41 字、大小写去重、退格、顿号组合输入、一次写入及顺序               | 物理设备输入法 |
| E022.05 | 刷新恢复本机草稿，确认丢弃                                 | drafts-fix-d2、first-draft-a                                                                       | —                                |
| E022.06 | 过期草稿暂停，继续可覆盖已阅读的新版本                     | editing-final-d、drafts-fix-d2                                                                     | —                                |
| E022.07 | 放弃过期草稿读取最新版本                                   | drafts-fix-d2                                                                                      | —                                |
| E022.08 | 离开时继续编辑、保留草稿或丢弃                             | drafts-fix-d2、first-draft-a                                                                       | —                                |
| E022.09 | 阅读和空间能继续本机草稿                                   | drafts-fix-d2、first-draft-a                                                                       | —                                |
| E022.10 | 图片待提交不显示已保存，离开有提示                         | writer-touch G/I，两个桌面 Chromium 模拟 320 触屏，用真 PNG 验证上传中保护、继续编辑和回读附件字节 | 操作系统文件选择器及物理触屏     |
| E022.11 | 先确认放弃，再回服务端已保存正文                           | drafts-fix-d2                                                                                      | —                                |
| E022.12 | 另一端真实 409，保留本地后显式提交                         | editing-final-d                                                                                    | —                                |
| E022.13 | 团队冲突具名，确认后采用队友保存的内容                     | `writer-scope` 双浏览器真实 409，核对作者、远端正文及先取消再确认，服务端不产生额外修订               | —                                |
| E022.14 | 既有条目保存失联保留文字，重连后重试                       | writer-receipt C 双版实际离线 PUT、存本地草稿、恢复后人工保存及修订读回。候选另验实际提交后回执丢失、第一次核对 503、第二次只读核对，以及等待期间继续编辑 | — |
| E022.15 | 条目被永久删除后保留文字，可明确另存                       | orphan-after-a，两版查实际 404 与一次新增                                                          | —                                |
| E022.16 | 回收状态只读提示，恢复进入编辑                             | recovery-fix-b                                                                                     | —                                |
| E022.17 | 不可给另一人的私人空间或条目写作                           | `writer-scope` 两条私人写作深链和真实读取拒绝，界面无私有标题、表单及无效重试                         | —                                |
| E022.18 | 首次编辑读取等待、失败和重试                               | `writer-scope` 等待已有条目时截断首次 GET 为 503。等待和故障均无表单，重试打开正稿且原修订不变         | —                                |

旧编辑器文件另有一个 390 像素测试。它按实际声明第 19 组记录。

| 键      | 旧步骤                                 | 已有实证                                                             | 尾项                     |
| ------- | -------------------------------------- | -------------------------------------------------------------------- | ------------------------ |
| E022.19 | 详情折叠，详情有错误时展开，无横向溢出 | writer-details B 用原 390 × 844 从新建页开始。双版折叠详情后保存，打开并聚焦超限分类，错误时零 POST，修正后真实 201，并独立读回。writer-touch G/I 另有 320 编辑 200 | 物理设备软键盘和长按选区 |

`compass-flow-writer-focus-e` 在 1440 桌面和 390 触屏模拟用真实浏览器检查 E022.01，两个尺寸、双版本均通过。桌面新稿的标题自动获得焦点；Enter 由标题进入副标题，再进入题记，未提交。回到标题选择一段文字，Ctrl+S 只提交一次 201，服务端读回三段元信息，编辑地址和选区正确。候选移动端在按 Enter 后才展开详情，并让整个题记输入框滚至可见。候选修正前的 `compass-writer-focus-before.exit=1` 记录桌面新稿未自动聚焦标题。C 候选通过，旧版冷态显示「Reload page」，D、E 重新走完整双版流程；E 的一次旧版导航网络变化仅重试读取。截图见 `compass-flow-writer-focus-e/{legacy,candidate}/{390,1440}-writer-enter-to-epigraph.png`。实体软键盘和输入法未覆盖。

`compass-flow-writer-receipt-c` 用 gate224 对照 E022.14。390 英文编辑置顶并已归档的同一条目，实际断网后 Ctrl+S 保留本机题目和正文，服务端修订仍为 1。在线后明确重试，独立会话读回修订 2，归档和置顶保留。下一版服务端实际写入修订 3 后，浏览器收到 HTML 408。.81 再按 Ctrl+S 发送旧修订 PUT，得到 409 并保留正文。候选首次只读核对故意收到 503，下一次 Ctrl+S 只读并确认已保存，期间没有第二次 PUT。候选继续做了一轮同样的中断，在核对期间改了正文，复核后保留较新的草稿。用户再次保存才生成修订 5，独立会话读回新文字。C 两版退出 0。截图为 `390-existing-draft-{offline,caught-up,after-last-save}.png`，候选另有 `390-existing-draft-{receipt-unverified,checked}.png`。A 中旧版 HTML 408 的提示文字与首次离线不同，原驱动用同一提示断言导致退出 1。B 修正后两版通过，C 增加继续编辑及已核对版本的缓存更新。

`compass-create-receipt-observe-c.log/.exit` 对照 E022.01 的新建回执边界。原候选 gate224 与 .81 都真实提交 201，浏览器随后收到 HTML 503。在同一 320 英文触屏编辑台重试后，又返回另一个 ID 的 201。读取和书库均确认两条标题、正文相同的独立条目。`compass-create-safe-final-b.log/.exit` 用 gate245、`compass-create-safe` 并在候选临时库执行该版本 `migrate up`。第一次真实创建后仍返回模拟 503，第二次显式重试遇到模拟 429，第三次携带同一请求键和完全相同的请求体，返回原 ID 的 201。书库仍为一条、修订为 1。更改草稿后 Ctrl+S 不重发。第二个账号携同键写私人空间遭拒。另一端真实改动条目后，原键返回 409，并保留服务端更新。客户端最多在首次调用后的 10 分钟内允许同键和相同内容重试。超时后点击零写入。重载可恢复文字和未核实状态，键未写入本机存储。用户明知上次可能已保存，再确认另建才提交一个新键。候选和旧版的浏览器用例均退出 0，截图见 `compass-flow-create-safe-final-b/{legacy,candidate}/`。旧版一次只读导航遇到 `ERR_NETWORK_CHANGED` 后重试成功。

`creation-common-d-media.log/.exit` 用 gate245 和已迁移的独立库补验实际图片权限错误。320 触屏在网盘选择图片，另一个请求把原件放入回收站。首次保存收到真实 409/20104，界面显示图片不可用并保留正文。删除图后新请求返回 201，独立读取确认保存的文章没有图片。另一次先由代理在写入前返回 HTML 503，显式重试收到真实 409/20104，同时保留图片提示和未核实的创建请求。恢复网盘原件后，第三次显式提交相同内容和请求键并返回 201，只有一条文章，含一张图片。全部通过，截图见 `compass-flow-creation-common-d-media/candidate/320-{first-save-refused-unavailable-img,unavailable-image-retains-unverified-creation}.png`。共用的十分钟窗口和 UUID 降级有独立单测，星图和笔记的原失回执流程分别见 `creation-common-b-create-receipt.log` 和 `creation-common-b-note.log`，候选均通过。

`compass-writer-details-b.log/.exit` 按原 `editor.spec.ts:1077` 在 390 × 844 英文模拟触屏使用 .81 和 gate245。旧版该环境默认打开详情，可通过原生摘要折叠；候选默认折叠，可通过「Entry details」展开。标题和前往书库的带名称控件可见。分类超出五字后折叠详情，显式点击保存会自动展开并聚焦分类，字段标为无效且未发写入。修正后双版各一次真实 POST 201，停留该条目的编辑页。独立读取核对标题、分类和正文，创建前后均无横向溢出。两版退出 0，截图见 `compass-flow-writer-details-b/{legacy,candidate}/390-new-writer-details-{invalid,saved}.png`。复验使用 `tools/rewrite/lab run python3 -Bu tools/rewrite/compass_flow.py calendar-tap-d compass-flow-writer-details-repeat chromium writer-details`，候选临时库执行该版本的迁移。

```sh
export ASTERING_TEST_PROFILE=gate245
flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/compass_flow.py compass-create-safe compass-flow-create-safe-local chromium create-receipt
```

`compass-flow-export-access-c` 用 gate224 在 320 双版实际下载团队空间的 53 条 Markdown，逐条核对全文，排除回收。旧版读取两页，候选三页。第二次导出时，把最后一个实际正文 HTTP 200 暂留在浏览器路由，管理员撤回另一会话的成员资格，该会话直接读取空间确认为拒绝，再放行这份 HTTP 200。旧版生成第二份文件，候选下载前重新确认空间访问，页面随真实拒绝关闭导出并隐藏原标题，下载仍只有先前有权限的一份。两版没有浏览器业务写入。C 退出 0，截图及第一次文件在 `compass-flow-export-access-c/{legacy,candidate}/`。A 原驱动预备 31 条，尚未超过旧分页，候选旧构建收到最后一个 200 后关闭导出而未显示权限拒绝。B 增加到 53 条并补权限核对，两版预期均通过。现有文件副本来自权限有效时的导出，复验覆盖新下载拦截。

原团队 409 比对、私人深链和首次错误恢复已用 `compass-flow-writer-scope-d` 双版回归，Markdown 原取消流程、下载和回焦已用 `compass-flow-markdown-export-d` 双版回归。两组退出 0。复验使用 Chromium 与 gate224。

## 跨页面画面与设置 · W042、W044

旧断言见[画面测试](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/compass/compass-visual-root.spec.ts)和[设置测试](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/compass/settings.spec.ts)。

| 键      | 旧步骤                                                                                      | 已有实证                                                                       | 尾项                         |
| ------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------- |
| E021.01 | 中英长正文，桌面/手机两主题，阅读、书库、编辑可用，打印隐藏框架，从项目进星图不保留项目标题 | `visual-root` 双版中文界面验证 1280、390、320 的明暗主题、混合正文、长代码与表格、A4 输出与真项目入口，`space-switch-c` 核对封面。 | 物理打印机 |
| E025.01 | 私人空间新建、选择主题随表单预览、保存后回读                                                | settings-final                                                                 | —                            |
| E025.02 | 名称、选团队验证，零写入                                                                    | settings-final、team-settings-final                                            | —                            |
| E025.03 | 直接开新建页后取消，回书库且零写入                                                          | settings-fix-d2                                                                | —                            |
| E025.04 | 只有可管理的团队可选，创建后团队可读                                                        | team-settings-final                                                            | —                            |
| E025.05 | 填完后失去管理权，保存失败不创建                                                            | team-settings-final，真实降权                                                  | —                            |
| E025.06 | 改名称、座右铭、序言和主题，刷新保留                                                        | settings-review-i，加实际背景解码                                              | —                            |
| E025.07 | 序言超 64 KiB 拦截，缩短后写入                                                              | settings-guard H，22,000 个汉字超 64 KiB，触发后零提交，缩短后真实保存         | —                            |
| E025.08 | 跨会话 409 比较，保留本地再显式写入                                                         | settings-review-i                                                              | —                            |
| E025.09 | 跨会话 409 比较，使用服务器版且无新写入                                                     | settings-review-i                                                              | —                            |
| E025.10 | 失去管理员时保留尚未提交的表单                                                              | settings-fix-d2，403 且不改远端版本                                            | —                            |
| E025.11 | 有改动时用链接或浏览器后退均需确认 | `settings-guard-b` 双版从空间打开设置后取消浏览器后退，原输入仍在。再点返回空间并确认放弃，重开显示服务端原值，期间零 PUT，修订未变。 | 候选以原生浏览器确认对话框呈现 |
| E025.12 | 关闭修改中的标签页触发浏览器确认                                                            | settings-guard H，实际关闭标签页触发浏览器确认，服务端原修订保持               | —                            |
| E025.13 | 队员读取只读设置                                                                            | team-settings-final                                                            | —                            |
| E025.14 | 他人空间和缺失空间同样不可见、无重试                                                        | settings-guard H，独立账号访问他人设置与不存在空间时同一拒绝提示，无重试与标题 | —                            |
| E025.15 | 暂时读取失败时可重试                                                                        | settings-guard H，回环响应替换为 503，手动重试恢复原设置                       | —                            |

双版 Chromium 使用 gate193、构建 `compass-reader-links-b` 和独立临时库。`compass-flow-core-chain-a.log/.exit`、`compass-flow-visual-root-b.log/.exit`、`compass-flow-reader-progress-c.log/.exit` 和 `compass-flow-settings-guard-b.log/.exit` 均退出 0。复验运行 `tools/rewrite/lab run python3 -Bu tools/rewrite/compass_flow.py compass-reader-links-b compass-flow-root-recheck chromium <core-chain|visual-root|reader|settings-guard>`，每项使用新的证据目录。`compass-flow-visual-root-b/{legacy,candidate}/1280-{before-project-to-compass,after-project-to-compass}.png` 记录真实项目菜单离场，同一 `performance.timeOrigin` 证实期间未重载。三宽度两主题各有书库、阅读和写作截图，窄屏正文上方仍可读中文标题、题记和英文章节。A4 PDF 保留正文，打印媒体隐藏顶栏并使用 `pre-wrap`，候选为 1 页，旧版为 2 页。`visual-root-a` 在旧版资源读取中遇到 Docker 网络变动，候选已跑完。`visual-root-b` 只对已见 `ERR_NETWORK_CHANGED` 的只读导航重试，两版均跑完。`compass-flow-reader-progress-c/{legacy,candidate}/1440-reader-progress-at-{middle,end}.png` 对照滚轮滚到末尾前后。浏览器后退与主动放弃各自保留可点击界面和实际回读，候选原生确认窗口由 Playwright 处理，截图记录返回后的书库。

对输出文件运行 `pdftotext -raw` 后核对合成字符串。两版各保留 16 段长代码。候选 PDF 的长表格单元格含原文的 12 个英文标记和 25 个中文标记。旧版打印表格右端被裁，分别剩 6 个和 21 个完整标记。两版屏幕端表格都保留全部数据。计数见 `compass-flow-visual-root-b/pdf-content-check.txt`。

## 打开的编辑器和阅读页遇到撤权 · E022.17、E024.06/.09/.10

| 路径 | `.81` | 候选 |
| --- | --- | --- |
| 320 触屏已打开编辑器，管理员移除成员，成员点保存 | 一次真实拒绝，编辑器仍可见。随后打开阅读即提示不可访问。管理员回读服务端原修订和原题。 | 一次真实拒绝后立即核验空间，收起标题、正文、原图、表单及书库标题，无重试写入。 |
| 320 触屏已打开永久删除确认，另一账号降其为成员 | DELETE 403，重开后可读原文原图，永久删除入口消失。 | DELETE 403 后第一次权限读取故意返回 503，期间隐藏旧标题和正文。点重试只读取，保留仍获授权的内容及归档、恢复能力，并把焦点交给文章标题。 |
| 普通成员实际归档并读取，随后被移出团队，再按恢复 | 真实 GET 先被拒绝，因此没有额外 PUT。已开的文章仍可见，重开后隐藏。 | 拒绝一次真实 PUT 后，在当前路由收起正文、题名、空间标题、原图与操作。成员仍不能直接读取原图，管理员回读证实归档状态与修订未变。 |

双版 Chromium 的 `compass-active-{writer,reader}-access-c.log/.exit` 均为 0。实图位于 `compass-flow-active-{writer,reader}-access-c/{legacy,candidate}/320-*.png`，候选 `320-reader-access-check-failed.png` 记录 503 期间的空白权限状态。采用 320×844 触屏模拟、减弱动态和独立合成账户。初次 A 对照 `compass-active-reader-a.log` 记录修复前候选降权后的正文消失，旧版的初次恢复请求钩子误等待 PUT。B 已测出旧版保留打开的编辑器，入拒绝页的英文文案定位后在 C 通过。

候选 WebKit 的 `compass-flow-active-writer-access-dw` 和 `compass-flow-active-reader-access-dw` 均退出 0。Chromium 的 `compass-flow-orphan-access-d` 另证实，空间仍可访问、仅条目被永久删除时仍保留草稿，用户明确另存才创建一次新条目。构建 `compass-active-b` 全量类型检查为 0 错误、0 警告，日志 `compass-active-b-build.log`。

## 设置更新不能转交空间或更换共享团队 · E025.10/.13/.14

E025 的原用例是空间设置，条目归档属于 E024。两版空间设置均未提供转交和归档空间操作。`locked-space-scope` 验证本人提交有效文案，并在同一次 PUT 中替换 `owner_id`、注入另一 `team_id`。文案和修订真实生效，私人空间原主人和不共享属性保留，另一账号无法列出或读到空间及原条目。团队空间更新也保留原主人和团队。普通成员直接尝试改范围收到 403，管理员回读修订不变。本人与成员分别在 1440 桌面、320 触屏打开真实设置，成员可读团队设置、看不到保存按钮或私人信息。

`compass-flow-locked-space-scope-e.log/.exit` 双版均通过，实图在 `compass-flow-locked-space-scope-e/{legacy,candidate}/` 的 `1440-settings-private-ownership-preserved.png`、`320-settings-team-member-read-only.png` 和 `320-settings-private-scope-denied.png`。C 轮 `.81` 首次打开出现页面连接故障，D 的旧设置拒绝提示定位范围过窄。E 使用旧设置原提示定位通过。

## 本轮复验名称

从工作区载入隔离实验配置，使用 gate193。每项测试使用两个独立临时库比较旧版与候选，所有素材来自合成账号。测试截图位于证据目录下的 `legacy/` 和 `candidate/`。

| 复验                 | 日志和退出码                                                                                                                                                                                                                                            | 截图                                                                                                                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `history-navigation` | `compass-old-assertions-a-history-navigation.log/.exit`                                                                                                                                                                                                 | `compass-flow-legacy-a-history-navigation` 的 `390-history-old-revision.png`、`1440-history-missing-revision.png` 与 `1440-history-trashed.png`                                                                                                              |
| `reader-continuity`  | `compass-old-assertions-d-reader-continuity.log/.exit`                                                                                                                                                                                                  | `compass-flow-legacy-d-reader-continuity` 的 `320-reader-first-load-failed.png`、`320-reader-pinned-refresh-failed.png`、`320-reader-account-denied.png`                                                                                                     |
| `team-contribution`  | `compass-old-assertions-c-team-contribution.log/.exit`                                                                                                                                                                                                  | `compass-flow-legacy-c-team-contribution` 的 `320-compass-member-written.png` 和 `320-compass-member-trash.png`                                                                                                                                              |
| `library-navigation` | H 的旧版成功，J 仅复跑候选成功。H 汇总为 1，候选排序字段的定位规则过窄。日志为 `compass-old-assertions-h-library-navigation.log` 和 `compass-old-assertions-j-library-navigation.log/.exit`                                                             | `compass-flow-legacy-h-library-navigation/legacy/` 与 `compass-flow-legacy-j-library-navigation/candidate/` 的 `320-compass-welcome.png`、`320-compass-empty-library.png` 和 `320-compass-library-order.png`。候选另有 `320-compass-create-receipt-lost.png` |
| `settings-guard`     | `compass-old-assertions-h-settings-guard.log/.exit`                                                                                                                                                                                                     | `compass-flow-legacy-h-settings-guard` 的 `1100-settings-preface-byte-cap.png`                                                                                                                                                                               |
| `writer-touch`       | G 候选成功，I 仅复跑旧版成功。G 汇总退出码为 1，旧版测试曾把原生详情点成关闭，随后因字段不可见失败。I 只在旧版原生详情打开时先关闭，退出码为 0。日志为 `compass-old-assertions-g-writer-touch.log` 和 `compass-old-assertions-i-writer-touch.log/.exit` | `compass-flow-legacy-g-writer-touch/candidate/` 与 `compass-flow-legacy-i-writer-touch/legacy/` 的 `320-writer-details-error.png`、`320-writer-image-pending.png`、`320-writer-saved-photo.png`                                                              |

阅读试验的 503 来自拦截真实回环 GET 后替换响应。两版各产生两次真实 PUT，先置顶再取消，各增长一个修订。候选共六次文章 GET，.81 十次，包含首次故障、人工重试、写入后刷新和全页重载。使用同一动作序列。此计数不测公网性能。

`reader-links` 用 1440 桌面阅读私人文章，核对副标题、题记、正文、仅一个标题时省略目录、无私人署名、返回书库、分类与标签的实际筛选结果、返回原文，以及页尾从真实创建时间旁打开版本历史。打印样式隐藏历史操作。私人浏览全程只读。320 触屏用第二个账号打开团队的长文。候选故意延迟团队资料读取，首屏即出现原文，取得授权团队资料后显示队友的显示名或账号名。两版都实际选择小字号并刷新回读，再通过 Chromium 的触控协议滑过长文，没有横向溢出。`compass-flow-reader-links-e.log/.exit` 双版退出 0。截图 `compass-flow-reader-links-e/{legacy,candidate}/1440-reader-one-heading-private.png`、`320-reader-first-view.png` 和 `320-reader-scrolled-by-touch.png`。C 已通过主流程，D 的请求拦截提前取消导致断言中止，E 采用仅拦截一次再释放的顺序。`compass-flow-reader-links-pre-b` 证实原候选缺页尾日期与版本入口。`compass-flow-reader-links-{team,access}-b` 候选复验均退出 0，覆盖原有队员贡献、移除资格和 503 后以只读请求核验权限。`compass-reader-links-b-build.log` 的全量 Svelte 类型检查为 0 错误、0 警告。未使用物理手机触屏和实体打印机。

`reader-delete-race` 的两个独立账号均有团队管理权。320 触屏已打开永久删除确认时，另一管理员真实恢复条目，再修改标题及重新移入回收站。两版各只提交一次带旧修订号的 DELETE，均收到真实 409。候选保持当前页，刷新后可见新标题和原图。旧版在重开后可见新标题。新确认框按 Esc 关闭，两版均没有下一次 DELETE，服务端历史的最初修订仍可读。`compass-flow-reader-delete-race-c.log/.exit` 双版退出 0。截图 `compass-flow-reader-delete-race-c/{legacy,candidate}/320-reader-stale-delete-rejected.png`。旧版一次只读导航受 `ERR_NETWORK_CHANGED` 影响，经重试后继续。

`writer-scope` 使用独立浏览器环境。320 像素的成员编辑本机文本，1440 像素的拥有者真实保存新正文，成员一次保存收到 409。已授权团队的冲突对照通过团队接口读取作者，对私人写作深链不查询成员。取消采用后保留本机草稿，再次明确采用后焦点回到标题、刷新读回队友正文。同一文档仅有先前被拒绝的一次 PUT。初始编辑读取的 503 来自浏览器注入，点重试后由真实服务返回。`compass-writer-scope-a.log` 中旧版通过，原候选只以编号显示队友，双版驱动合计退出 1。`compass-writer-scope-b.log` 候选通过并退出 0。两版截图在 `compass-flow-writer-scope-a/legacy/` 和 `compass-flow-writer-scope-b/candidate/`，包括 `320-writer-identified-team-conflict.png`、`320-writer-adopted-saved-team-revision.png`、`320-writer-private-route-denied.png` 和 `1440-writer-first-read-unavailable.png`。

`library-restore` 在 320 像素让普通队员直接从回收列表恢复。候选 A 缺少入口，旧版 A 通过，驱动合计退出 1。B 双版均通过，普通队员实际删除请求返回 403，恢复后留在回收区，管理员独立读回完整正文、分类和新增的一条修订。旧版先读取全文再 PUT，候选提交一条仅含修订号和状态的 PATCH。B 的候选另由管理员并发改正文，过期请求收到 409。列表回读后，普通队员明确重试。在请求挂起时再次按 Enter 无额外 PATCH，成功后键盘焦点回到回收区标题。日志 `compass-library-restore-{a,b}.log`，双版截图 `compass-flow-library-restore-b/{legacy,candidate}/320-member-*.png`。

`history-pages` 在 390 像素对真实修订翻页。旧版读取 52 条中的 50 条，候选读取 26 条中的 24 条。第二页各有两条，浏览器注入的 503 暂时阻止读取。两版手工重试后打开最初版本，完整核对正文，再回到第 2 页和列表标题焦点，浏览器零写入。A 的候选通过，旧版测试误要求当前版本卡片重复显示文章标题，驱动合计退出 1。B 依据两版实际标题展示通过，旧版启动导航遇到一次 `ERR_NETWORK_CHANGED` 后重试成功。日志 `compass-history-pages-{a,b}.log`，双版截图 `compass-flow-history-pages-b/{legacy,candidate}/390-history-*.png`。

`library-paths` 在 320 触屏与 1440 桌面验证七条置顶中的六条指引。进入全部置顶列表刷新后保留 `pinned=1#compass-library` 及七条真实结果，清除后精确恢复八条。另一空间只有已归档的在库条目。候选 A 把它当空书库，显示新写作入口。修后与 .81 一样可直接进入归档，候选操作后焦点落到归档标题。两版均从归档和回收列表打开文章，读取完整正文，再回到原列表的完整地址。旧版使用浏览器后退，候选使用阅读页的书库按钮。真实独立读回状态保持，浏览器全程零业务写入。F 双版通过并退出 0，日志 `compass-library-paths-f.log`，截图 `compass-flow-library-paths-f/{legacy,candidate}/{320,1440}-*.png`。A 的旧版断言误要求置顶筛选后移除指引区域，A 合计退出 1。B 双版在实际 390 像素通过，初稿截图文件名仍标 `320`。C 重复设置已生效的语言收到 304，D、E 的候选通过，旧版两宽操作完成后因第三次登录被限流为 429。F 将权限单独放到另一临时库。候选修复前截图 `compass-flow-library-paths-a/candidate/failure.png`。

`library-paths-access` 在 1440 像素使用另一个登录账号。真实服务分别拒绝归档、回收列表读取、文章读取和恢复 PUT。页面对同样的深链使用无权限状态，隐藏空间标题、文章标题、正文和归档入口。拥有者独立核对两条记录的状态与修订号没有变化。F 双版通过并退出 0。日志 `compass-library-paths-access-f.log`，截图 `compass-flow-library-paths-access-f/{legacy,candidate}/1440-private-archive-article-denied.png`。

以下命令使用 `compass-archive-history-b` 构建和 gate193 隔离库。使用新的证据目录复跑。

```sh
export ASTERING_TEST_PROFILE=gate193
for suite in library-restore history-pages; do
  flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/compass_flow.py compass-archive-history-b "compass-flow-$suite-local" chromium "$suite"
done
for suite in library-paths library-paths-access; do
  flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/compass_flow.py compass-library-paths-b "compass-flow-$suite-local" chromium "$suite"
done
for suite in active-writer-access active-reader-access locked-space-scope; do
  flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/compass_flow.py compass-active-b "compass-flow-$suite-local" chromium "$suite"
done
for suite in reader-links reader-delete-race; do
  flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/compass_flow.py compass-reader-links-b "compass-flow-$suite-local" chromium "$suite"
done
```

团队试验旧版初始化遇到一次 `ERR_NETWORK_CHANGED`，只重试初始导航。成员初次保存和管理员复核各自回读，成员收到 403 后保留原修订。重新授予权限后同一账号可重新打开编辑台。

设置的初次候选实图为 `compass-flow-legacy-e-settings-guard/candidate/failure.png`。取消后退后地址还在设置页，文字丢失。H 轮断言同一文档和同一个表单节点，文字还在，服务端修订不变。修订后再用 Ctrl+S 持久化。测试用 22,000 个汉字，跨过的是 64 KiB UTF-8 字节上限。

写作的原候选实图为 `compass-flow-legacy-e-writer-touch/candidate/320-writer-details-before.png`。详情中的分类过长时保存按钮禁用。现在显式保存展开详情、聚焦分类并显示超出五个字符，本次尝试零写入。两版其后各提交两次 200，一次改文字及分类，一次关联真实 PNG。文档均保持归档与置顶。含图片的后一次提交之前，使用 Playwright 延迟同一路径的真实上传。上传期间旧版提供离开确认，候选在 Drive 对话框中报告进度并保留停止操作。

J 的快速创建在真实服务端返回 201 后由浏览器测试丢弃回执。界面要求先刷新空间列表，刷新只读，重新打开唯一新空间。候选保持既有的默认名称「我的星图」或 “My compass”。书库对照同时检查排序变更后的真实结果及全页刷新，采用两账号和同账号的独立浏览器环境。

同一候选包另行通过既有的 `space-switch`、`editing` 和星图十项单元测试，日志及退出码为 `compass-old-assertions-k-{space-switch,editing,unit}.log/.exit`。覆盖此次改动可能影响的五类入口、团队切换、长序言、写作焦点、草稿复原和 409。

`writer-tags` 从已有 24 个标签的条目开始。320 触屏上拒绝第 25 个标签和 41 字的标签，两次均零写入。删除标签后焦点回编辑框，保留原大小写，重复名称只提示，空字段退格移除最后一个。用 Chromium 输入法协议提交「慢慢来、」，组合期间不添加标签，结束后只存「慢慢来」。Ctrl+S 真实写入一次。独立读取和浏览器重载核对同一顺序及新增一条修订。E 双版退出 0，候选 `320-writer-tag-count-limit.png` 还验证错误文字在窄屏视口内完整可见。截图在 `compass-flow-writer-tags-e/{legacy,candidate}/`，日志 `compass-flow-writer-tags-e.log/.exit`。A、B 的 `.81` 定位未区分原生下拉辅助的组合框，C 双版通过业务对照。原候选用同一脚本 `compass-flow-writer-tags-pre-c` 仅有通用文案。D 进一步检出候选错误提示位于视口下沿，E 修复后通过。E 的旧版只读导航遇到 `ERR_NETWORK_CHANGED` 后重试成功，无重复写入。构建 `compass-writer-tags-e` 全量类型检查为 0 错误、0 警告。物理机器的输入法、系统软键盘和长按选择未测。

```sh
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/compass_flow.py compass-writer-tags-e compass-flow-writer-tags-local chromium writer-tags
```

复验使用 [Compass 浏览器启动器](../../tools/rewrite/compass_flow.py)。已构建包名为 `compass-old-assertions-h`，候选构建和全量类型检查退出码为 0，Svelte 为 0 错误、0 警告。将下列套件传入既有隔离命令即可复验。阅读与历史两套的操作范围仍由上表限定。

```sh
export ASTERING_TEST_PROFILE=gate193
for suite in library-navigation reader-continuity history-navigation team-contribution writer-touch settings-guard; do
  flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/compass_flow.py compass-old-assertions-h "compass-flow-cases-$suite" chromium "$suite"
done
```
