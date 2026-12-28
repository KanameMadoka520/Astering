# 语音控制、听写与恢复

隔离复验从浏览器使用正式语音面板、AudioWorklet、Rust HTTP/WS 和本站识别容器。麦克风输入使用已校验的合成样本及本地 VITS 生成的普通话、英语短句。浏览器按用例使用 Chromium 模拟设备或浏览器原生 MediaStream，识别回执来自真实 Rust 进程。浏览器只能连接隔离实例；无真人录音、正式账户或外部语音服务。切换账户使用旧版合成档案中的两名不同用户。

## 复验方式

`cases` 可传入一项或多项。样本源、已校验的语音模型和识别容器沿用 [语音语料测试](VOICE.md)。`sentences`、`quiet`、`dock` 和 `decline` 使用该文档中的 Python 环境。先按工作区约定构建网页并持有构建锁，浏览器顺序运行。

```bash
export ASTERING_SYNTHETIC_VOICE=/opt/astering/worklogs/navigation-v76
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/voice_journey.py "$ASTERING_LAB_DIR/$WEB_BUILD-web" \
  quiet dock
```

| 用例 | 证据范围 |
| --- | --- |
| `recovery` · E016/E056 | 390px 英文。等待说话、尚未建立识别连接时让实际浏览器离线。麦克风释放，离线重试不发起麦克风授权。联网后拒绝一次授权，关闭面板后再兑现另一次授权，确认迟到设备被释放。手动重试后由真实 PCM 做转写预览、确认导航和停止。 |
| `aliases` · E057 | 320px 英文。同一测试用户的两个实际浏览器标签页都读取快捷口令。后提交的添加和删除收到真实 409；最新列表在原面板更新，原输入保留，删除仍需用户手动确认重试。 |
| `device` · E055/E057 | 英文桌面。Alt+J 打开配置并防止按住键重复执行；搜索输入与 IME 组合输入不被捕获。键盘启动 Chromium 的模拟麦克风，工作线程收到 PCM，本站识别后打开笔记。复制的诊断只含处理阶段和计时，退出释放设备。 |
| `sentences` · E016/E054/E057 | 390px 中文。真实语音改口只打开最终的网盘，随后英语导航打开笔记；两个最终回合使用同一本站控制 WS。敏感内容不提供草稿操作，写入意图需显式移入未发送草稿。中英文短句和普通话长句按先后加入已有草稿，断网或切换聊天时保留已确认句子。 |
| `routing` · E016/E054/E056 | 手动切页时本站已发出 partial。持续控制丢弃上一回合的请求和音频，原麦克风在短暂停顿后接受全新的下一句。单次控制切页即关闭麦克风。 |
| `account` · E016/E056 | 390px 英文。同一浏览器文档换到账户二，释放账户一的控制麦克风和 WS。新账户使用自己的识别来源，旧句子不会留下确认按钮或识别文字。 |
| `quiet` · E054/E056 | 320px 中文。真实改口命令只打开网盘。静默 7.8 秒后用英语打开笔记，麦克风和本站识别 WS 保持原连接，只有两个确认回合。更长的静默释放 WS，麦克风仍在待听。下一句「停止录音」重新连本站，完成识别后关闭面板、释放设备，全程没有模型导航或整段转写回退。 |
| `dock` · E016 | 320px 英文。从网盘打开浮窗阿罗娜，真实听写确认第一句，第二句尚在识别时最小化，断开设备和 WS。展开后同一个输入框保留已确认草稿，重新开语音面板时处于待启动。未发送聊天消息，未提交整段转写。 |
| `keyboard` · E055/E056 | 英文桌面。Alt+J 可直接输入指令，账户的两个真实笔记按日期返回。方向键在指令框和候选之间移动，IME 组合事件不移动焦点，只有 Enter 打开选择的笔记。 |
| `passage` · E057 | 390px 中文。实际录入五条独立录音分段，按账户日期和下午时段打开给定文字的原分段并使其可点击。查找上一次录音按采集时间排序，晚导入的早期分段不取得优先。查找用同源 POST，地址不带原文与搜索词。 |
| `decline` · E054/E056 | 390px 中文。站点识别从两个真实笔记查找结果中听到「不是这个」，移除候选并提示已经取消。保留同一麦克风和站点 WS，下一句打开网盘。明确说「停止录音」时关闭面板、释放设备。全程没有模型导航或整段转写回退。 |
| `hold` · E016 | 320px 英文。Chromium 以真实触屏指针打开语音面板，短按等待用户启动。长按时真实本站识别提供预览，松手只追加一句，释放设备后关闭面板。再次长按并上滑会丢弃预览，保留原稿。松手后才返回的麦克风授权会释放音轨，不建立识别连接。无聊天消息或整段 HTTP 转写。 |

使用 Rust `gate127` 和网页构建 `voice-journey-ui1`，前六项合跑通过。隔离日志 `voice-journey-ui1-final.log` 和退出码 `voice-journey-ui1-final.exit` 对应截图目录 `voice-journey-0iawqhg4`。`voice-journey-unit.log` 记录语音目录 15 个测试文件、543 个用例通过。网页构建、Worker 类型检查和 Svelte 类型检查退出码均为 0。

`quiet` 和 `dock` 使用 Rust `gate138` 与 `voice-stop-ui1` 网页，通过 `voice-stop-live1.log`、`voice-stop-live1.exit` 复验，退出码为 0。修复前的 `voice-quiet-dock2` 在实际识别停止命令后释放了设备和 WS，面板依然留在页面。旧版 `voice-control.spec.ts` 的相应断言要求面板关闭。完成语音停止时现在同时关闭面板，仍可使用面板上的停止按钮结束录音并继续查看结果。

`voice-keyboard-base1.exit` 为 1，Alt+J 打开后指令框没有获得焦点。`voice-keyboard-live1.exit` 为 0，使用同一 Rust `gate138` 验证 Alt+J、候选键盘操作和原 `device quiet dock` 三项。`voice-passage-live1.exit` 为 0，使用同一网页构建验证笔记分段的真实查找。两项笔记定位通过手动输入指令，未启动麦克风。`voice-keyboard-ui1` 的网页构建和类型检查均为 0。

`voice-decline-base1.exit` 为 1，已核实本站识别收到候选拒绝，旧实现随后结束录音。`voice-decline-live1.log` 和 `.exit` 对应四次真实本站识别回执和同一套接字，退出码为 0。使用 Rust `gate138` 和网页构建 `voice-decline-ui1`，候选网页构建与类型检查退出码均为 0。

## E016 阿罗娜回复朗读

旧版 `arona-voice-input.spec.ts` 从聊天语音选项开启自动朗读。候选基线 `arona-aloud-base2.exit` 为 1，聊天听写设置缺少开关。修复后，开关仍默认关闭，聊天听写设置与全局语音设置使用同一账号偏好。

用 `tools/rewrite/arona_live.py aloud` 通过 Rust gate138、隔离 TLS 模型与 Chromium 320 的浮窗走两条真实 SSE。第一条仅在最终回执后读出，选择本地语音并排除链接 URL 和代码。手动停止、重播以及最小化后停止重播均由浏览器可观测；第二条在隐藏时结束，重新展开没有重复朗读。浏览器回放接口使用替身观察文字、语音类型和停止次数，未播放设备音频。`arona-aloud-live2.log` 和 `.exit` 记录通过，构建 `arona-aloud-ui1` 的网页和类型检查均为 0。

`voice-hold-live3.log` 和 `.exit` 对应 `hold`，退出码为 0。使用 Rust `gate138` 与 `model-mobile-ui2`，触屏手势经 Chromium 的输入事件通道，合成 PCM 走实际 AudioWorklet 与本站识别。麦克风权限接口可控以验证迟到授权，实体触屏和硬件麦克风仍需独立验证。旧版短按直接起录，此处短按打开可手动启动的面板。

## 对照记录

- 旧网页执行 `recovery` 时，真实离线事件发生后麦克风仍保持打开。记录为 `voice-journey-base.log`。
- 旧网页执行 `aliases` 时，真实 409 只要求重新打开语音控制。原面板看不到另一设备加的新口令。记录为 `voice-aliases-base2.log`。
- 旧网页执行 `routing` 时，真实本站识别返回 partial 后手动打开首页，迟到 final 把用户带回笔记，采集仍在运行。记录为 `voice-routing-base2.log`。
- 旧网页执行 `account` 时，390px 工具栏的账户入口被正在录音的语音面板覆盖，触屏无法操作。记录为 `voice-account-base.log`。

站点内置模型在 Rust 服务端运行，语音面板需要到本站的连接。Android 客户端的本地离线识别和笔记录音的待同步队列走独立链路。浏览器用例覆盖 Chromium 模拟设备，Android WebView、手持实机麦克风与操作系统中断另验。显式移交阿罗娜的语音指令会创建独立的未发送会话草稿。聊天听写追加到用户已打开的聊天，本地草稿只在当前会话内保存，换号和整页重新加载会结束其生命周期。
