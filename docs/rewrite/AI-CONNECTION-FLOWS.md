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
| E166 运行中撤销信任 | 合成模型经真实工具目录读取且仍在流式响应时，同一账号在第二标签页取消对工具 `first` 的免审信任。流继续提交该工具后，Rust 结束回合并记录 `MCP_CONNECTION_CHANGED`，没有执行记录。切换模板后旧修订继续被拒绝，稿件保留。显式勾选更新后的连接允许发送下一轮，但服务拒绝旧工具，即使工具目录仍自称只读。两轮合计没有任何 `tools/call` 到达 MCP 服务。证据为 `mcp-revoke-ui3`（Chromium 390，gate138）。 |

## 两个标签页保存同一份设置

原构建的 `model-edit-reproduce3` 与 `mcp-ui-external-base1` 在真实接口收到 409。打开的编辑框仍有输入，无法读取最新设置继续保存。现在可以在编辑框中刷新并继续使用原草稿。刷新期间暂停提交。保存时仍使用服务端版本条件。若另一页改的是当前连接，界面保留草稿并禁用覆盖，可退出核对新设置。模型配置的比较使用服务端公开的连接选项，原地址上留空的密钥由服务端保管。MCP 使用服务端签发的单连接修订。新接口权限和目标绑定维持原约束，详见[模型与 MCP 出站](EGRESS.md)。

## 复验入口

`tools/rewrite/lab run python3 -Bu tools/rewrite/private_models_ui.py <实验室构建目录> <证据目录> chromium 320 --suite editing` 复验模型设置。`--suite reproduce` 用于带有旧编辑器的构建，检查同一失败。`--suite grants` 复验服务重启及关闭共享策略，`--suite live-grant` 复验同一服务内的实时撤销及语音诊断。

`tools/rewrite/lab run python3 -Bu tools/rewrite/private_models_mobile.py <实验室构建目录> <证据目录> chromium 320` 复验移动端目录和连接切换。也可使用 `webkit 390`。构建 `model-mobile-ui2` 的网页和类型检查均为 0。基线 `model-mobile-base4` 在实际凭据拒绝后丢失重试按钮的焦点，`model-mobile-clean-base1` 在重新打开已保存的语音配置且没有修改时误弹放弃确认。修复后，复选框保持服务端给出的值直到用户修改，干净的配置可直接关闭。清空已有语言提示或重新输入密钥时，实际浏览器仍会要求确认。保留服务器存储的密钥不需要把值读到浏览器。

`tools/rewrite/lab run python3 -Bu tools/rewrite/mcp_ui.py <实验室构建目录> <证据目录> chromium 320 inbound` 复验入站 MCP。`external` 使用内部 HTTPS 绑定，`external-reproduce` 用于旧构建复现，`conversation` 运行模型与 MCP 的实际对话，`revocation` 在流式对话中撤销真实 MCP 信任。每个证据目录由脚本创建，退出码与日志另行保留。

## 现有交互边界

场景模板跨页面和设备读取，远程工具授权范围由当次对话明确选择。硬刷新会保留已保存的场景，需重新勾选外接工具。客户端连接说明只在 Astering 页面核对，测试中的真实 MCP 请求由同站 HTTP 客户端发出。连续听写的实时供应商传输与阿里云专属工作空间不在本轮合成 WAV 文件复验范围内。

## 手机编辑模型时查看目标地址

`model-preview-base1` 在 Chromium 360 使用正式设置接口打开连接，切换到第一种协议时找不到目标预览。gate220 和 `model-preview-ui2` 的 `model-preview-live1/2` 分别以 Chromium 360、WebKit 390 退出 0。两轮验证四种协议切换时立即显示目标地址、保留长路径前缀、区分两种 Gemini 模式。带账户信息、查询或无效 Gemini ID 的输入不会显示为预览。预览本身没有网络请求；随后真实目录请求仍走隔离 TLS，手填文字与语音模型均保存重开。专属工作空间见[地区与密钥专项](SPEECH-PROVIDER-FLOWS.md)，其他旧版分项见[旧版操作对照](AI-CONNECTION-CASES.md)。

## 当两台设备都在换密钥

原构建 pw150 的 `key-rebase150-chromium-320` 在只轮换密钥的分支收到真实 409。刷新后公开字段与原先相同，旧页面却重新启用了保存按钮。密钥只存在服务端，客户端对比公开字段无法判断它是否已改变。

pw151 在有冲突的连接里保留未保存的输入。正在编辑已有密钥的连接且填写了新密钥时，刷新后须明确同意替换。改动密钥栏或出现下一次版本冲突后，之前的同意失效。留空时可继续沿用同一端点的最新密钥，地址变化仍受独立的服务端约束。刷新还会重新读取共享人数、重置共享影响提示。复制连接会核对目标标识是否已经存在。

gate138 的 `key-rebase151-chromium-320`、`key-rebase151-chromium-1366`、`key-rebase151-webkit-390`、`key-rebase151-firefox-320` 均退出 0。加载模型列表时，隔离 TLS 服务仅记录是否收到了由另一标签页刚刚保存的新值。清空当前输入并保存后，模型列表请求确实用了新值。连接读取没有返回旧密钥或新密钥。还复核了同时修改同一名称、修改其他连接、副本和能力参数、不同地址复用密钥被拒绝。服务和凭据均为合成，未接触站点用户配置。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/private_models_ui.py \
  "$ASTERING_LAB_DIR/pw151-web" "$ASTERING_LAB_DIR/key-rebase151-chromium-320" chromium 320 --suite editing
```
