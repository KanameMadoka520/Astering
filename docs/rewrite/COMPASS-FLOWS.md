# 星图和思想档案工作流复核

对照 .81 和候选前端。每个流程使用从隔离实验室 `reference` 复制的独立数据库，包含合成账号、旧版自带前端、候选 Rust 与全新网盘目录。来自两代的图像都以相同的合成素材生成。主索引和接口字段见[星图与写作工作区](COMPASS.md)，星图仪帧调度、资源回收和图册另见[星图仪专项](COMPASS-CHECKS.md)。

## 操作和画面

- 在编辑页保存条目时，已经打开的写作台会保留。首篇保存后进入它的编辑地址。操作区提供阅读入口。键盘保存当前条目后可在原正文位置继续输入。保存状态带上已提交的修订号。手机上，状态单独占一行，详情折叠在正文下面。标签接受回车和中英文逗号，输入法组合期间保持原键盘行为。
- 缺少标题时，点击保存或使用保存快捷键会定位标题，并将错误说明关联到输入框。标题和副标题达到字数上限的八成时显示计数，超过时显示多出的字数，并在保存时聚焦相应字段。字段通过验证后才发送请求。
- 背景保存后停留在设置页，可以继续调焦或立即清除。焦点可以通过触摸取样，也可用方向键每次调整 5%，Shift 加方向键调整 10%，Home 回中。光标位置按画框尺寸计算，按钮名称报出实际坐标。重新打开时回读服务端设置。使用最新设置结束冲突后，保存按钮恢复到无待提交改动状态。
- 目录跳转到正文标题后把键盘焦点交给该标题，阅读地址保持原样。减少动态偏好使用即时跳转。正文保留按空间鉴权的图像加载，导出的 ZIP 由浏览器下载，图片可以与授权接口返回的字节逐一核对。
- 宽屏阅读时目录随正文滚动，标出当前小节。窄屏按需打开目录。分类和标签直接打开带对应筛选的书库。空正文可以从阅读页开始写作。归档和回收条目会明确显示状态，恢复后键盘焦点回到标题；从回收条目的编辑地址恢复时可以直接继续编辑。
- 同一空间同一条目状态下切换筛选时复用当前内存列表，直到新结果到达。状态提示区分正在读取、断网和刷新失败，计数只显示当前筛选实际返回的数量。越界页码使用服务器返回的总页数回落，可单独移除查询、分类、标签或置顶筛选。书库用同一次列表读取展示最多六条指引，置顶更多时打开完整列表。
- 写作台返回阅读页或书库时，可以继续编辑、保留草稿或放弃。基于更早修订的草稿在继续写作前显示对照，放弃需要确认。阅读页和书库只检查当前账号的草稿是否存在，保留 .81 同源同账号的草稿、阅读偏好和最近打开空间键。

## 分项实测

证据文件和 `.exit` 都保存在 `/opt/astering/worklogs/a3`。`legacy/` 和 `candidate/` 使用相同文件名保存对应画面。

| 范围             | 检查和证据                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E017、E019、E020 | `compass-flow-media-fix-c.log/.exit` 记录 .81 和候选在 390 像素一次选择格式、上传两张不同 WebP、逐项匹配 ZIP 中的内容和授权接口字节。选取网盘背景后核对焦点、保存、刷新、清除、空间修订冲突及原文件。`compass-flow-contrast-fix-c/` 保存 390 和 1366 的历史图片以及原始 PNG 字节对照。                                                                                          |
| E018、E022、E024 | `compass-flow-editing-final-d.log/.exit` 的 .81 和候选都通过 320 像素本机草稿复原、真实 409、以已读远端修订重新保存、Ctrl+S 留在写作台、历史恢复和离线重试。附加的候选断言核对写作台和正文选区保持原位，并测试折叠详情、逗号提交、中文标签及去重。`compass-flow-editing-fix-c/candidate/failure.png` 保留早一轮焦点丢失实图，服务端新修订到达时短暂触发的冲突面板曾替换写作台。 |
| E021、E023       | `compass-flow-contrast-fix-c.log/.exit` 及截图覆盖两代 390 与 1366 的背景、正文、编辑、历史、搜索后刷新、清除后主题、暗色、目录键盘落点及实际 A4 打印。`compass-flow-contrast-fix-a/candidate/390-writer.png` 留下首轮状态栏被挤窄的画面。C 轮同名图显示移动版保存状态单独占一行。                                                                                              |
| E025             | `compass-flow-permissions-fix-c.log/.exit` 记录对私人空间、条目、历史及原图请求的拒绝。具备资格的团队成员读图与写入，直接写设置被拒绝。移除会员后原图请求失败。候选保持阅读页打开，通过前台重新验证访问权并移除标题、正文和图片。                                                                                                                                               |

.81 在 Docker 内部地址上首次运行时缺少安全上下文的 `crypto.randomUUID`。最终对照通过只监听随机回环端口的 TCP 转发访问临时容器，保留原始 HTTP 请求与响应。Docker 网络变更曾导致资源请求收到 `ERR_NETWORK_CHANGED`，见 `compass-flow-contrast-fix-b.log`。启动器保留该轮记录。新测试遇到这个错误仅重做读导航并记录次数。

## 书库与阅读补验

补验使用 gate138 的临时副本、.81 回环容器和合成内容，Chromium 以 320、390 和 1366 像素运行。基线候选用 `pw155`，截图留在各轮输出目录的 `legacy/` 和 `candidate/`。

| 范围                   | 浏览器验收                                                                                                                                                         | 实际差异与取证                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E023、W041、W043       | 等待分类响应时保留同一空间的列表，越界页回落，只清除一个筛选。320 像素下断网切换类别、重连、输入中文搜索、按 Escape 只清除搜索。七条置顶显示六张卡并可打开完整列表 | `compass-flow-lib-base-a` 中 .81 保留 3 条并标记忙碌，原 3.0 显示 0 条。`compass-flow-library-fix-c2` 发现候选断网后没在重连时补读。`compass-flow-library-fix-d2` 双版通过，320 与 1366 像素的延迟筛选各只发 1 次新分类请求，对照 `320-library-offline-category.png`、`320-library-guiding-lights.png` 和 `1366-library-filter-held.png`。 |
| E024、W046             | 超长文中定位正文末段，标题接收键盘焦点，地址不变，使用两张授权图片、长链接和表格。空条目可起笔，只有题记时正常阅读。阅读改用大号无衬线字体后重新打开仍生效         | `compass-flow-read-base-b` 中 .81 有分类/标签深链、命名文章区域和起笔提示，原 3.0 缺三项。`compass-flow-reader-fix-d2` 双版均为打开只读 1 张图，定位到末段累计 2 张。对照 `320-reader-opening.png`、`1366-reader-opening.png`、`1366-reader-contents-jump.png`。                                                                           |
| E018、E022、W045、W047 | 留下草稿、继续编辑、放弃，真实新版本到达后比较中文草稿，确认丢弃时保持服务端较新内容                                                                               | `compass-flow-drafts-fix-b` 双版通过，冲突时的 Ctrl+S 和两步放弃零服务端写入。对照 `390-draft-leave-choices.png` 与 `390-draft-conflicting-revision.png`。这里的较早草稿指基于旧修订的草稿。                                                                                                                                               |
| E018、W045             | 首篇草稿保留正文和类型，同文档离开写作台。跨到另一空间看到空白编辑器，回原空间时未在地址指定类型也能恢复。断线保存保留文字，重连后才提交                           | `compass-flow-first-draft-a` 的 .81 与 pw170 均为 0。重连前库内无条目，手动重试各只多发一次 POST，返回 201，服务端保留中英正文和原类型。对照 `320-first-draft-{leave,reopened,offline,published}.png`。.81 遇到一次网络变更，重试初始读取。                                                                                                |
| E023、E024、W046、W047 | 归档、恢复、取消回收、从编辑地址恢复，以及回收后永久删除保护                                                                                                       | `compass-flow-recovery-fix-b` 双版通过。取消回收零写入，恢复没有恢复原置顶。风险确认通过后各只发送 1 次 DELETE，API 验证条目和历史返回 404。旧版要求勾选确认，3.0 要求键入完整标题。对照 `390-reader-in-trash.png` 与 `390-reader-permanent-delete-confirmation.png`。                                                                     |
| E025、W042、W044       | 预览切换到日冕后创建私人空间，取消或无效表单零写入。另一账号读取私人空间被拒绝。将管理者降为成员后提交旧表单，服务端拒绝并保留客户端上原来的输入                   | `compass-flow-settings-fix-d2` 双版通过，实际写入被拒绝返回 403，空间仍可读，服务端座右铭与修订未变。对照 `390-settings-private-solar-preview.png` 和 `390-settings-after-team-demotion.png`。                                                                                                                                             |
| E022、E024、W046、W047 | 同一文档从有本机草稿的条目切到另一篇。真实退出并登录另一个有访问权的成员，再打开同一共享条目                                                                       | `compass-flow-identity-fix-d2` 候选通过，同一账号的字体在切条目后保持，草稿提示按条目变化。换号后不能看到前一个人的草稿或采用其字体。对照 `390-reader-after-account-change.png`。                                                                                                                                                          |

`compass-flow-reading-types-d` 的全量前端类型检查为 0 错误、0 警告，星图专项单测 10 项通过。`compass-flow-{editing,media,permissions,contrast}-fix-c2` 另用双版复验了既有的艺术主题、读写、历史、背景及附件权限。设置和编辑复验曾遇到 .81 的 `ERR_NETWORK_CHANGED`，同一轮只重做读导航，创建和降权后的拒绝写入各一次。输入法覆盖浏览器 `composition*` 事件，未使用物理设备的输入法。

Firefox 和 WebKit 的候选对照同样在 390、1366 像素通过正文、背景、历史图像、目录落点、搜索刷新、暗色和 ZIP 下载，见 `compass-flow-contrast-final-firefox.log/.exit` 与 `compass-flow-contrast-final-webkit.log/.exit`。最终写作构建的清单 SHA-256 为 `d2a5079a00bc885fcb7c03ff6a72ef9c571ce9b54cfdf9c4266e94b943c7ef62`。

E022、W045 和 W047 的 `compass-flow-writer-limits-before` 在 390 对照中记录原候选禁用空标题的保存操作且缺少字段提示。.81 通过。`compass-flow-writer-limits-after` 双版均通过空标题提示、160 字计数、203 字标题超额、Ctrl+S 回到标题，以及 601 字副标题保存时回焦。修正前零次创建，修正后 1 次 201 实际回读两字段。`390-writer-invalid-baseline.png` 与 `390-writer-title-over-limit.png` 保留前后画面。`compass-flow-writer-editing-after` 在同一候选构建复验已有草稿、409、连写时正文焦点和选区、历史恢复及离线重试。构建和类型检查均为 0，Svelte 无警告。

W041、W043、E021、E023 和 E025 的 `compass-flow-space-switch-c` 在 320 像素双版通过。首次访问根路径，由用户确认创建唯一的私人空间，随后可从空库直接起笔。已有空间时优先打开个人空间，24 段的序言可展开收起。空间在同一页面内切换，两张封面通过对象 URL 读取后均与各自 PNG 原件一致。测试暂缓了团队封面的真实 HTTP 200 回包，切回个人空间并放行后依旧只看到个人封面。离开空间后旧对象 URL 无法读取。撤销成员资格后直接访问空间和图片被拒绝，包含携带旧 ETag 的请求。重新打开根路径回到个人空间。对照 `$L/compass-flow-space-switch-c/{legacy,candidate}/320-{compass-welcome,long-preface-expanded,personal-space-cover,shared-space-cover,personal-cover-after-revocation}.png`。

W043、W046、E023 和 E024 的 `compass-flow-markdown-before-b` 核对双版实际下载。单篇 Markdown 文件名去除冒号并保留 YAML、创建与更新时间、修订、题记及完整正文。全库包含归档，排除回收站。延迟读取两条中的首条后取消，浏览器未下载文件。pw170 单篇及全库导出都丢失了键盘焦点，取消也没有反馈。`compass-flow-markdown-export-after` 在 1440 及 320 像素确认这些交互修正，双版退出码均为 0。取证保留了两个实际 `.md` 文件以及 `1440-reader-markdown-saved.png` 和 `320-space-markdown-cancelled.png`。重试全库导出只新增一份文件。.81 复跑时遇到网络变更，发生在只读导航并在重试后继续。

W042、W044 和 E025 的 `compass-flow-team-settings-before-b` 候选已能在真实 403 后保留表单并改选团队，缺少团队搜索和仅成员身份的说明。`compass-flow-team-settings-after-b` 和 `compass-flow-team-settings-final` 双版均通过实际团队搜索、提交时撤销管理员身份、保留名称和座右铭、改选团队后创建、未加入账号读取被拒绝。候选搜索期间零额外列表请求。创建表单中预览显示当前团队，已创建的团队绑定固定。创建者降为成员后仍可读名称、座右铭、主题和共享信息，直接提交变更返回 403。取证见 `$L/compass-flow-team-settings-final/{legacy,candidate}/{320-team-selection,1440-team-sharing-fixed,320-team-create-denied,320-team-settings-read-only}.png`。

本轮候选构建为 `compass-flow-exports-team-web`，Vite 清单 SHA-256 为 `1a558f4757df8e2a4d664e3aa2617ebaaf8c51b277e43f345ce3b5b8a65aec52`。构建及全量类型检查退出码为 0，Svelte 为 0 错误、0 警告。Vite 报告有超过默认体积阈值的产物块。同一构建的 `compass-flow-settings-final` 和 `compass-flow-media-final` 双版复验私人设置、真实降权、背景焦点保存及清除、两张 WebP 的 ZIP 引用和原附件字节，退出码均为 0。

## 复跑

在已准备好的隔离实验室执行，构建名和取证目录使用新名字。复跑脚本为[隔离启动器](../../tools/rewrite/compass_flow.py)和[Playwright 流程](../../web/tests/compass-flow.mjs)。候选旧版的专项脚本仍可复验图册和星图仪。

```sh
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate138
source "$L/pw-env"
cd web
flock "$L/heavy.lock" nice -n15 pnpm build --outDir "$L/board/bundles/compass-flow-local"
cd ..
for suite in contrast media editing first-draft writer-limits permissions library reader drafts recovery settings space-switch markdown-export team-settings; do
  flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/compass_flow.py compass-flow-local "compass-flow-local-$suite" chromium "$suite"
done
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/compass_flow.py compass-flow-local compass-flow-local-identity chromium identity --version candidate
```

浏览器使用合成内容和固定回环服务。测试覆盖列出的操作，旧版规格表中的全部组合仍以原测试为准。触摸输入、离线和减少动态通过浏览器环境验证。物理手机、Android WebView、屏幕阅读器及打印机没有参加本轮实测。

| 旧版矩阵 | 可复验证据                                                                                                                                                                                | 本轮边界                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| E017     | `compass-flow-media-fix-c` 验证网盘背景选择、焦点、保存、重开与清除                                                                                                                       | 旧根路径样式组合未逐项复演                               |
| E018     | `compass-flow-editing-final-d` 验证草稿、409 后继续写作、Ctrl+S、历史恢复和离线保存。`compass-flow-first-draft-a` 补双版首次草稿跨页返回和跨空间隔离                                      | 离线场景为浏览器网络中断                                 |
| E019     | `compass-flow-media-fix-c` 验证一次格式选择、两张 WebP 及 ZIP 条目字节                                                                                                                    | 合成图未覆盖所有输入格式                                 |
| E020     | `compass-flow-media-fix-c` 与 `compass-flow-contrast-fix-c` 验证授权图像读写、正文和保留原件                                                                                              | 采样为 PNG 和 WebP                                       |
| E021     | `compass-flow-contrast-fix-c` 对照两个宽度的章页、暗色、背景和打印。`compass-flow-space-switch-c` 增测根路径私人空间、团队与个人封面和撤权。另有候选 Firefox 与 WebKit 证据               | A4 经浏览器打印预览，物理打印机未测                      |
| E022     | `compass-flow-editing-final-d` 验证新建、编辑和保存后连写；候选增测折叠详情、中文标签和去重                                                                                               | 旧版编辑器全部输入法组合未测                             |
| E023     | `compass-flow-library-fix-d2` 增测组合筛选、重连、页码、中文搜索和完整置顶列表。`compass-flow-space-switch-c` 展开和折叠序言，`compass-flow-markdown-export-after` 验证书库实际下载及取消 | 复杂数据分布、跨设备回读与一部分旧版各路径断言未逐项复演 |
| E024     | `compass-flow-reader-fix-d2` 增测长文双图、目录、元数据深链、空阅读页及阅读偏好。`compass-flow-markdown-export-after` 核对单篇文件和导出回焦，另有 `compass-flow-recovery-fix-b`          | 旧版的历史版本对比、恢复冲突组合仍有未逐项复演部分       |
| E025     | `compass-flow-settings-final` 增测私人创建、无效表单与降权保留表单。`compass-flow-team-settings-final` 证实团队创建、撤权和成员只读摘要。另有 `compass-flow-media-final`                  | 未逐项覆盖不同语言和表单长度的全部组合                   |
