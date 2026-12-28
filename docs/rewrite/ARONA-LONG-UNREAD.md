# 长会话里的旧轮阅读和新答未读

补充 W003、E015 与 E064 的候选实际流程。旧 `assistant-chat.spec.ts:325` 用脚本流模拟在途内容、离页和重新打开。3.0 已有真实后台工具回执、五类遮挡和迟到的旧读回执证据。本次在有 12 个已完成回合的同一真实会话，检查阅读历史中段时收到新的长答，以及明确跳到末尾后才确认已读。

- 12 个历史回合均经真实会话 API 提交，模型实际完成，服务端保存。通过键盘输入轮次跳到第 3 轮，焦点落回对话记录。同一对话的末尾未留在 DOM，旧轮可继续阅读。草稿和输入节点留在原标签。
- 另一标签发出新请求并看到流式开头。关闭第二标签后，原标签照常收到服务端事件。隔离 TLS 模型输出逾万字符的长答，完成后仍保持第 3 轮锚点和原未发稿。真实服务端仍标未读，历史目录也显示未读，浏览器未发新回执。
- 点击「最新一轮」跳到长答末尾后，浏览器才一次提交准确的新回复编号。旧的 12 个回合编号和顺序保持，当前草稿仍为未发，320 像素页面无横向溢出。

`$L/arona-long-unread-live1.{log,exit}` 为 Chromium 390，`$L/arona-long-unread-live2.{log,exit}` 为 WebKit 320。两端均用模拟触屏、`pw213` 前端和 gate196，退出码 0。截图显示新的长答完成后仍停在旧轮，以及点按钮跳转到新答末尾。标签可见性状态由脚本在实际切换窗口前后控制，浏览器真实交叉观察和服务端读写均保留。音频、真实外部模型和实体设备不属于该复验。

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate196
source "$ASTERING_LAB_DIR/pw-env"
export A3_WEB="$ASTERING_LAB_DIR/pw213-web"
export ARONA_EVIDENCE="$ASTERING_LAB_DIR/arona-long-unread-recheck" ENGINE=chromium
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py long-unread
```
