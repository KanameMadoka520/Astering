# 阿里云识别区域与密钥验收

E165 在 `.81` 和 3.0 各自的临时合成数据库、真实页面和后端上核对。两端都从北京开始，标准地址无需工作空间。切换新加坡时旧区域密钥无法沿用。填写新区域密钥后保存，随后切换 `fun-asr-realtime` 仍保留新加坡地址和默认识别连接。重载后可以确认当前模型、地域和是否已保存密钥，不能读取密钥。

3.0 在选用同一服务商、同一协议和确切的可信服务地址时保留识别参数。手填地址、切换地域或切换协议会清除未保存的密钥。新加坡切到另一阿里云协议时保留新加坡地域，新协议仍需自己的密钥。旧版对照使用 `arona-speech-region-legacy1`，3.0 使用 `arona-speech-region-zh2`。两份 Chromium 320 像素复验均退出 0。3.0 的 `arona-speech-region-en1`（英文 WebKit 390）与 `arona-speech-region-zh3`（中文 Chromium 1366）也通过，另核对同一可信服务地址保留未保存的密钥，修改工作空间或应用编号后该密钥清除。设置页与对话框均未横向溢出。3.0 的 gate138 `arona-speech-region-ui2` 构建和类型检查均通过。

3.0 的保存、默认选择、旧密钥拒绝和保存后回读均使用 Rust。握手与音频测试只替换同源 `/api/v2/ai/test`，核对无音频请求与合成 PCM WAV 请求分别展示对应结果。测试环境禁止浏览器访问外部地址，未连接阿里云、未测试供应商签发密钥或识别质量。最早的旧版对照只测实际设置保存与回读。候选站点的实时麦克风和语音输入复验证据另见[语音操作](VOICE-JOURNEY.md)。

按原 E165 在 1440 像素 Chromium 中文再跑，gate245 的 `arona-speech-region245-1440c` 与 `.81` 的 `arona-speech-region245-1440a` 均退出 0。两版都通过标准地址、跨区清除旧密钥、同协议更换模型与重载回读。候选还核对专属工作空间及分开的握手和音频诊断。此轮也使用同源诊断替身，没有访问供应商。

[原规格第 51 行](../../frontend/tests/e2e/user/settings/tcy-aliyun-speech.spec.ts#L51) 的诊断也在 Chromium 320 和 1440 中文双版复验。`.81` 的 `arona-speech-diagnostic245c-320-a`、`arona-speech-diagnostic245b-1440-a` 和 gate245 的 `arona-speech-diagnostic245-320-c`、`arona-speech-diagnostic245-1440-c` 均退出 0。`.81` 的音频按钮直至选取文件才可用，候选在选取前只显示握手动作。两版各完成一次合成握手及一次合成 WAV 请求，WAV 结果替换握手状态。仅诊断请求使用同源替身，随后跨区域设置、验证旧密钥拒绝和保存后重开使用实际服务器。

在隔离环境中用 `tools/rewrite/lab run python3 -Bu tools/rewrite/speech_provider_journey.py <实验室构建目录> <证据目录> chromium 320 zh-CN` 复验。加 `--legacy` 使用 `.81` 数据库和已安装的合成基线。

## 专属工作空间

候选增加北京和新加坡的专属地址入口。工作空间 ID 必填，页面按当前协议和地区显示替换占位符后的地址。提交成功后，真实 Rust 设置、默认连接与识别选项均可重开读取。切同地区同协议的另一个预设模型仍保留未保存的密钥；跨区或切换协议须重新填写。

`model-workspace-live1` 为 gate220 + `model-preview-ui2` 的 Chromium 320 中文，`model-workspace-live2` 为 WebKit 390 英文，两次退出码均为 0。专属地址只核对预览、保存和回读。试验中的握手和 WAV 依旧使用同源替身，阿里云未接收请求。
