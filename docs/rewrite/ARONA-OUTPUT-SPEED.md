# 阿罗娜回复速率

.81 的 `frontend/tests/e2e/onboarding/assistant-chat.spec.ts:547` 在 1440、390 和 320 像素检查发送、停止和会话菜单图标居中，并在模拟会话记录中切换末次请求的计数、流式模式和缺报状态。使用 Gate196、`arona-chat-navigation-ui1` 的 `arona-output-speed-base1.exit=1` 通过图标和真实运行阶段检查后，在已完成的回合停住。用户可以看到实时保存的速率数字，但无法展开核对口径。

候选在已完成的回复内提供可展开的速率。流式回复用首段之后的实际耗时，只在供应商提供完整的输出计数时显示数字。单独报告了隐藏推理 Token 时，减去它们再按首段可见文字计时。非流式连接使用末次模型请求的总耗时。说明列出模型、参与计算的 Token 数和时间，前面的工具轮用量不参与计算。供应商缺报输出时显示不可用，展开可查看原因。运行中只显示实际阶段并保留停止、插话和审核。

在普通 Gate196 使用隔离 HTTPS 模型，首轮实际调用工具目录并单独报告 999 输出 Token。第二次请求分段传输，实际报告 101 个输出 Token，其中 25 个是隐藏推理。用户见到的口径是后续 75 个可见 Token 除以实际间隔。浏览器按真实保存的时间计算预期，不使用固定速度。随后在界面选用真实配置的非流式连接，读取独立请求的 101 个输出 Token 与实际耗时。第三轮只收到输入计数，页面显示“不可用”并解释。全部请求与重载的会话保存由普通 Rust 服务执行，SSE 未替换。测试不提交外部请求。

- `arona-output-speed-live1.log` 对应 Chromium 1440，`arona-output-speed-mobile390.log` 对应模拟触屏 Chromium 390，`arona-output-speed-live3.log` 对应模拟触屏 WebKit 320。检查 0.75 像素以内的发送、停止、插话及菜单图标居中，真实运行中隐藏速率，完成后键盘展开口径，硬重载保留实际数字，在最窄布局也可读完说明。退出均为 0。
- `arona-output-speed-ui1-{bundle,type}.exit` 均为 0，Svelte 类型检查无错误及警告。格式计算单测见 `arona-output-speed-unit1.log`。

复跑入口为 `tools/rewrite/arona_live.py output-speed`。`ARONA_SPEED_WIDTH` 可设为 320、390 或 1440。默认 Chromium 为 1440，WebKit 为 320。此套件验证可控真实传输时间和用量的显示，测得数字仅用于数据端到端核对。
