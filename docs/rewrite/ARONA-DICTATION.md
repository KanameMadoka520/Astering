# 阿罗娜录音回退与迟到回执

## 麦克风错误、整理和发送

对应 `.81` 的 `arona-voice-input.spec.ts:532`、`:620` 和 `:646`。设备异常由浏览器合成，输入信号经过实际 AudioWorklet。在真实 Rust 服务上选择普通非流式语音连接，由隔离 TLS 模型确认收到 16 kHz PCM 录音。测试没有使用实际麦克风和外部供应商。实验室 WebKit 的虚拟媒体流在音频图入口注入同样的合成信号。

- 缺麦克风、设备无法启动、权限拒绝和采集途中断开均保留原编辑器。连接设备、检查系统输入或结束其他应用的录音后，可在原面板中重试。没有把设备名称写入提示。没有出站语音请求，直到重试后用户主动停止录音。
- 用户手动整理整份草稿，在真实模型应答前关闭面板并写下新稿。结果另外进入建议，手写内容保留。
- 明确打开自动整理后，停止录音立即看到原始文字。改字后可在整理尚未返回时显式发送。真实服务只保存一个回合，正文使用用户确认的文字。之后放行整理，原编辑器仍为空，无建议或额外消息。通过有限浏览器代理转发真实请求，以便在应用已取消旧请求后也能验证服务端返回。

`arona-recorded-dictation-base2` 在 `pw215` 和 gate196 上退出 1。音轨恢复、录音自动整理迟到及显式发送均可用，`NotFoundError` 与 `NotReadableError` 均显示同一个通用提示。修订把浏览器设备状态映射到两条分别可操作的中英文提示。站点识别服务繁忙和浏览器权限拒绝仍使用既有类别。

`${ASTERING_LAB_DIR}/arona-recorded-dictation-live4.{log,exit}`（Chromium 1440）和 `live5`（WebKit 320）在 `arona-recording-ui1`、gate196 上均退出 0。该网页构建和 Svelte 类型检查通过，0 错误、0 警告。 共用识别替身的原 WAV 上传、整理及切换会话套件在 Chromium 1440 复跑，`arona-recorded-file-regression1` 退出 0。

## 浮窗、历史和账户切换

对应旧版 `:982` 与 `:1012`。浏览器上的实际采集和 Rust WS 与长模型回复的真实 SSE 同时进行。先建立受控 Qwen 协议的私网 TLS 识别，在持续采集五秒且看到临时字幕后最小化浮窗。设备和 WS 释放，已有模型回合仍在运行。模型回合在浮窗关闭时已完成，重新展开仍使用同一个草稿编辑器。

在两个真实历史会话之间使用浏览器后退与前进。先停止录音，制造等待最后一个语音回执的状态，再切换会话。切换关闭旧连接，两段未发稿各自保留。随后在持续录音中同文档退出再登录另一真实合成账户。释放旧连接后，新账户打开自己已保存的聊天，使用自己配置的语音来源。没有旧字幕、旧草稿或自动启动的新连接。

独立 TLS 识别在每次界面切换后才放行旧结果，并报告连接已关闭。页面记录的三条连接均收到临时字幕，均没有消费最终字幕。整个流程只有用于后台回复的一次显式消息，没有整段转写回退或整理请求。实际云厂商识别质量和硬件中断仍需在设备独立验证。

`${ASTERING_LAB_DIR}/arona-dictation-boundary-live3.{log,exit}`（Chromium 1440）和 `live4`（WebKit 320）均退出 0。两次的识别替身各在释放后产生一次迟到的最终字幕，浏览器记录均为零。截图收在与日志同名的目录。

## 复跑

`tools/rewrite/arona_live.py recorded-dictation` 与 `dictation-boundaries` 共用普通 gate196 和候选前端。按工作区约定使用隔离数据库、浏览器构建和重负载锁。WebKit 使用实验室的私有音频会话。测试在执行后释放音轨、浏览器、模型容器及临时数据库。

## OpenAI 持续听写的定稿、空闲释放和自动续听

从现有对话用 Space 打开语音面板，确认隔离识别连接，用 Enter 启动持续听写。私网 OpenAI 协议替身在第一句只发送临时字幕并等待。触屏页面收起面板后，继续用键盘编辑原稿。放行最终字幕后，临时词被更正，内容只追加到当前未发稿。首句之后仍有可观察的静默 PCM，紧接下一句在第一条 WSS 上独立定稿，两个字幕编号不同。Chrome 测试还施加 150 毫秒延迟和限速，WebKit 由同一上游脚本控制定稿延迟。

放任第二句之后的较长静默会释放该条 WSS，语音面板仍显示等待说话，原音轨保持。第三句无需再次启动即可自动连上。隔离 TLS 识别端在收到的 PCM 中检查合成短句低频开头和高频后半段，证明网络重接时保留开头特征。停止录音后唯一音轨及两条网络连接均关闭。真实对话服务没有新消息、整理或文件转写，已确认字句未写入浏览器存储。

`arona-dictation-timeline-live5`（Chromium 320）和 `arona-dictation-timeline-live6`（触屏 WebKit 390）均使用 gate224 与 `arona-timeline241`，退出 0。较早 `arona-dictation-timeline-live2` 在定稿后再等 3.3 秒时已释放 WSS，退出 1。该差别源于相对最后一帧有声的 3.5 秒空闲释放，未延长连接保活。每次测试只传合成波形，不使用付费连接或实际麦克风。DashScope 的端到端复验见下节。

在现有隔离实验配置下，设置 `A3_WEB`、新 `ARONA_EVIDENCE` 和 `ENGINE` 后运行 `tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py dictation-timeline`。WebKit 的无实体音频设备实验使用专用 PulseAudio 套接字，复用 `dictation-boundaries` 所需同一环境。测试模型替身只输出协议、阶段和计数，音频不记录在日志中。


## DashScope 逐句识别与阿罗娜听写的意图隔离

对照旧版 `:1120` 的前端协议夹具，候选浏览器采集受控 PCM，向真实 Rust 语音端点建立 WSS，再经固定证书的隔离 TLS 连接使用 DashScope 协议。识别端核对 `run-task` 的语音模式及 16 kHz 有符号 PCM。第一条连接完成两句，之后空闲释放。第二条连接自动接续并核实第三句音频开头。替身为每个句号额外发送一个重复定稿和一条迟到字幕，实际浏览器对每句只确认一次，迟到字幕未传给编辑器。

额外组合在网盘上实际选择本次登录的导航理解模板并开启提前理解。用站内导航打开已有会话，检查仍是同一文档。隔离上游把能触发复杂语音预判的问句作为最后一句的临时字幕和定稿。临时字幕稳定停留，输入内容与站内路径保持。最终识别只追加到草稿，浏览器及隔离上游均无意图模型请求，实际服务端消息数为零。停止时释放音轨与两条 WSS。该组合覆盖会话听写与全局语音控制设置同开。

`arona-dictation-dash-live{1,2}` 和 `arona-dictation-timeline-live{8,9}` 分别在触屏 Chromium 320、WebKit 390 上退出 0。开启预判的两次组合用 `arona-dictation-preview-dash2`（Chromium 320）与 `arona-dictation-preview-openai2`（WebKit 390），均退出 0。构建为 `arona-scopes243`，服务端为 gate224。使用上述隔离运行方法，子命令改为 `dictation-timeline-dash` 可复跑 DashScope，附加 `ARONA_VOICE_PREVIEW=1` 可组合提前理解。只核验实际浏览器、Rust 和供应商协议边界。识别文本与音频来自私网替身，识别质量和实体设备状态仍需验收。

## 本站听写逐句提交与浮窗键盘操作

在无个人默认语音连接的真实浏览器账号上，浮窗显示本站均衡。Space 打开听写面板，Enter 开始采集。首句在工作器的正式识别路径确认后保留完整草稿。同一 WSS 得到下一句的临时字幕时最小化，语音面板、当前音轨和套接字都关闭。浮窗再次打开时草稿和输入节点仍在。再开始实际录音并按 Escape，关闭语音面板且取消尚未确认的一句。第三次录入时用 Enter 停止并提交音频，原已确认文字和新定稿均可读。该阶段既未发消息，也未改用上传转写或导航意图接口。

全页中文 390 在同一站内 WSS 以 `control` 和三次 `commit` 接收三句中英文定稿。下一句已有临时字幕时断网，原已确认内容保留。恢复后可重新启动听写，跨对话时停止当前录音，避免未确认字句写到另一段对话。识别接入工作器容器使用 `--network none`，经私有 Unix 套接字连接真实 Rust 进程。音源取自通过固定校验的合成语音和本地 TTS，未开实际麦克风。

`arona-site-dictation-before2` 退出 1。旧候选仅用单次协议，首句 `final` 使用 `command` 占位标识，浏览器发 `stop` 后关闭 WSS。`arona-site-dictation-live2` 使用 gate224 和 `arona-site242`，`dock`（英文触屏 Chromium 320）及 `sentences`（中文触屏 Chromium 390）均退出 0。构建和类型检查亦为 0。用隔离实验配置执行 `tools/rewrite/lab run python3 -Bu tools/rewrite/voice_journey.py <候选构建> dock sentences` 可复验。

## 本站连接失败保持选定来源

对应旧版 `:1161`。隔离账号保存了可用的云语音连接，个人默认留空。真实候选在听写面板列出备选云连接并选中本站均衡。暂时移走隔离解码工作器的 Unix 套接字后手动启动。真实 Rust 语音 WS 首帧只有本站 `control` 和 `balanced`，收到 `navigation_unavailable`，尚未发送 PCM。页面提示失败并释放音轨，原草稿可继续编辑。恢复套接字后，用户在同一面板明确重试，实际本站收到 PCM，停止后再次释放音轨，编辑后的草稿仍可读。

`arona-site-unavailable-live5`（触屏 Chromium 320）及 `arona-site-unavailable-live6`（触屏 WebKit 390）均使用 gate224 与 `arona-scopes243`，退出 0。隔离 TLS 云连接全程无握手、识别或音频请求，真实聊天没有发出消息及上传转写。WebKit 的早期 `live4` 由运行器超时。最终版本启动合成波形后直接按实际连接及音轨状态确认录音终止。复跑入口为 `tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py dictation-site-unavailable`，WebKit 使用私有 PulseAudio 套接字。
