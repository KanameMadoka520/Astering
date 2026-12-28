# 阿罗娜的模型和权限配置

对照 `.81` 的 `frontend/tests/e2e/ai/arona-mobile-layout.spec.ts:443`。旧用例用脚本回执检查更换模型、工具模块、MCP 和工作模式，当场景应用后回到上层配置，发送期间不允许改动本轮配置。3.0 将内置模块和权限放在场景编辑器，运行期间只保留补充指令和停止操作。

`arona-configuration-base2.log` 在 gate138 与 `arona-runtime-timeline-ui1`、触屏 WebKit 390 上退出 1。选中真实保存的合成 MCP 后，从复选框按 Escape 会直接关闭整个配置。`arona-configuration-live1.log` 进一步确认，首轮更改只解决 MCP 折叠和场景应用后返回，关闭配置时焦点仍未返回原入口。

`arona-configuration-live2.log`（触屏 WebKit 390）和 `arona-configuration-live3.log`（Chromium 1440）在 gate138、`arona-configuration-ui2` 上均退出 0。第一次 Escape 收起已展开的 MCP 并将焦点还给外接工具按钮。应用场景后返回原配置和场景按钮。关闭配置或按第二次 Escape 后回到打开配置的按钮。编辑过程中仍是原输入节点，未发送文字保持原样。

选择另一个模型、只读项目和星图模块及一项外接工具后，通过历史切到独立会话。第二段会话仍使用默认模型、没有选中外接工具，可以写自己的草稿。返回原会话，临时模型、授权选项和原草稿仍在。一次发送后，真实 Rust 请求和已保存回合都记录了相同的模型、工作方式和工具范围。只读 MCP 在隔离 TLS 服务上实际执行一次初始化与分两页的目录读取，无工具执行。流式回复暂停在目录抵达后，此时本轮权限入口不可更改，页面仍有停止操作。模型完成后权限入口恢复，第二段会话的未发稿仍在。

模型和 MCP 分别绑定到隔离服务，浏览器只访问本地站点。前端构建与类型检查退出 0。退出码和截图与日志同名，位于 `${ASTERING_LAB_DIR}`。复跑时将 `tools/rewrite/arona_live.py` 的参数设为 `configuration`。`ENGINE=webkit` 走 390 触屏模拟，`ENGINE=chromium` 走 1440 桌面。
