# 阿罗娜听写中切换账号

执行书 §09 要求语音控制、聊天听写和笔记录音各自管理生命周期，也要求换号时旧回合与新账户隔离。原有 [录音回退与迟到回执](ARONA-DICTATION.md) 已核对退出时的实时字幕和旧麦克风，[语音控制、听写与恢复](VOICE-JOURNEY.md) 已核对全站语控换号及浮窗朗读停止，[真实对话验收](ARONA-LIVE.md) 已核对换号后迟到的插话回执。本次将项目工具的真实写入、在途的模型答复、识别中的临时字幕和设备朗读放进同一文档中的账户切换，并比较切换前后真正接收音频及对话请求的服务。

## 流程

- 账号 A 打开同名但独立的会话，主动开启设备朗读，完成一条真实 SSE 回复并让设备朗读保持进行中。通过「记住此账号并切换」进入 B。检查旧朗读停止、B 的草稿为空、显示自己的语音连接、未继承 A 的自动朗读选择。
- 用真实记住的登录切回 A。A 的已发送历史仍可读，上一段未发稿已经清理。批准一次改名，Rust 工具验证写入，模型迟到答复由 A 的独立私网对端暂缓。A 另外编辑未发文字并开始听写，确认音轨与本站 WSS 尚活跃、收到临时词但尚无最终词。
- 切入记住的 B 后先建立 B 的独立 WSS，再放行 A 的在途模型答复及隔离识别对端准备发送的旧最终词。验证 A 的浏览器音轨、语音套接字及对话流已释放，A 的有效工具写入和稍后完成的答复仍完整保留在 A。B 的账号凭据无法读取 A 会话及任务，A 的草稿、字幕、写回执和最终话语不进入 B 的页面、对话模型请求、设备朗读或浏览器持久化存储。
- B 接收自己真实 WSS 识别的最终句，放入 B 的草稿，由用户显式发送一次。B 的模型检查没有来自 A 的对话字段及写工具定义，实际回包保持静默，用户手工朗读时只启动 B 的话语。浏览器测试再触发一个属于 A 的迟到设备回调，B 当前的朗读不受影响。

两组模型与两组 ASR 分别通过独立的临时 CA、地址和合成密钥约束。浏览器只接入同站回环，AudioWorklet 接真实媒体图产生的合成 PCM，真实 Rust 进程完成身份切换、项目写入、识别转发及 SSE。设备朗读仅在浏览器的 SpeechSynthesis 接口观测调用、取消和一个模拟迟到回调。旧识别端在客户端放弃上轮连接后尝试发出最终词，验收传输已断开及新账号未收到该字幕。浏览器、识别对端和真实 Rust 的记录均只使用合成文本，实体麦克风、Android WebView 或真实供应商留作独立验收。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=opt291
source "$L/pw-env"
umask 077
tag=voice-account-isolation-recheck
status=0
flock "$L/interactive.lock" tools/rewrite/lab run nice -n15 \
  python3 -Bu tools/rewrite/voice_account_isolation.py "$L/pw294z-web" "$tag" > "$L/$tag.log" 2>&1 || status=$?
printf '%s\n' "$status" > "$L/$tag.exit"
exit "$status"
```

可传 `--width 390` 检查触屏视口。每次独立创建临时 PostgreSQL 库、两名合成用户及私网替身，退出时清理。散列、检查状态、各对端无内容的阶段标记和 B 账号截图存于私有证据目录。登录表单不会写入截图。

## 优化候选复验

正式证据使用 Rust `opt291` 和网页 `pw294z`。桌面 Chromium 1366 为 `$L/voice-account-isolation-d/`，模拟触摸 Chromium 390 为 `$L/voice-account-isolation-e/`。两次外层运行退出码与内层 `checks.exit` 都为 0。每个证据目录有 `build.json`、`result.json`、`evidence.sha256` 和 B 账号截图，手工跳过或环境失败不计入通过。

两次浏览器均记录 A 的旧连接收到 1 条临时回执和 0 条最终回执，B 的连接各收到 1 条。两个独立 TLS 对端分别验证了 Qwen 和 OpenAI 协议的实际 PCM，A 的识别替身在浏览器旧 WSS 已关闭后尝试发出最终识别数据。真实聊天保存了 A 的两条请求及 B 的一条请求，A 的已批准写入仅有一次，最终回复保留在 A。设备探针验证两次本地朗读和两次取消，手工触发旧回调后当前 B 播放继续进行。

早期 `voice-account-isolation-a` 发现夹具给 B 配置了服务不接受的运行模式，改用读模式并关闭所有业务工具。`voice-account-isolation-b` 在等待互斥锁时超时，未启动浏览器。`voice-account-isolation-c` 验到 A 的现场切换；B 的第一版合成识别替身仅凭收到的 PCM 字节数分句，给出两条最终句，导致模型夹具拒绝预期之外的输入。正式测试改为独立的 OpenAI 识别协议对端，按浏览器实际提交的一句返回一次结果。产品代码未调整。
