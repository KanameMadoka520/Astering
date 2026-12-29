# 未确认字幕的离页保护

录音中断后，用户可以核对、复制或明确舍弃仍无法确认已保存的字幕。字幕只保留在当前已授权页面。停止录音后，普通离页、文档重载和主动切换账号沿用笔记编辑器的离页保护。拒绝离开时保留字幕；确认已保存或明确舍弃后解除这项保护。撤回连接授权或会话失效仍直接清除相关字幕。

## 本地复跑

使用 Chromium 手机触屏 390×844、隔离 Rust `opt324`、本机已有的 TLS 识别夹具和真实合成数据库。夹具生成语音状态，浏览器走实际 Web Audio 和实时套接字。只在一次已写回的原文回执或尚未落库的最后一条临时字幕处关闭浏览器连接。复跑前准备两个放在实验目录内的冻结页面构建，分别传入 `BEFORE_WEB` 和 `FIXED_WEB`。输出目录须尚未存在。一次只运行一套浏览器，通常几十秒，授权撤销回读额外允许 40 秒。

```sh
export ASTERING_TEST_PROFILE=opt324
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/notes_caption_recovery.py "$BEFORE_WEB" \
  "$ASTERING_LAB_DIR/caption-leave-before" --departure --expect-caption-loss

flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/notes_caption_recovery.py "$FIXED_WEB" \
  "$ASTERING_LAB_DIR/caption-leave-fixed" --departure
```

两组都检查已收到但丢掉浏览器回执的唯一原文、正文自动追加一次，以及手工未提交分段能触发浏览器离页提示。候选再验证拒绝从当前笔记去网盘、拒绝重载、拒绝在有草稿时切换，并在真实撤回连接权限后确认草稿消失。随后真正换另一个账号并请求原笔记，验证返回 404、原标题和字幕不进入界面。禁止浏览器重新写入已有原文或正文。证据使用合成文本，保留 `leaving.json`、截图、日志和退出码。 [启动器](../../tools/rewrite/notes_caption_recovery.py) · [浏览器脚本](../../web/tests/notes-caption-recovery.mjs)

## 证据

旧包 `pw330e` 先后复现两条丢失路径。普通导航测试停止录音并确认未核对字幕仍可见，然后从移动导航去网盘。页面直接离开，原笔记重开后草稿为空。强刷也没有出现浏览器提示，重载后草稿为空。保留首次断言证据 `$ASTERING_LAB_DIR/notes-accept-330.d/baseline/leaving.json` 与 `baseline-b/leaving.json`。初次整轮随后因共享连接要重选而停，第二次因非空转录把手工新增入口命名为「手动添加分段」而停；第三次遇到 Chromium 拒绝重载后 Playwright 等不到新文档提交，已按实际 `beforeunload` 事件记录取消结果。

正式旧包复验 `baseline-d.exit=0`。`baseline-d/leaving.json` 同时记录了两种字幕丢失，以及手工分段触发 `beforeunload` 后原有输入还在的阳性对照。最终只有 1 条已确认原文，正文修订为 2。冻结旧包 manifest 为 `d8abee209d4901af9c917ee51c569b9d9fa216cc448714f80da9d06be71a4e0f`，候选为 `d289c322663b05e990fe98bbce755567f7ea6ff23c758dcc965a2321d03ac672`，两者均使用相同 opt324 二进制。

候选第一次实测的 `candidate-a/leaving.json` 已通过离页、强刷与手工分段保护。探针其后关闭手工分段时还含有文字，取消操作被原有确认提示拦住。补上清空该阳性输入并断言窗口关闭后，再继续账号切换和撤权路径，保留该次日志与退出码供复核。

最终候选 `candidate-b.exit=0`。`candidate-b/leaving.json` 记录了取消网盘导航、取消重载、取消主动切换后字幕保持可读，以及真正撤回连接授权后临时字幕清空。继续换到第二个合成账户时没有旧草稿提示，原笔记的真实请求返回 404。手工分段阳性仍通过，服务端继续只有 1 条已写回的原文，正文修订仍为 2。Svelte 类型检查 0 错误、0 警告，Vite 构建成功。

此专项只验浏览器编辑器内存中的字幕。物理设备录音、系统强制关闭页面与真实部署回退保留原边界。

整合后 `pw331c` 的 `caption-leave-331c.exit=0`。离页和换号之外，先在真实手机宽度的“笔记信息”核对导出范围说明和禁用的删除入口。手动舍弃字幕后，同一按钮恢复可用，且不再显示相关提醒。删除入口、确认和实际提交共用同一个禁用条件。未执行删除。浏览器未触发离页事件的强制关停仍可能丢失内存中的草稿。
