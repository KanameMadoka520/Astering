# 弱网切换与当前输入

## 实际行为

用户点击侧栏 14 个主要入口时，先加载该页面公开的本版本构建产物。入口下载成功且当前账号、来源地址、最后一次选择都没变，才通过原有离开检查并切页。此时目标页才能发起受保护的查询。新标签、浏览器历史、修改键、外部链接和无权限页面继续走各自的路径。没有将业务请求放到预加载或后台重试里。

180 ms 仍需等待时显示目标名称和留在原页的入口。用户可按 Esc、继续输入或选择其他入口。请求超过 20 秒则提示失败，过期请求即使返回也无法跳转。动态导入本身不能取消，浏览器可能继续接收静态资源。现场重试只重新尝试打开目标，反复失败后可另开标签。当前输入不经 URL、localStorage 或 sessionStorage 转移。新标签不继承输入。

阿罗娜向外壳报告本次登录是否有未发送内容。普通页内导航保留内存草稿。刷新或关闭浏览器时，有文字或排队中的插话才注册离开提醒，受浏览器交互规则限制。常规手动刷新、系统强制关闭、换号或退出后不会自动恢复仅存在内存里的文字。仅在跳转失败且重试也失败时，允许下文所述的主动、一次性带稿刷新。参见[中断发送与插话](ARONA-DELIVERY.md)。

## 复验

在只含合成账号的实验网内使用 tools/rewrite/lab run 执行。版本和用户名由驱动固定，脚本只加载受限引擎环境，Node 不接收数据库连接字符串。产物目录名位于实验目录的 board/bundles 下，证据目录不可复用。

```sh
python3 -Bu tools/rewrite/browser_apps.py navigation pw150 dual-nav150b-chromium chromium --version both
python3 -Bu tools/rewrite/browser_apps.py navigation pw150 dual-nav150a-webkit webkit --version candidate
python3 -Bu tools/rewrite/browser_apps.py navigation pw150 dual-nav150a-firefox firefox --version candidate
python3 -Bu tools/rewrite/browser_apps.py page-timing pw148b dual-route148b1-chromium chromium --version candidate
ENGINE=chromium A3_WEB="$ASTERING_LAB_DIR/pw150-web" python3 -Bu tools/rewrite/view_recovery.py
```

- gate138，pw150 的 Web 清单 SHA-256 为 `59df7fcbe0efcfd312aab0ae11af893c424936fd69de1b6afb2ca02030571fc0`。Chromium 1440/390 真实登录对照 .81。Firefox 320 和 WebKit 390 以候选版补验故障。浏览器测试都禁用服务工作线程，外部服务未参与。实验期间不重启数据库或改动 Docker 网络。初次旧版 Chromium 运行发生 ERR_NETWORK_CHANGED，保留原始日志，用互斥实验重新验证。
- 双版均从带草稿的阿罗娜进入日历、网盘、项目时间线再返回。每个模块初访各一次对应查询，短时间再进均未重复读取，也没有额外 /user 读取。候选版网盘分片返回 503 后可原页重试，整段只有一个文档和一次网盘读取。分别验证拖住响应后继续编辑、主动留在原处、Esc、改去日历，迟到响应没有触发网盘读取。Chromium 使用原生离开对话框并取消，另外两个引擎检查 beforeunload 可取消事件。覆盖故障的合成草稿未写本地存储。
- recover150f 三引擎各通过 12 个错误恢复分组，核对 99 个引用、74 个异步入口、JS/CSS 异常及子弹窗。不代表全部入口都实际注入过异常。chat150.unit 5 个文件 24 项通过。

## 性能观测

dual-nav150b-chromium 使用 768 Kbit/s、180 ms 的模拟弱网，390 像素额外用 4 倍 CPU 降速。下表从实际链接 click 到有目标内容的帧再过一帧，单位为 ms。每项单次，包含首次下载，不能当作 P95。另记驱动含打开手机抽屉与自动等待的总用时。后者在候选回访时分别为 354、344、314 ms，旧版为 693、710、780 ms。

| 页面 | .81 手机首次 | 候选手机首次 | .81 手机回访 | 候选手机回访 | 候选桌面回访 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 日历 | 1158 | 1521 | 149 | 133 | 43 |
| 网盘 | 643 | 838 | 152 | 129 | 43 |
| 项目时间线 | 1022 | 827 | 199 | 114 | 47 |

日历和网盘首次访问仍偏慢。回访保留了原有查询的有效期，过期或权限变化时仍要重新读取。

dual-route148 的 A1/B1/B2/A2 使用冻结源码和同一服务，唯一变量为日期格是否等到量出容器后挂载。两种宽度、每轮每入口 20 次，合计 480 次。以程序点击链接开始计时，不含展开抽屉和测试驱动等待；此项单独降速 CPU，没有设网络限流。每个值合并同版两轮 40 次取最近秩。390 像素的时间线中位数从 155 降到 117 ms，P95 从 203 降到 167 ms。日历和网盘 P95 分别维持 143 和 113 ms。1440 像素时间线 P95 从 37 变为 38 ms。手机时间线离 150 ms 目标还有余量需要优化。原始探针会重复计入嵌套节点，已按节点身份去重，本轮不以挂载计数作为验收结论。

## 已激活 Service Worker 后的手动恢复

初次打开时由 Service Worker 协调资源重试。如确实失败，浏览器可能把失败记在当前文档的模块表里。旧候选 pw153 的 Chromium 和 WebKit 在网络已经恢复、用户点击重试后仍停在阿罗娜。修复后，收到后续独立的加载请求时才为失败脚本使用受限的备用导入标识，仍只允许当前页面注册表里的公开入口。初次访问不会叠加第二轮自动重试。样式表交由 Vite 原有加载逻辑恢复。没有重放 API，也没有将接口响应缓存到 Service Worker。

`dual-sw155a-{chromium,webkit,firefox}` 三份退出码均为 0。1440、390、320 宽度各试验日历 JS/CSS 单次失败与连续失败。固定上游仅为 127.0.0.1 的临时 Rust 实例，HTTP 中转在到达工作线程前注入 503。各引擎确认浏览器实际受本次构建的工作线程控制。一次故障两次请求成功，连续脚本故障两次尝试后停在原页面，手动重试第三次成功。每例保留原始输入，只有一个页面文档、一次日历读取，缓存内全为公开资源。未受控的 `recover155r` 同时复测三引擎，每个 12 组，含缺失文件和对话框。此处仍是浏览器模拟尺寸，并未包含物理安卓机。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/browser_apps.py active-navigation pw155 dual-sw155a-chromium chromium --version candidate
```

## 任务正文、日历背景与断网后的授权

`dual-task161a-chromium` 对照了 .81 和 Rust 的真实任务链接。旧候选 pw159 在打开看板描述编辑器后离线会把光标锁在恢复对话框之外。现在只有已通过任务授权的登录用户、正在输入的正文和唯一的详情弹层能进入本地编辑状态。冻结兄弟操作，保留退出入口，暂停自动保存和上传。在实时断网时不查询联想的成员名单。重新连接要同时核对目录、看板和已打开任务，继续编辑或明确保存才会提交。失去读取权限会销毁对应的本地描述和评论草稿。

`dual-task163d-chromium` 的双版、同编号 WebKit 与 Firefox 的新版均正常退出。每个新版本用隔离库运行八组，登录与读写均经真实 API。浏览器认证使用测试用户自己的 cookie，第二位项目所有者用单独的凭据上下文。验收同时断言页面实际身份和服务器拒绝状态。

- 1366/390 从任务直链进入看板，断网前后编辑同一段。390 下在断网和重连后分别等待 5.25 秒，均跨过自动保存窗口，再手动保存。恰好一次写入并读回拼接后的文字。
- 1366 下他人修改正文时展示两个版本，390 下所有者撤销项目权限，后端直接 GET 返回 403，再联网后详情消失、草稿清除。两者均无页面写入。
- 在日历议程打开一条任务，1366/390 连续让详情与编辑任务 JS 获取失败，375/320 则对详情和截止日期 CSS 返回 503。各有受控和未受控页面。验证错误可读、分别重试两层面板、按钮高度与样式、无任务写入、只取一次主文档、关闭回到原日期及项目。原版日历做 1366 JS 故障对照，需要显式确认整页刷新。
- 自动请求仍受 10 秒三次总预算限制。只有明确重试的已登记失败脚本，可以再使用该模块尚余的恢复地址，总共至多三个。不会从网络消息或用户输入构造脚本路径。CSS 不借用此分支。pw162 曾在同一页第二个面板手动重试时被全局配额挡住。

复验时令冻结目录名指向当前快照，替换证据目录以免覆盖已有结果。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/browser_apps.py task-resume pw163 dual-task163d-chromium chromium --version both
tools/rewrite/lab run python3 -Bu tools/rewrite/browser_apps.py task-resume pw163 dual-task163d-webkit webkit --version candidate
tools/rewrite/lab run python3 -Bu tools/rewrite/browser_apps.py task-resume pw163 dual-task163d-firefox firefox --version candidate
```

## E045　连续失败后主动带稿刷新

- 阿罗娜完整对话页打开其他模块失败时，第一次重试仍在当前文档。再次失败可留在本页、在新标签打开目的地或选「保留草稿并刷新」。确认前不写入任何文字。刷新后停留于原对话，提示核对模型与权限，由用户决定是否发送。
- 一次只处理一段无歧义的普通输入，最长 12,000 个 UTF-16 码元。多个未发草稿、未确认请求、正在发送、暂存的前稿和待处理插话均不允许此操作。保存时再检查输入未变、当前路径及其他离开保护。Web Crypto 或标签页临时存储不可用时不刷新。
- 使用浏览器 Web Crypto 将文字加密暂存在本标签页的 sessionStorage，密钥按当前登录会话独立派生，地址和三分钟有效期参与认证。只有原地址的 reload 导航、登录成功且原对话可用时读取一次，使用后清除。未传递附件、执行授权、请求 ID、模板或密钥。不会抵御同源恶意脚本或已被控制的设备。异常关闭后不保证恢复，过期或无权打开原会话时不会恢复文字。
- `draft180-unit.log` 的 3 个文件 23 项通过，覆盖同会话续期、不同账号及同账号另一次登录、篡改与过期、错地址、确认中修改、多段冲突和存储拒绝。`pw181` 正式 Web 构建和类型检查通过，Svelte 0 错误 0 警告。`dual-carry181a-chromium` 以 1440 既有会话和 390 新会话对照 .81 与 Rust，`dual-carry181b-webkit` 与 `dual-carry181c-firefox` 在 390 与 320 复验候选。服务端使用隔离副本及 opt158。在真实网盘脚本上重复返回 503，确认对话可取消、恢复文字一致、无自动发送、只有一次额外文档加载，清空后二次刷新不再恢复。候选的故障页没有注册服务工作线程，工作线程下的自动重试见本文件前几组浏览器测试。
- 复跑使用 `tools/rewrite/browser_apps.py draft-reload <构建> dual-<标记> chromium --version both`，仅在隔离实验命令下运行。

## 2026-12-29　首次打开时的主脚本、主样式和页面分片

- 首屏文档保留可独立显示的中英提示。正常启动 400ms 后才可见，长等待 7s 后出现手动重试。收到加载结束事件后如仍未启动，立即给出失败提示。点击后按原 URL 重载一次，保留查询项和片段。未启用 JavaScript 时显示手工刷新说明并隐藏不可用按钮。
- 失败样式在 Chromium 和 WebKit 仍可能具有非空 `CSSStyleSheet`。首次验证 `dual-opening183a-chromium` 与 `183b-webkit` 都抓到未排版页面已开始读接口。现以主样式应用后的标记判断能否挂载，核对主 CSS 被拒绝、仅延迟 700ms 后正常到达两种情形。前者在主动重载前没有业务读取，后者持续等待后挂载，只有一次文档导航。
- 测试发现只可访问内部站点的浏览器仍可能告知离线。页面分片中断时保留人工检查入口，仅用户主动点击且设备报告离线时用无凭据、无缓存、无来源页、拒绝重定向的 `HEAD /` 检查当前站点。最多等 5 秒。收到 503 时留在原页，下次点击确认站点可达且地址未变后再次核对未保存的工作。退出时中止该探测。不会自动发送消息、重复写入或自动刷新。
- `pw185` 的 worker、Vite 和 Svelte 检查均退出 0，类型诊断 0 错误 0 警告。opt158 的 `dual-opening185a-chromium` 双版 1440 英文与 390 中文，候选 `dual-opening185b-webkit` 390 与 `dual-opening185c-firefox` 320 均通过。两版各自真实登录，主 JS 和网盘分片返回 503 后手动重载；候选另验主样式故障、延迟成功、页面分片出错后网络状态与受控检查结果相反。三引擎 `recover185-*` 均用 gate138 运行各 13 组，含浏览器关闭 JavaScript、主脚本失败、侧栏与嵌套对话框恢复。旧网盘初用定位按新的独立引导组件同步。该组均无接管页面的缓存工作线程，工作线程接管后的验证单独记录。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/browser_apps.py start-reload pw185 dual-opening-local chromium --version both --isolated
tools/rewrite/lab run python3 -Bu tools/rewrite/browser_apps.py start-reload pw185 dual-opening-touch webkit --version candidate
A3_WEB="$ASTERING_LAB_DIR/pw185-web" ENGINE=firefox A3_RECOVERY_CASE=all tools/rewrite/lab run python3 -Bu tools/rewrite/view_recovery.py
```

## 网盘加载提示与实际触点

在 opt158 上以 `browser_apps.py activity pw192 dual-activity192a-chromium chromium --version both` 运行。旧版和新版各用桌面英文 1440 及手机中文 390。先让真实目录请求在途，再检查搜索框中心命中、获得焦点、输入和回车。旧版两个尺寸触点均命中提示层，原有脚本直接填值仍可继续，不能据此判定可点击。改前候选 `dual-activity191before-chromium` 也在 390 复现触点被挡。

独立网盘把网络状态放在列表和多选栏之间，详情最多占 19dvh 或 156px，弹窗继续优先使用弹窗内的状态位。修复后两个尺寸都能通过实际指针激活输入框。目录等待只显示资源及耗时。进入对话框后，96 KiB 合成文件限速下显示接收量，并核对下载内容一致。双版测试退出 0。另一组 `network192b` 在 768/512 Kibit/s、180 ms 往返下覆盖 1366、390、320，等待、收起、下载和字节校验全部通过。

## E057　浏览器刷新和从另一页追加语音草稿

- `dual-draft248base-chromium` 以 390×844 复现 .81 的完整路径。已经输入文字后从 /ai 完整导航到工作台，在语音控制里明确选择追加。旧版保留前稿，候选只剩新的语音。原来的同文档测试没有发现这一点。
- 本次正常离开时只保护当前可见且上下文明确的一份阿罗娜未发文字。就地编辑时用 Web Crypto 在内存准备有时效的密文，不写磁盘，不跳过离开保护。不保存请求、模型、待审核操作、附件或令牌。浏览器触发 [pagehide](https://developer.mozilla.org/en-US/docs/Web/API/Window/pagehide_event) 时，内容与用户仍相同且没有其他未发稿，才写入本标签的 [sessionStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage)。显式「保留草稿并刷新」使用单独的记录，优先使用。普通刷新只在当前登录、原始完整地址和已获准进入的会话读取一次。记录从准备起三分钟内有效，停留在输入页期间会更新内存中的准备结果。
- 外页明确选择「追加到草稿」才可额外接回此前 /ai 空白会话的稿件。项目专用页与既有对话不可串用。另有编辑、地址或身份变化、带 opener 的窗口、非同次登录时不能从外页取回。用户清空、切换会话或已开始编辑后不会覆盖当前文字。只显示在输入框，仍要由使用者核对并提交。
- 安全边界限于正常浏览器与受信的同源代码。脚本权限被破坏、无痕模式禁止存储、尚未完成准备、移动端强制终止且没有 pagehide 等条件下不能保证恢复。无明文降级。
- `dual-draft251a-chromium`、`251b-webkit`、`251c-firefox` 使用 gate245 + pw251 退出 0。320 检查可选可见笔记引用，390 检查整页返回工作台、两次追加、刷新恢复、清空后再次刷新及人为延后读取期间输入再清空。无任务、会话或模型写入，存储无测试明文。`draft251ut` 共 663 项通过，覆盖退出、换身份、不同会话、地址、时钟、存储失败和输入竞争。`dual-carry250a-chromium` 的 1440 既有会话和 390 新会话重复尝试网盘脚本失败后，仍可显式恢复。
