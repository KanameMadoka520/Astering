# 阿罗娜发送期间的新草稿与送达确认

E064、W003 对应旧版 `assistant-chat.spec.ts:218` 和 `assistant-chat.spec.ts:535`。`arona-legacy-pending1.exit=0` 在实际 `.81` 界面和 320 × 640 触摸视口中延迟真实 Go 创建请求。原输入与只读范围已经确定，用户可以继续编辑后一份草稿。浏览器只为设置列表提供一个合成模型，并在消息准入前返回 503，没有调用供应商。候选基线 `arona-pending-base1.exit=1` 在相同操作因输入框只读失败。

发送时保留确切的原始正文、模型和权限快照。新输入留在同一会话的内存草稿。连接未确认原消息且同时存在新稿时，界面提供恢复原稿和丢弃原稿本地副本两个入口。恢复会先保留新稿，用户再次明确发送时可以继续编辑新稿。相同请求正文与配置复用原请求编号，服务端确认后只处理已送达的那份文本。退出帐号会清理活跃会话的本机草稿与恢复状态。

`arona-pending-live4.exit=0` 在隔离 gate138、Chromium 320 × 640 触摸视口与私网 TLS 模型下验证两次不同位置的 503。第一次请求在代理替身处失败，Rust 未记录回合，当前界面保留两份草稿且不渲染代理 HTML。通过真实历史面板切换会话，另一会话的编辑器为空，返回后原来的两份文本仍可访问。用户用键盘恢复原稿，第二次使用完全相同的模型、权限、正文和请求编号。浏览器在 Rust 确认准入后替换 HTTP 响应为 503，客户端通过实际 SSE 和会话记录确认原消息，服务端只记录一个回合，新稿可继续编辑。另一会话再现两份未发送文本后，同一标签通过站点导航退出并登录独立帐号。新帐号无草稿、恢复入口或旧会话的读取权限。

`arona-pending-final1.exit=0` 与 `arona-pending-webkit1.exit=0` 在最终 `arona-pending-ui3` 构建的 Chromium 和 WebKit 320 × 640 触摸视口复过完整操作，保存恢复界面和最终新稿的截图。既有送达保护套件 `arona-pending-delivery1.exit=0` 也通过。该构建的 bundle、类型检查和 `arona-pending-unit1` 均退出 0，25 个测试文件中的 113 项通过。

运行入口 `tools/rewrite/arona_legacy.py <evidence> pending-draft` 与 `tools/rewrite/arona_live.py pending-draft`。两处 503 与创建延迟都由浏览器控制，其余请求经过真实服务。触摸布局使用无头 Chromium 与 WebKit，键盘操作为真实 DOM 键事件。实体输入法、操作系统键盘和公网模型未参与。
