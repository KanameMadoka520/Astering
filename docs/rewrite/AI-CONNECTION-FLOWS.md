# 模型、语音与 MCP 操作复验

以下操作通过标准 Rust 服务和构建后的 Svelte 页面完成。模型和出站 MCP 使用内部 Docker 网桥上的合成 HTTPS 服务。测试在独立临时库运行，浏览器只访问候选站点。报告不保留密钥及真实提供商信息。

| 编号 | 操作与实测证据 |
| --- | --- |
| W020、E071、E163、E164 | `/user/settings/ai` 导入隔离模型目录。上下文 1,048,576、输出上限 32,768 和图像输入作为供应商建议，用户可明确采用。改为自己的容量、输出上限及压缩阈值后，重新读取目录并保存再读均保留。另一个标签页复制已保存的连接时，密钥仅在服务端复用。默认项、编辑中的源草稿和另一条连接分别保留。跨地址复用由真实保存接口拒绝。Chromium 320 和 Firefox 390 的证据分别为 `model-edit-ui1-chromium`、`model-edit-ui1-firefox`。 |
| E153、E164 语音 | 两个独立账号在同一运行中的候选站完成授权、选择默认、撤销和重新选择。默认共享 30 天，可设为直到撤销。接收方通过真实 WebSocket 收到提示，个人编辑草稿保留并可保存。撤销前调用合成语音成功一次，撤销后用旧连接调用返回 400 且无新的提供商请求。语音诊断经浏览器选取合成 WAV，换文件后清除原测试结果，停用连接后相应默认项清空。证据为 `model-grant-final-chromium`（320）与 `model-grant-final-firefox`（390）。 |
| E153、W020 共享文字模型 | `tools/rewrite/arona_live.py shared-chat` 使用 Chromium 320 的接收方和 1366 的分享方。真实设置只公开模型使用权，接收方明确选为默认项后发送首轮。第二轮模型正在流式返回时撤权，Rust 提前终止并记录 `CONNECTION_UNAVAILABLE`，浏览器移除发送入口且保留未发送文字。旧 ID 直接请求返回 400，未开启新回合。再次授权产生新 ID，接收方得在原对话中明确选择，保留的草稿才从新授权到达隔离 TLS 模型一次。网关和 WS/SSE 走正式链路，模型回复为本地替身。`arona-shared-chat-live4.log` 和 `.exit` 记录通过，退出码为 0。 |
| W020、E164、E167 手机模型目录 | Chromium 320 与 WebKit 390 的英文界面都能切换四种文字协议。已保存的 Anthropic 连接实际向隔离 TLS 目录发送两页请求，Rust 使用游标并去重。页面将 65 个候选分为 30、30、5 项，搜索、键盘翻页、触屏选择及回到获取按钮均通过。模拟服务拒绝文字连接的凭据时真实接口返回 502，语音目录被限流时返回 429。提示与原输入均保留，可立即重试。文字和语音可各自改为手填模型，切换和重载后各自保留默认项。真实提供商、协议请求地址预览和旧套件中其他页面不包含在这组验证内。Rust `gate138` 与网页 `model-mobile-ui2` 的证据为 `model-mobile-live3` 和 `model-mobile-live4`，退出码均为 0。 |
| W023、E160 | 两个独立账号使用 `/user/settings/mcp`。页面提供六种客户端说明，示例以环境变量和占位符引用密钥。新建表单必选 `mcp:access`，常用预设包含任务更新和用户查询。切换仅连接后精确加入 `tasks:read_one`。令牌签发后只显示一次，关闭及刷新后查询不再返回可用密钥。真实 `initialize`、`tools/list` 与 `tools/call` 仅能读取已授权任务，另一账号私有任务和写操作均被拒绝。撤销后原令牌失效。证据为 `mcp-ui-inbound1`（Chromium 320）和 `mcp-ui-inbound2`（Firefox 390）。 |
| E166 | 同一账号测试已授权的私网 TLS 工具目录，分页得到两项工具。只读与高风险依据个人信任设置显示，响应中的合成服务密钥已脱敏。另一个账号看不到这条连接。另一个标签页可保存无密钥、停用的 Wallos 模板，该操作不会请求 Wallos。保留自定义连接草稿并明确刷新后可保存，也保留新添的模板。同一连接已被另页修改时，原草稿保留且禁止覆盖。证据为 `mcp-ui-external1`（Chromium 320）与 `mcp-ui-external2`（WebKit 390，追加同连接冲突）。 |
| E166、W020 场景与工具权限 | 保存并使用个人默认场景，同一会话切换场景仍保留已选服务器，另一会话需自行选择。正式 Rust 执行链经两台隔离 TLS 服务，合成模型发现工具后获准调用一项明确受信的只读工具。另一项即使带有服务商的只读声明也未抵达工具执行。另一标签页修改已选连接后，发送时旧修订被 409 拒绝，草稿保留并提示重新勾选，服务端没有开启新的模型执行。证据为 `mcp-ui-conversation3`（Chromium 320）与 `mcp-ui-conversation-final`（WebKit 390，追加只读声明与硬刷新复验）。 |
| E166 运行中撤销信任 | 合成模型经真实工具目录读取且仍在流式响应时，同一账号在第二标签页取消对工具 `first` 的免审信任。流继续提交该工具后，Rust 结束回合并记录 `MCP_CONNECTION_CHANGED`，没有执行记录。切换模板后旧修订继续被拒绝，稿件保留。显式勾选更新后的连接允许发送下一轮，但服务拒绝旧工具，即使工具目录仍自称只读。两轮合计没有任何 `tools/call` 到达 MCP 服务。证据为 `mcp-revoke-ui3`（Chromium 390，gate138）和 `model-mcp-revocation-live2`（WebKit 390，gate224）。新界面应用场景后返回原配置弹窗，测试直接在该弹窗内选取工具服务。同构建的 `model-mcp-conversation-live2` 在 Chromium 320 从实际只读调用走到确认丢弃未发送草稿并刷新。已存模板仍选中，同一对话的外接权限需重新勾选。 |

## 两个标签页保存同一份设置

原构建的 `model-edit-reproduce3` 与 `mcp-ui-external-base1` 在真实接口收到 409。打开的编辑框仍有输入，无法读取最新设置继续保存。现在可以在编辑框中刷新并继续使用原草稿。刷新期间暂停提交。保存时仍使用服务端版本条件。若另一页改的是当前连接，界面保留草稿并禁用覆盖，可退出核对新设置。模型配置的比较使用服务端公开的连接选项，原地址上留空的密钥由服务端保管。MCP 使用服务端签发的单连接修订。新接口权限和目标绑定维持原约束，详见[模型与 MCP 出站](EGRESS.md)。

## 同页保存独立 MCP 连接

`arona-mcp-draft245-base1` 在 gate245 与 `pw247-web` 上无法暂存打开的自定义连接后再添加 Wallos，退出 1。`arona-mcp-draft245b-live1/2` 使用 Chromium 320 英文和模拟触屏 WebKit 390 中文，均退出 0。暂存前提示将移除手填密钥和含凭据或参数的地址，选择继续编辑保留当前输入。确认后同页可独立保存停用的 Wallos，并看到未填密钥时的测试说明。恢复自定义草稿后用同一已保存目标真实读取合成工具目录，只有原绑定密钥到达该服务。另一标签修改同一连接后，恢复的草稿仍可查看和另行暂存，但不可测试或写入。重载后草稿清除，独立连接仍在。再次改变目标并暂存后，留空密钥实际保存返回 200，旧密钥、启用和信任权限清空。两轮没有 Wallos 请求。`.81` 的 `arona-mcp-draft245b-legacy1/2` 分别用 Chromium 1366 英文和 WebKit 390 中文，通过真实并列卡片保存，原草稿保持且无密钥不发测试请求。使用 `mcp_ui.py` 的 `drafts`、`drafts-legacy` 和 `--language zh-CN` 复跑。

## 复验入口

`tools/rewrite/lab run python3 -Bu tools/rewrite/private_models_ui.py <实验室构建目录> <证据目录> chromium 320 --suite editing` 复验模型设置。`--suite reproduce` 用于带有旧编辑器的构建，检查同一失败。`--suite grants` 复验服务重启及关闭共享策略，`--suite live-grant` 复验同一服务内的实时撤销及语音诊断。

`tools/rewrite/lab run python3 -Bu tools/rewrite/private_models_mobile.py <实验室构建目录> <证据目录> chromium 320` 复验移动端目录和连接切换。也可使用 `webkit 390`。构建 `model-mobile-ui2` 的网页和类型检查均为 0。基线 `model-mobile-base4` 在实际凭据拒绝后丢失重试按钮的焦点，`model-mobile-clean-base1` 在重新打开已保存的语音配置且没有修改时误弹放弃确认。修复后，复选框保持服务端给出的值直到用户修改，干净的配置可直接关闭。清空已有语言提示或重新输入密钥时，实际浏览器仍会要求确认。保留服务器存储的密钥不需要把值读到浏览器。

`tools/rewrite/lab run python3 -Bu tools/rewrite/mcp_ui.py <实验室构建目录> <证据目录> chromium 320 inbound` 复验入站 MCP。`external` 使用内部 HTTPS 绑定，`external-reproduce` 用于旧构建复现，`conversation` 运行模型与 MCP 的实际对话，`revocation` 在流式对话中撤销真实 MCP 信任。每个证据目录由脚本创建，退出码与日志另行保留。

## 现有交互边界

场景模板跨页面和设备读取，远程工具授权范围由当次对话明确选择。硬刷新会保留已保存的场景，需重新勾选外接工具。客户端连接说明只在 Astering 页面核对，测试中的真实 MCP 请求由同站 HTTP 客户端发出。连续听写的实时供应商传输与阿里云专属工作空间不在本轮合成 WAV 文件复验范围内。

## 手机编辑模型时查看目标地址

`model-preview-base1` 在 Chromium 360 使用正式设置接口打开连接，切换到第一种协议时找不到目标预览。gate220 和 `model-preview-ui2` 的 `model-preview-live1/2` 分别以 Chromium 360、WebKit 390 退出 0。两轮验证四种协议切换时立即显示目标地址、保留长路径前缀、区分两种 Gemini 模式。带账户信息、查询或无效 Gemini ID 的输入不会显示为预览。预览本身没有网络请求；随后真实目录请求仍走隔离 TLS，手填文字与语音模型均保存重开。专属工作空间见[地区与密钥专项](SPEECH-PROVIDER-FLOWS.md)，其他旧版分项见[旧版操作对照](AI-CONNECTION-CASES.md)。

gate245 的 `model-mobile-public245-live1/2` 按 E167 的宽度在 Chromium 360、触屏 WebKit 390 英文继续完成后半段。保留文字、语音的各自默认后，进入阿罗娜，确认使用所选文字模型。继续用同一登录预览和发布临时公开日程，两次 POST 均返回 200。打开公开页面、展开可用时间并逐页检查横向尺寸。两次整体退出 0。模型目录仍由隔离 TLS 模拟，无实际推理、音频或公开部署。

同样两宽的 `model-mobile-gemini245e-live1/2` 再跑整段并使用原规格的 Gemini 同源替身。页内核对了 `gemini` 和当前界面语言，选中候选后手填，保存时密钥仍只在服务端，重载能回读协议及模型。先前 `model-mobile-gemini245d-live2` 在 WebKit 缺语言请求头，退出 1。修后浏览器明确发送当前界面语言，构建和整站类型 `arona-ai-settings245e-{bundle,type}` 均退出 0，无类型错误或警告。Rust 的隔离私网模型路由没有启用 Gemini，目录以旧规格的同源响应模拟。请求真正的私网 TLS 目录、保存、阿罗娜设置和公开日程各自独立核对。

## 集中管理已共享的连接

只有设置接口返回授权控制信息的账户可打开共享管理。页面显示活跃授权数量，可按连接类别、名称或模型过滤。查看收件人、确认授权和撤销继续使用原权限和独立接口。普通接收方直接打开相同 URL 时仍只能看到自己的模型设置。

gate220 的 `model-outgoing-live5/6` 分别为 320 中文 Chromium、390 英文 WebKit，均退出 0。向两位同名账户一次授予文字连接、将同一位收件人的语音设为长期共享、按模型搜索、更名、退回撤销确认后再撤销。分别在两位收件人的独立浏览器会话中核对状态。撤销一位的文字授权后，另一位的文字授权和原收件人的语音授权均在。已有私有连接草稿保留，接口未返回密钥或上游地址。旧候选 `model-outgoing-base1` 缺入口，退出 1。前三次中间失败用于修正筛选器的可访问标签和等待实时订阅的测试时序。

在 gate245 与 `pw247-web` 上，`arona-ai-revoke245-base1` 的真实撤权返回 204 后，收件人打开私有连接编辑器时仍显示已撤销的文字卡片，退出 1。修后 `arona-ai-revoke245-live1/2` 在 Chromium 320 中文、触屏 WebKit 390 英文均退出 0。实时事件只触发经登录校验的读取，撤权卡片即时移除。对话框内提示已选默认不可用，提供继续编辑和保存所需的原稿与焦点。保留编辑时取得的设置版本，避免把别处写入当作已确认。再次向服务端选择原授权返回 400。直接续写并保存个人连接返回 200，另两项授权保持，合成模型没有收到调用。`.81` 的 `arona-ai-revoke245-legacy2/3` 使用隔离 Go 服务与 WebKit 390、Chromium 1366，通过测试同页移除卡片和提示失效、保持私有草稿。两版复验入口是 `private_models_ui.py` 的 `--suite outgoing` 和 `--suite outgoing-legacy`。

### 首次打开时收到新共享

原 `arona-ai-source245h-base1` 在 Chromium 1440 复现首次读取与实时订阅之间发生的授权遗漏。授予语音连接返回 201，独立读取证明该接收方已获得新授权。浏览器测试只暂缓同源服务器的真实认证应答，等待授权写入后再交给页面。旧设置页在完成首次订阅后没有补读，页面一直没有显示新连接，退出 1。登录、授权、实时连接及设置读回均使用真实 Rust 服务，浏览器没有模拟任何广播消息。

首次订阅后仅复核已使用的模型相关目录。此前发出的读取若未完成，先保留该请求，同账户仍在页面时再补读一次。首次目录复核使用单独的通知，真实的连接变更继续使用权限变更通知。首页未使用模型时没有额外目录读取。

`arona-ai-source245h-live1/2` 用 Chromium 1440 英文和触屏 WebKit 390 中文重跑 gate245，均只补读一次并显示新共享。两个浏览器都核对只有共享文字模型时首次发送禁用，选择器初始为空，须主动选定。指定普通听写连接后，站点语音控制仍默认本站识别。手动选择共享来源后关闭再打开，当前会话保留目的。两次未开麦或访问提供商。随后撤销真实文字授权，原编辑稿可保存，语音授权及另一账户的文字授权仍保留。日常 Chromium 320 中文 `arona-ai-source245h-revoke3` 同样退出 0。构建、整站类型和 164 项相关单测均通过，`arona-ai-settings245h-{bundle,type,unit}` 退出 0。

独立的 `arona-ai-source245k-capture1` 在 Chromium 1440 退出 0。现有共享模板已选定，本站语音 WebSocket 已发出合成句子的第一批音频后才放行应用首次订阅。目录补读完成时原麦克风仍在收音，真正的站内识别结果进入审核框，句子完整，没有提交指令或调用共享模型。随后让同一收件人离线，实际撤回文字授权，恢复后自动读回变更并保留正在编辑的私有草稿。最后暂缓同一标签的新握手并退出，旧连接关闭且无后续目录读取，切换到另一账户只显示它自己的共享。测试用固定合成 WAV、隔离站点和私有识别进程，没有使用硬件麦克风。

可用 `private_models_ui.py` 的 `--suite outgoing --with-site-source --language en` 复跑首连。要复跑录音和换号组，另加 `--check-voice-capture`，并按[站内语音操作](VOICE-JOURNEY.md)指定固定合成音频目录。

## 目录键盘和 OpenAI 识别预设

gate220 与 `model-options-ui2` 的 `model-keyboard-live1/2` 在 Chromium 360、WebKit 390 均退出 0。实走真实目录、方向键进入和退出结果、回车选中、Esc 返回获取按钮。改变地址时，原地址的真实目录已由 Rust 返回，浏览器试验控制响应晚于改址送达，候选和手填 ID 保持新地址的状态。`model-keyboard-base1` 退出 1，搜索后按方向键不进入候选。

同一构建的 `model-openai-live1/2` 在 Chromium 320 中文、WebKit 390 英文均退出 0。两种实时模型用真实设置接口保存，导航选项报告 24 kHz 与流式识别，无密钥和上游地址。切换到 Whisper 时，界面移除当前模型不支持的提示和热词输入。切回支持的模型后原内容可编辑。两种模型使用同一连接时保留低延迟和默认连接。仅在实验站保存与读回配置，无 OpenAI 连接或录音。给 `speech_provider_journey.py` 添加 `--openai` 可复跑此分项。

## 当两台设备都在换密钥

原构建 pw150 的 `key-rebase150-chromium-320` 在只轮换密钥的分支收到真实 409。刷新后公开字段与原先相同，旧页面却重新启用了保存按钮。密钥只存在服务端，客户端对比公开字段无法判断它是否已改变。

pw151 在有冲突的连接里保留未保存的输入。正在编辑已有密钥的连接且填写了新密钥时，刷新后须明确同意替换。改动密钥栏或出现下一次版本冲突后，之前的同意失效。留空时可继续沿用同一端点的最新密钥，地址变化仍受独立的服务端约束。刷新还会重新读取共享人数、重置共享影响提示。复制连接会核对目标标识是否已经存在。

gate138 的 `key-rebase151-chromium-320`、`key-rebase151-chromium-1366`、`key-rebase151-webkit-390`、`key-rebase151-firefox-320` 均退出 0。加载模型列表时，隔离 TLS 服务仅记录是否收到了由另一标签页刚刚保存的新值。清空当前输入并保存后，模型列表请求确实用了新值。连接读取没有返回旧密钥或新密钥。还复核了同时修改同一名称、修改其他连接、副本和能力参数、不同地址复用密钥被拒绝。服务和凭据均为合成，未接触站点用户配置。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/private_models_ui.py \
  "$ASTERING_LAB_DIR/pw151-web" "$ASTERING_LAB_DIR/key-rebase151-chromium-320" chromium 320 --suite editing
```

## 联网搜索地址及诊断

gate224 和 `model-options-ui2` 的 `model-search-live5/6`，Chromium 320 中文、WebKit 390 英文，均退出 0。填写有效同源搜索地址即可预览请求目标。改为不同站点或含凭据参数的地址时，测试按钮禁用。隔离 TLS 测试真实返回了带安全来源的结果，拒绝的相同主机另一路径返回 422，测试输入保留。保存前修改模型会清除原来源并提示重测。实际保存及重载后，独立搜索设置、非流式配置和品牌可见。基线 `model-search-base1` 缺少地址预览，退出 1。两次真实 POST 只有一次抵达受控供应商。

后续 `model-search-live7/8` 使用 gate224 和 `model-drafts-ui2`，Chromium 320、WebKit 390 均退出 0。合成供应商返回文本但没有协议搜索记录时，界面显示无法验证，来源列表保持空。实际保存后进入阿罗娜欢迎页，核对已有源码链接的目标和隔离属性，切换为只读并将今日建议填入草稿。该步骤无发送操作，也未打开源码链接。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/model_search_ui.py \
  "$ASTERING_LAB_DIR/model-options-ui2-web" "$ASTERING_LAB_DIR/model-search-new" chromium 320
```

## 更换 MCP 目标

修改地址、传输方式或预设时，编辑器清除现有配置和草稿中的密钥、停用连接，并撤回免审、写入和删除权限。保存后须重新打开连接，再逐一授权。可以先保存新密钥用于后续启用。同一目标重新输入密钥时，现有授权范围保留。连接测试返回的工具可由用户勾选为免审读取。工具目录的自述权限不会自动产生授权。

gate224 的 `model-mcp-live1/2` 在 Chromium 320、WebKit 390 均退出 0。实际读合成 TLS 目录，核对地址修改后的取消、传输修改的停用保存、回读旧密钥已清除、重开后授权一项，以及更换 Wallos 预设后密钥按新值保存且连接停用。没有发送 Wallos 请求。基线 `model-mcp-base1` 缺少换目标提示，退出 1。既有的多页 TLS 目录和同连接并发冲突回归 `model-mcp-external-live1` 退出 0。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/mcp_ui.py \
  "$ASTERING_LAB_DIR/model-scope-ui1-web" "$ASTERING_LAB_DIR/model-mcp-new" chromium 320 destination
```

## 连接各自的自动压缩策略

gate224 和 `model-drafts-ui1` 的 `model-compaction-live1/2` 在 Chromium 320、WebKit 390 均退出 0。关闭其中一条连接的自动压缩时，阈值输入禁用，原值保留到重新启用。两条连接持有各自的上下文容量、输出上限和阈值。浏览器测试真实保存并重开，服务端回读确认关闭位与容量字段都在。基线 `model-compaction-base1` 关闭后仍可编辑阈值，退出 1。相同套件还保留已验证的并发编辑及密钥轮换操作。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/private_models_ui.py \
  "$ASTERING_LAB_DIR/model-drafts-ui1-web" "$ASTERING_LAB_DIR/model-compaction-new" chromium 320 --suite editing
```

## 同页暂存与独立保存

用户可以暂存一条尚未完成的连接，切换类别配置其他连接，再回到原处继续。确认界面说明暂存的有效范围。暂存在当前设置页的内存中，密钥及含凭据、查询参数或片段的地址不会进入草稿。离页、刷新或切换账号后会清除。恢复已有连接的暂存时，页面核对连接仍与编辑开始时一致。连接已被更改或删除时，保留草稿供核对并禁止覆盖。仍可继续暂存、放弃或读取最新设置。

gate224 和 `model-drafts-ui2` 的 `model-drafts-live5/6` 分别为 320 中文 Chromium、390 英文 WebKit，均退出 0。打开确认后按 Esc 继续编辑会保留本次正在输入的密钥，确认暂存再恢复时密钥为空。普通 URL 中路径的 `@` 完整保留，含用户信息的地址恢复后为空。实际保存文字和语音、选择各自默认、遇 422 后保留原编辑、删除文字连接且只清空相关默认均通过。草稿不进入成功返回的设置数据和浏览器存储。刷新、完整离页返回及同文档换到另一账户后，未发送的草稿不会恢复。没有调用任何提供商。基线 `model-drafts-base1` 缺少暂存入口，退出 1。中间的 `model-drafts-live3` 在新页尚未恢复登录时触发后退，随后出现需重新登录。最终测试先等新页面登录恢复，再验证浏览器后退。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/model_drafts_ui.py \
  "$ASTERING_LAB_DIR/model-drafts-ui2-web" "$ASTERING_LAB_DIR/model-drafts-new" chromium 320
```

## E164 试听和测试 OpenAI 识别

旧版 `tcy-ai.spec.ts:256` 在 1440 和 320 像素中文页选择 OpenAI 连接、设置默认、试听合成 WAV、查看结果、替换音频并停用连接。`arona-legacy-speech-diagnostic245a` 复验这两个尺寸，实际保存和重载读取 .81。依原用例用同源测试接口夹具，确认 16 kHz 单声道 WAV 在浏览器转换为 24 kHz 后才提交。真实候选旧构建 `pw258-web` 的 `arona-speech-diagnostic245b-base` 也重验两宽，选择同一文件没有试听控件，原采样率未经转换，Rust 返回 422，私网识别端未收到握手。

候选以浏览器本地播放器预览已选文件，替换音频或关闭面板时释放对象 URL。按下测试后，流式连接才将音频转换为服务商所需的单声道 PCM。OpenAI 实时为 24 kHz，其余受支持的流式连接为 16 kHz。使用通用文件名提交，保留实际格式后缀。结果区显示从服务端获得的测试耗时及有回报时的音频时长。换文件清除上一份的结果，转换失败可换文件重试。

`arona-speech-diagnostic245c-live` 使用 gate245 和两位隔离账户在 Chromium 1440 及 320 完成上述流程，退出 0。选定默认时接口只返回密钥已保存状态，试听由浏览器实际播放。两次通过真实诊断接口测试，各向私网 WSS 替身提交一次并收到 200 毫秒的结果。连续换文件、无效音频、真实停用后 404 及重载都通过。无效音频和停用均未产生新的私网握手。复用同一转换函数的聊天文件转写回归 `arona-speech-diagnostic245b-chat-file` 和普通站内语音控制 `arona-speech-diagnostic245d-site-control` 均退出 0。全局语音回归使用本地合成语句、真实浏览器录音链路及本地识别，覆盖连续导航、双语未发送草稿、断网和切换聊天。

语音预设匹配内置服务地址及协议时，编辑界面提供服务商的官方 HTTPS 密钥页。链接使用新标签页并禁用来源转发，任何自定义接口地址都不会成为链接。候选 `arona-speech-diagnostic245key-live` 在上述两种宽度完成相同的诊断流程，并核对 OpenAI 官方地址、标签页隔离、改填自定义接口时隐藏入口、恢复官方地址后再次显示，以及同源目录夹具中的 HTTP 链接和伪造域名均被拒绝。测试没有打开外站。网页构建、整站类型和浏览器均退出 0，见 `arona-speech-diagnostic245key-{bundle,type,live}`。

候选使用 `tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py speech-diagnostic` 复跑，需指定实验室内的 `A3_WEB`、`ARONA_EVIDENCE` 并使用 Chromium。旧版入口为 `tools/rewrite/lab run python3 -Bu tools/rewrite/arona_legacy.py arona-legacy-speech-diagnostic-recheck speech-diagnostic`。
