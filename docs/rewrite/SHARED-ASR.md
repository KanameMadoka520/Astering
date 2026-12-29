# 共享语音连接在阿罗娜、笔记和语音控制之间的使用

## 账号默认与手动来源

用户在 AI 设置更改默认语音连接后，阿罗娜已有会话下一次打开听写时读取当前有权使用的默认值。听写面板中的手动来源在当前登录内独立保留。清空默认、共享到期或撤回均不会把音频自动交给其他供应商。网络拒绝旧授权后，面板要求用户重新选择来源。

笔记打开录音仪时读取默认连接。录音仪已经显示的来源在当前笔记保留，直到用户另选或旧连接失效。语音控制有独立来源设置，账号的听写默认不启用语音控制的远端收音。

## 双版行为和复验

旧版阿罗娜直接从账号设置计算听写默认，设置刷新后会取消使用旧配置的录音。旧版笔记录音初次读取默认，此后保留录音仪已选来源。[旧版阿罗娜](../../frontend/src/views/TcyAssistant.vue#L977)，[旧版笔记录音](../../frontend/src/components/notes/LiveVoiceRecorder.vue#L51)

候选旧构建 gate277/pw275r 的 Chromium 390 英文日志 `arona-shared-asr277-base2.log` 退出 1。两个用户使用真实授予接口，同一个接收者在第二标签更改默认 ASR，返回已有阿罗娜会话，听写面板仍显示旧供应商。检查时尚未开启麦克风。

旧版 Chromium 的页签对照 `arona-shared-asr81-4.log` 记录了默认设置保存成功后，切回原聊天标签时 30 秒内没有读到新默认。旧版 Chromium 390 英文的实录对照 `arona-shared-asr81-5.log` 退出 0。重新载入同一个已保存会话后，只有新授权收到音频，识别文字追加到该页面的草稿。候选在原页面重开听写面板即可采用新的账号默认，未发草稿仍在。

修复后的 Chromium 390 英文 `arona-shared-asr277-chromium3.log` 和 320 中文 `arona-shared-asr277-chromium320zh.log` 都退出 0。原有聊天草稿保留并接上确认后的文字，私网 TLS 识别器每轮只接受一次 DashScope 握手且实际收到超过 15.5 KB 合成 PCM，原 OpenAI 连接无握手。清空默认使听写不可启动，手动改选后仍能保留该选择。偏好单测 51 项通过，Svelte 类型检查 0 错误 0 警告。

撤回与重新授权各通过现有数据库触发器向接收者浏览器发出一次只包含用户编号的目录变更事件。授权撤回后，原面板移除旧选项且没有开启新的录音。对同一授权再次撤回返回 404。重新授权生成新编号，原面板显示新选项但仍需手选。打开已有笔记时录音仪显示新的账号默认，且语音控制保持未启用。笔记原文无修改。

已有独立验收覆盖共享文字模型运行中撤权并在原会话重绑、笔记和阿罗娜的录音途中撤权、语音控制的远端来源固定与重开。跨进程事件测试让同一接收者的两条 WebSocket 连接不同进程，同时确认无关用户得不到共享变更事件。[共享文字模型](AI-CONNECTION-FLOWS.md)，[真实语音链路](VOICE.md)，[跨进程事件](../../server/crates/app/src/realtime/interop.py#L155)

`arona-shared-asr277-chromium2.log` 运行的是未迁移的合成库，实时入口没有启用。最终脚本在临时候选库先执行 gate277 的数据库迁移，并验证接收者浏览器已订阅事件后才撤回授权。

候选 WebKit 320 中文 `arona-shared-asr277-webkit2.log` 和 Firefox 1366 中文 `arona-shared-asr277-firefox3.log` 都验到同一聊天重开听写选择了新的账号默认。双标签测试中合成音源未向应用语音 WebSocket 产生可用样本。Firefox 诊断记录了辅助音频图仍挂起。两次退出 1，音频及其后续步骤未取得这两种浏览器的证据。

该脚本通过真实应用完成登录、共享及设置写入，实际浏览器媒体图会把合成音频通过应用 WebSocket 送到临时数据库允许的私有 TLS 服务。已有聊天和笔记通过真实接口预先创建。浏览器限制为同源，有状态的云端识别由合成服务完成。

在准备好的隔离环境中，用指定的候选构建或使用 `--legacy` 运行 .81。旧版模式使用隔离镜像自己的前端。

```bash
export ASTERING_TEST_PROFILE=gate277
web_root="$ASTERING_LAB_DIR/arona-shared-asr277-web"
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/shared_asr_flow.py "$web_root" chromium 390
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/shared_asr_flow.py "$web_root" chromium 390 --legacy
```
