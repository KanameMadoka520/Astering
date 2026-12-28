# 语音控制、听写与恢复

隔离复验从浏览器使用正式语音面板、AudioWorklet、Rust HTTP/WS 和本站识别容器。麦克风输入使用已校验的合成样本及本地 VITS 生成的普通话、英语短句。浏览器按用例使用 Chromium 模拟设备或浏览器原生 MediaStream，识别回执来自真实 Rust 进程。浏览器只能连接隔离实例；无真人录音、正式账户或外部语音服务。切换账户使用旧版合成档案中的两名不同用户。

## 复验方式

`cases` 可传入一项或多项。样本源、已校验的语音模型和识别容器沿用 [语音语料测试](VOICE.md)。带 `sentences` 的复验使用该文档中的 Python 环境。先按工作区约定构建网页并持有构建锁，浏览器顺序运行。

```bash
export ASTERING_SYNTHETIC_VOICE=/opt/astering/worklogs/navigation-v76
flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/voice_journey.py "$ASTERING_LAB_DIR/$WEB_BUILD-web" \
  recovery aliases device sentences routing account
```

| 用例 | 证据范围 |
| --- | --- |
| `recovery` · E016/E056 | 390px 英文。等待说话、尚未建立识别连接时让实际浏览器离线。麦克风释放，离线重试不发起麦克风授权。联网后拒绝一次授权，关闭面板后再兑现另一次授权，确认迟到设备被释放。手动重试后由真实 PCM 做转写预览、确认导航和停止。 |
| `aliases` · E057 | 320px 英文。同一测试用户的两个实际浏览器标签页都读取快捷口令。后提交的添加和删除收到真实 409；最新列表在原面板更新，原输入保留，删除仍需用户手动确认重试。 |
| `device` · E055/E057 | 英文桌面。Alt+J 打开配置并防止按住键重复执行；搜索输入与 IME 组合输入不被捕获。键盘启动 Chromium 的模拟麦克风，工作线程收到 PCM，本站识别后打开笔记。复制的诊断只含处理阶段和计时，退出释放设备。 |
| `sentences` · E016/E054/E057 | 390px 中文。真实语音改口只打开最终的网盘，随后英语导航打开笔记；两个最终回合使用同一本站控制 WS。敏感内容不提供草稿操作，写入意图需显式移入未发送草稿。中英文短句和普通话长句按先后加入已有草稿，断网或切换聊天时保留已确认句子。 |
| `routing` · E016/E054/E056 | 手动切页时本站已发出 partial。持续控制丢弃上一回合的请求和音频，原麦克风在短暂停顿后接受全新的下一句。单次控制切页即关闭麦克风。 |
| `account` · E016/E056 | 390px 英文。同一浏览器文档换到账户二，释放账户一的控制麦克风和 WS。新账户使用自己的识别来源，旧句子不会留下确认按钮或识别文字。 |

使用 Rust `gate127` 和网页构建 `voice-journey-ui1`，上表六项合跑通过。隔离日志 `voice-journey-ui1-final.log` 和退出码 `voice-journey-ui1-final.exit` 对应截图目录 `voice-journey-0iawqhg4`。`voice-journey-unit.log` 记录语音目录 15 个测试文件、543 个用例通过。网页构建、Worker 类型检查和 Svelte 类型检查退出码均为 0。

## 对照记录

- 旧网页执行 `recovery` 时，真实离线事件发生后麦克风仍保持打开。记录为 `voice-journey-base.log`。
- 旧网页执行 `aliases` 时，真实 409 只要求重新打开语音控制。原面板看不到另一设备加的新口令。记录为 `voice-aliases-base2.log`。
- 旧网页执行 `routing` 时，真实本站识别返回 partial 后手动打开首页，迟到 final 把用户带回笔记，采集仍在运行。记录为 `voice-routing-base2.log`。
- 旧网页执行 `account` 时，390px 工具栏的账户入口被正在录音的语音面板覆盖，触屏无法操作。记录为 `voice-account-base.log`。

站点内置模型在 Rust 服务端运行，语音面板需要到本站的连接。Android 客户端的本地离线识别和笔记录音的待同步队列走独立链路。浏览器用例覆盖 Chromium 模拟设备，Android WebView、手持实机麦克风与操作系统中断另验。显式移交阿罗娜的语音指令会创建独立的未发送会话草稿。聊天听写追加到用户已打开的聊天，本地草稿只在当前会话内保存，换号和整页重新加载会结束其生命周期。
