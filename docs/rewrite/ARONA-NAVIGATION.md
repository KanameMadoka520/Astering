# 阿罗娜窄屏导航与对话框层级

.81 的 `frontend/tests/e2e/ai/arona-mobile-layout.spec.ts:124` 从手机对话的历史面板打开站点菜单，逐一检查账户设置、通知和搜索，关闭后还原对话输入及历史按钮焦点。原用例用脚本准备对话。

Gate196 的 `arona-site-menu-base1.log` 使用旧前端及真实普通服务，在 Chromium 320 像素重现差异。站点菜单可从历史打开，但没有通知入口。加入现有通知按钮后，`arona-site-menu-live2.log` 在 WebKit 390 的真实通知层通过，继续验证搜索时发现 Escape 关闭搜索后焦点没有还给搜索入口。还焦修复后，`arona-site-menu-live5.log` 在 Chromium 320 复现带内容的搜索框第一次按 Escape 只清空查询。

候选保留一层站点导航，通知、账户和搜索在对应入口上打开。通知读取与原站点共用通知查询。同一会话中关闭上层仍可继续用导航，站内链接真正换页时才把导航关闭。后台打开的听写设置随原会话留在下层，按 Escape 逐层关闭；搜索框里的 Escape 使用同一关闭入口，输入法组合期间交由输入法处理。搜索内新建任务的草稿仍需明确确认才可放弃。

- `arona-legacy-site-menu1.exit=0`。真实 .81 Chromium 390 打开账户、通知和搜索，关闭后还原历史按钮焦点及原输入节点。没有模型调用。
- `arona-site-menu-live6.exit=0` 与 `arona-site-menu-live7.exit=0`。普通 Gate196 Chromium 320、WebKit 390，浏览器模拟触摸。通知实际读取 `GET /api/v2/notifications`，一次 Escape 只关闭一层，先还焦到通知、搜索、账户的各自入口，再还给历史按钮。听写面板一直在下层，最后单独关闭，测试全程没有请求麦克风。模拟的输入法组合 Escape 不关闭搜索。拒绝放弃任务草稿时内容保留，确认后仍可使用站点导航。通过账户设置真正离开对话会关闭导航，按 Back 返回原对话恢复草稿。同一页内的草稿节点和值均保留。候选构建 `arona-site-menu-ui4-{bundle,type}.exit` 均为 0。
- 原用例对照沿用 .81 的账户菜单和通知浮层，3.0 用实际通知对话框。实体软键盘和由系统输入法发出的按键由设备验收。

复跑候选用 `tools/rewrite/arona_live.py site-menu`，真实 .81 用 `tools/rewrite/arona_legacy.py arona-legacy-site-menu-verify site-menu`，证据目录名称应保持唯一。

## 消息里的会话链接与浏览器历史

.81 的 `frontend/tests/e2e/ai/arona-mobile-layout.spec.ts:181` 使用脚本回复，从 A 的消息链接打开 B，再点 B 的回复返回 A。它检查浏览器 Back/Forward、两个草稿和共用的输入节点。隔离真实 .81 改用私网 TLS 模型生成两个链接，两个真实会话及浏览器历史仍通过。旧版在同一个输入节点恢复各自的草稿，并写入 `sessionStorage`。回到 A 时原选区从 `[181, 189]` 变成文末 `[578, 578]`，输入框滚动从 `209` 变成 `500`。见 `arona-legacy-chat-navigation1.log`，退出 0。

3.0 基线使用 Gate196、`pw208-web` 和 Chromium 390。链接返回 A 后，正确的草稿仍在，但光标移到文末，滚动回顶部。见 `arona-chat-navigation-base3.log`，退出 1。候选按当前登录会话的草稿对象保存输入框选区及滚动位置。不同对话保留各自的输入节点，返回时恢复原选区和输入框内滚动，无需重新聚焦或装载整页。新选择的“加入阿罗娜草稿”把光标放到附加文字后并显示末尾。用户之后手动换的选区仍能经 Back/Forward 恢复。

`arona-chat-navigation-live1.log` 和 `arona-chat-navigation-live2.log` 分别在模拟触屏 Chromium、WebKit 390 上退出 0，使用同一 Gate196 与 `arona-chat-navigation-ui1`。普通 Rust 服务创建会话、写入两条用户消息并提供真实 SSE，只有模型为私网 TLS 替身。语音控制扩展使用面板的键盘输入和实际追加按钮，浏览器捕获到零次麦克风请求。两次真实切换登录期间保留了同一浏览器文档，另一个帐号访问原对话被拒，原帐号再次登录只看到已经发送的消息。草稿和选区留在页面内存，测试确认草稿内容未写入 Web Storage。构建和类型检查均退出 0。

候选复跑入口为 `tools/rewrite/arona_live.py chat-navigation`，真实 .81 使用 `tools/rewrite/arona_legacy.py arona-legacy-chat-navigation-verify chat-navigation`。
