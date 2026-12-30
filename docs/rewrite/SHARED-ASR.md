# 共享语音连接在阿罗娜、笔记和语音控制之间的使用

## 账号默认与手动来源

用户在 AI 设置更改默认语音连接后，阿罗娜已有会话下一次打开听写时读取当前有权使用的默认值。听写面板中的手动来源在当前登录内独立保留。清空默认、共享到期或撤回均不会把音频自动交给其他供应商。网络拒绝旧授权后，面板要求用户重新选择来源。

笔记打开录音仪时读取默认连接。录音仪已经显示的来源在当前笔记保留，直到用户另选或旧连接失效。语音控制有独立来源设置，账号的听写默认不启用语音控制的远端收音。

听写面板已打开时，另一标签页修改默认来源会暂时停用录音和音频文件入口，面板要求先确认音频目的地。手动选过来源的用户可点「使用账号默认连接」，也可继续选任何当前有权使用的来源。跟随默认的录音会在账号默认被替换或清空时停止，保留已经写入聊天框的草稿。手动选定的远端来源继续按该选择约束，不跟随账号默认变更。

当前候选的远端语音目录提供账号专属的连接版本。阿罗娜听写、文件转写、远端语音控制以及笔记联机录音发起请求时带上该版本。服务端先按当前账户、授权和网络规则解析连接，再校对版本，并在捕获时复核。连接名称变化不影响版本，服务地址、模型、密钥或识别参数变化需要重新选择。来源失效时仍保留已有笔记和对话草稿。账号变更事件只通知相关账户刷新目录，连接详情由有权访问的账号重新读取。

当前 Android 源码将联机笔记的版本随原生录音首次连接和重连发送到原绑定站点，设备离线识别无此字段。旧 Android 和旧版请求仍可省略该字段，继续受实时授权和已有连接固定检查。未携带版本的旧客户端无法验证开始前显示的具体连接版本。

## 双版行为和复验

旧版阿罗娜直接从账号设置计算听写默认，设置刷新后会取消使用旧配置的录音。旧版笔记录音初次读取默认，此后保留录音仪已选来源。[旧版阿罗娜](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/views/TcyAssistant.vue#L977)，[旧版笔记录音](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/components/notes/LiveVoiceRecorder.vue#L51)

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

## 已打开面板与同编号换地址

- `arona-version277-open-base.log` 退出 1。原 Chromium 390 英文面板保持打开时，第二标签保存了新的默认连接，原面板仍显示之前的来源且没有要求确认。
- `arona-version277-target-base2.log` 退出 0，重现旧请求只带连接编号时的行为。临时库保留同编号和模型，保存到另一个独立的私网 TLS 地址，第二个端点实际收到 WebSocket 录音和文件转写样本。
- `arona-version281-target.log` 退出 0。使用旧版本发起阿罗娜麦克风和文件转写、笔记录音、语音控制流式和短音频请求，替换端点均无握手。重新确认新版本后，实际语音、文件、控制和笔记获得识别结果，同一笔记拿到分句回执。其他用户拿到相同版本也不能请求该私有连接。描述改名保持原版本有效。清空默认会中断已启动的跟随默认录音，且拒绝后续请求。主动选定该连接仍可录音。省略字段的旧协议走同一已授权私网端点。
- `arona-version281-expiry.log` 退出 0。真实授权先出现在接收者目录中，在临时数据库设置的时间自然到期后消失。接收者使用已取得的旧版本请求录音，私网识别端点没有收到握手。
- `arona-version281-active-chromium.log`（390 英文）和 `arona-version281-active-320zh.log`（320 中文）均退出 0。第二标签页改默认时，原面板无录音入口，点击确认后才开启麦克风。录音中再次改默认会停止并丢弃未确认语句，未发草稿保留且没有自动开启另一条流。确认后实际发送的源、界面选择及私网端点一致。手选后可返回账号默认，撤权或重新授权后仍须选择，语音控制保持独立。两轮均为 Chromium 移动视口。

换地址用例使用两个相互独立的隔离 TLS 识别器，各阶段只配置对应目标的合成证书和服务地址。浏览器用例用同一隔离识别器的两个不同协议路径辨认实际来源。两组都通过真实 Rust 服务和临时数据库读取目录、保存设置、打开 WebSocket 并计数实际音频。浏览器音源由程序合成，日志只记录是否携带连接版本、帧数等脱敏统计。

```bash
export ASTERING_TEST_PROFILE=gate281
web_root="$ASTERING_LAB_DIR/arona-version281-web"
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/arona_version_flow.py
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/shared_asr_flow.py "$web_root" chromium 390 --verify-open --verify-active
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/shared_asr_flow.py "$web_root" chromium 320 --zh --verify-open --verify-active
```

## Android 联机录音和重新接回

- `arona-android282-jvm.log` 退出 0。离线构建了独立 Debug APK 并通过 13 套 82 项单元测试。JVM 验收通过本机 Intent 容器替身调用 APK 对应的录音目标类，使用实际应用首帧编码，经真实 OkHttp、隔离 TLS 和 gate282 验证带版本和旧式省略版本的两种请求均进入连接授权。另一账号收到笔记访问拒绝。单元测试还验证录音续接复用原版本、错误格式拒绝以及本地模式无法生成联网录音首帧。未配置的合成连接使这一组在服务商调用前结束。
- `arona-android282-browser-f.log` 退出 0。Chromium 通过真实 HTTPS 应用和 Android WebMessage 门面接回正在运行的录音。两个连接使用相同模型名和不同服务地址，录音弹窗显示旧连接的实际地址。结束后选择器显示新默认，新的联机开始请求携带真实目录的连接版本，离线开始请求省略该字段。退出后切换到另一个真实合成账户，在新账户的当前笔记上送入同源但属于先前会话的迟到回执，页面仍停在新笔记，未显示旧录音来源和待同步文字。

保留了较早的 `arona-android282-browser-a.log` 至 `arona-android282-browser-e.log`，均退出 1。对应的验收断言先后按实际 HTTPS/WSS 地址、待授权时的取消按钮、已保存分段与本次回执计数、授权失效文案和同页通知面板作了校准。

Android 安装、系统权限弹窗、实体麦克风和设备后台收音仍列为真机待验。JVM 和 Chromium 用例使用合成账户与回执，测试过程未调用上游模型。

```bash
export ASTERING_TEST_PROFILE=gate282
export A3_WEB="$ASTERING_LAB_DIR/arona-version281-final-web"
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/android_acceptance.py --evidence-name android-speech-rerun
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/native/device.py --browser
```

## 保留旧客户端的目录结构

`witness282` 的 `notes_contract` 在 `SDK-133` 返回成功后失败。旧版要求私人实时连接行精确为七个字段，候选在所有响应中新增了 `connection_version`。保留原始失败和旧合同比对，改为以下显式协商。

- 默认读取 `/notes/live-connections` 和 `/ai/navigation/options` 保持旧版字段。使用目标版本的客户端在请求上发送 `X-Astering-Speech-Binding: 1`。仅接受唯一且值严格为 1 的声明。响应加入相应的 `Vary` 字段。两个端点仍只返回当前用户有权选择的连接，授权和录音开始时的复核不依赖此请求头。
- 新版笔记、语音设置、听写和语音控制目录统一请求版本信息。只验证文字意图模板的调用仍沿用旧格式。跨域预检在已有允许来源内接受该字段，也补齐项目目录及日历分页使用的两个请求头。没有拓宽允许来源。
- `gate286` 主应用 SHA-256 为 `8aa44f4ba022db16122dfde92a83fd4611c7410b9750338985ea626cd3cc00fa`。`notes-strict286a` 未改动原比对脚本，全套退出 0。`speech-bind286a` 针对两个隔离识别对端，检查不同请求头、两套目录其余字段一致、同编号换地址、共享过期、已绑定首帧及旧版省略版本，退出 0。`speech-bind286b-zh`、`speech-bind286c-en` 使用 `pw286a` 在 320 中文、390 英文 Chromium 验证已打开面板、使用中录音、撤销与重新授权，均退出 0。Worker、Svelte 和生产前端构建成功。
