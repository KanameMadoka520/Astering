# 阿罗娜 320 像素浮窗与软键盘区域

旧版 `arona-mobile-layout.spec.ts` 验证软键盘区域缩小后，浮窗可继续输入和缩起，恢复后保留原输入节点。隔离 `.81` 的 `arona-legacy-dock1.exit=0` 在 320 × 640 复现相同操作，保留了草稿与选区。候选基线 `arona-dock-base2.exit=1` 在相同尺寸接收真实长回答，缩小区域后仍能发送插话，但缩起再打开会重建输入节点。

候选 `arona-dock-live1.exit=0` 使用 Chromium 触摸视口、gate138 Rust、隔离 PostgreSQL 和私网 TLS 模型替身。真实 SSE 送达 12 段公开正文，答复保持运行。模拟软键盘将有效视口降到 360 像素并向下偏移 24 像素，输入、插话、停止均可操作且位于有效视口内，阅读区至少保留 130 像素。服务端记录了插话。浮窗缩起时焦点回到启动按钮，恢复后保留原输入节点、草稿和 `[3, 10]` 选区。停止真实回合后，未发送文字仍可继续编辑。运行截图位于 `arona-dock-live1-evidence`。

缩起浮窗时保留同一个对话实例。隐藏区域不可交互，暂停已读回执与朗读并卸载语音录入。320 像素复验通过浏览器的 `visualViewport` 接口模拟软键盘，设备物理键盘、输入法与系统语音未参与。横屏及五类弹窗的单独回执覆盖见 [阿罗娜横屏、未读与遮挡复验](ARONA-LANDSCAPE.md)。

脚本入口 `tools/rewrite/arona_live.py dock`、`tools/rewrite/arona_legacy.py dock`。候选 `arona-dock-ui1-bundle.exit` 与 `arona-dock-ui1-type.exit` 均为 0。本项覆盖 E009、W003 的浮窗输入布局与正在执行时的缩起、恢复及停止。
