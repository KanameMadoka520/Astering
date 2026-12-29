# 阿罗娜真实搜索参考资料复验

`arona-sources-pre-fix.log` 在 gate138 / `pw150-web` 的 Chromium 390 像素视口复现参考列表重复。在同一回合，两次真实 `web_search` 调用分别有一条和两条已验证链接，其中一个 URL 重复。原先每条执行证据都直接进入合并列表，折叠标题显示三项。当前按规范化后的 URL 只展示各链接一次，每次搜索自身的回执与用量仍保存在对应运行步骤。

`arona-sources-ui1.log` 在 gate138 / `arona138c-web` 通过。搜索与对话均由真实 Rust 连接唯一私网 TLS 模型，浏览器及 Rust 未请求公网。合成模型通过 OpenAI Chat 兼容的 `url_citation` 字段返回证据，并核对模型问答看到了两次实际搜索工具回执。搜索请求只携带短小的合成公开查询。服务端记录保留两次已验证搜索，排除 `javascript:` 签注；提供方私有卡片字段未暴露。

对应 W003、E013，并补 E064 的折叠参考资料。默认折叠且链接不能聚焦；Enter 打开后，两条唯一资料链接和回答中的外链各开独立窗口，原窗口与未发送草稿保留且子页没有 `window.opener`。Space 再次折叠。浏览器测试在网络层把精确的三个 `.invalid` 地址响应为合成文档，避免实际外部请求。旧版的 `arona-timeline.spec.ts` 允许展示提供者 HTML/SVG 资料卡，3.0 仅呈现安全链接和文字。此轮覆盖真实全页搜索及三个外链；浮窗的 SPA 跳转和运行中外链另有 [既有浏览器验收](ARONA-FLOWS.md)。

## 在途请求、上下文与回合用量

旧版 `arona-timeline.spec.ts:581` 断言请求、上下文、回合累计及在途信息各有范围。当前 Rust 只在模型请求完成后公开该请求的用量，在途模型仍经 SSE 提供公开回复。`arona-usage-base1.exit=1` 在 320 像素触摸视口复现最近请求和在途状态缺少独立展示。

`arona-usage-final1.exit=0` 使用 Chromium、gate138 Rust、隔离 PostgreSQL 和私网 TLS 模型替身。第三次主模型请求暂停在发送第一段正文后。执行记录显示上一次已完成请求 `240 / 22`，第 3 次请求等待服务商报告用量，回合累计只使用服务器已确认的数值。继续流式回合后，第 3 次请求显示 `3,200 / 56`，回合累计增加本次已确认用量，在途状态消失。上下文数值与服务器报告一致，未知窗口不显示占比。只有第三次主模型请求报告缓存读取，所以汇总显示 `2,100 / 3,200 · 65.6%` 和 `1/3` 的报告覆盖，避免把未报告视为零。两次真实搜索回执、来源去重、键盘折叠和独立外链也在同一会话通过。构建 `arona-usage-ui3` 的 bundle 与类型退出码均为 0。日志和截图位于该实验工作目录。本项未验证上游在请求未结束前报告用量的协议行为。

## 四轮公开时间线与重复工具回执

同一私网 TLS 模型脚本在 .81 与候选生成四轮。第一轮列出实际项目，第二轮同一批两次读取 `get_task`，第三轮真实拒绝读取另一独立账号的私有任务，第四轮先流式输出一句，再结束。浏览器打开第二轮的两份回执，分别核对实际任务标题。在第四轮仍运行时检查服务端 `running` 和逐轮回执，然后完成、重载、收窄至 320 像素检查横向边界，并从任意页面的浮窗历史重开同一回合。服务端记录恰有一个实际消息请求。候选的接口与页面均未出现模型替身注入的合成私有字段，工具拒绝也未返回异账号标题。

旧版 Chromium 1440 证据 `arona-legacy-visible-timeline2` 退出 0。gate224 与 `arona-timeline241` 的候选为 `arona-visible-timeline-live7`（Chromium 1440）和 `arona-visible-timeline-live8`（触屏 WebKit 390），退出码均为 0。构建和类型检查亦为 0。原候选 `arona-visible-timeline-live3/4` 各退出 1。两条真实工具数据均已到达，展开后前端仍硬截在 512 字符，标题未显示。修复后只在展开时挂载服务端返回的回执正文，滚动区保留原尺寸上限。

`tools/rewrite/lab run python3 -Bu tools/rewrite/arona_legacy.py arona-legacy-visible-timeline-复验名 visible-timeline` 复验旧版。候选令 `A3_WEB`、`ARONA_EVIDENCE` 指向实验室构建及全新证据目录后，运行 `tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py visible-timeline`，用 `ENGINE=webkit` 选触屏 WebKit。旧、候选均使用合成任务和临时数据库，浏览器及模型只连私网。
