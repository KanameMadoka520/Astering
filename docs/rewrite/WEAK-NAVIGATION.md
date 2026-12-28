# 弱网切换与当前输入

## 实际行为

用户点击侧栏 14 个主要入口时，先加载该页面公开的本版本构建产物。入口下载成功且当前账号、来源地址、最后一次选择都没变，才通过原有离开检查并切页。此时目标页才能发起受保护的查询。新标签、浏览器历史、修改键、外部链接和无权限页面继续走各自的路径。没有将业务请求放到预加载或后台重试里。

180 ms 仍需等待时显示目标名称和留在原页的入口。用户可按 Esc、继续输入或选择其他入口。请求超过 20 秒则提示失败，过期请求即使返回也无法跳转。动态导入本身不能取消，浏览器可能继续接收静态资源。现场重试只重新尝试打开目标，反复失败后可另开标签。当前输入不经 URL、localStorage 或 sessionStorage 转移。新标签不继承输入。

阿罗娜只将当前登录会话的“有无未发送内容”交给外壳判断。普通页内导航保留原有草稿。刷新或关闭浏览器时，有文字或排队中的插话才注册离开提醒，受浏览器交互规则限制。确认刷新、系统强制关闭、换号或退出后，不会复原仅在内存里的内容。旧版在部分硬刷新后能从浏览器存储恢复聊天，这里存在有意差异。参见 [中断发送与插话](ARONA-DELIVERY.md)。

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
