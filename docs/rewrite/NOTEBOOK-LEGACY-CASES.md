# 笔记旧测试逐项对照

编号按 .81 原文件的测试声明及参数顺序。下表的证据名称对应实验室目录。E060–E062 逐条的最新复验在 [W005 笔记旧用例对照](NOTES-CASES.md)，测试方法见[笔记工作流、截图与复跑](NOTEBOOK-UX.md)。浏览器测试使用隔离服务和合成账户。

| 键 | .81 原行为 | 新旧复验证据 | 余项或差异 |
| --- | --- | --- | --- |
| E059.01 | 1440 采集时间、旧记录未知、幂等追加、保留编辑草稿 | `notebook-clock-b` 核对采集绝对时间、偏移、重复提交；`notebook-parity-append-fix1` 验证回读、保留草稿和两端冲突 | — |
| E059.02 | 同上，390 手机 | `notebook-clock-b`、`notebook-parity-clock-zones-b` 覆盖窄屏、夏令时重复时刻、改展示时区后已写入正文不变 | 夏令时变体为 320；物理手机未测 |
| E060.01 | 1440 英文，PCM 边录边保存，停止补尾句，重载保留偏好与原文 | `notebook-parity-recording-prefs-{c,d}` 双版使用 16 kHz 夹具，默认仅保存两段原话，录中零正文读取，后台与常亮偏好开启、关闭后均重载读回 | 合成音频与协议；未测实体常亮锁和系统中断 |
| E060.02 | 320 中文，切换选用识别连接，正文上显示录音中，回到原文停止，重载保留 | `notebook-parity-recording-prefs-{c,d}` 双版实际切换两种连接，重载回到账户默认 24 kHz；录中切回正文，通过状态入口继续并停止，零正文读取和修订 | 同上 |
| E060.03 | 取消正在等待的权限，迟到音轨关闭且无套接字 | `notebook-parity-diagnostics-final` 390 双版实际取消、延迟放行后音轨结束 | 使用合成麦克风和权限回执 |
| E060.04 | 有输入、识别无响应和安全服务商诊断 | `notebook-parity-diagnostics-final` 1440 英文，实际 PCM 送样，临时字幕出现后等待提示清除 | 真实服务商故障未测；候选不展示服务端错误原文 |
| E060.05 | 静音和安全服务商诊断 | `notebook-parity-diagnostics-final` 320 中文，累计八秒以上静音 PCM，无文字和附件，验证安全诊断 | 同上 |
| E061.01 | 1440 个人笔记、下载、选段进入草稿 | `notebook-parity-handoff-final` 双版检查 Markdown 下载字节、转录焦点和未发送草稿 | 候选会建立未附工具授权的空聊天记录 |
| E061.02 | 390 个人笔记、下载、选段进入草稿 | `notebook-cases-handoff-390-a` 按原 390 中文双版验证。另在 320 用 `notebook-parity-handoff-final`、`notebook-parity-pages-selected-b` 验证草稿与跨页选段，确认保存才加一修订 | — |
| E061.03 | 冲突时保留本机草稿，明确比较后才保存 | `notebook-parity-editing-a` 真 409 及明确保存；`notebook-parity-article-receipt-{a,b}` 加真实丢回执、失败回读、二端改稿及 408 | — |
| E061.04 | 320 短屏默认看到正文，键盘返回正文，桌面直接取用转录 | `notebook-parity-article-viewport-g` 双版 320×640 正文超过 27% 可见，1120 转录落焦且正文、录音按钮同屏，零写入 | 候选多一个预览分区，Home 返回编辑；Esc 与取消删除恢复菜单焦点 |
| E061.05 | 其他账号不能读正文或转录 | `notebook-identity-a` 真换号；`notebook-parity-pages-b`、`notebook-parity-create-receipt-a` 实际 404 | — |
| E062.01 | 1440 整理离页继续、确认才应用 | `notebook-parity-jobs-f` 双账号私密作业，改正文导致应用冲突；`notebook-parity-apply-receipt-b` 另证实丢回执与读取确认 | 模型为隔离的 HTTPS 流式夹具 |
| E062.02 | 390 整理离页继续、确认才应用 | `notebook-parity-checkpoint-d` 停止、离返、同作业继续；`notebook-parity-transcript-job-b` 另证 320 超一页及快照边界 | 同上 |
| E062.03 | 390 共享模型由受领人选取并应用 | `notebook-parity-shared-job-final` 真授权、撤销、占用归属和零权限跨账号读取 | 同上 |
| W004 | 首页新建私有笔记 | `notebook-parity-create-receipt-{a,b}` 真 201 丢回执、限流后同键恢复、独立账号 404、已跨设备修改后 409 | 旧版再次确认新增两份；候选明确重试只保留一份 |
| W005 | 笔记正文与原话互独立，编辑及整理 | E059–E062 以上复验；`notebook-parity-clock-zones-b` 原始采集时间，`notebook-parity-transcript-job-b` 超百段作业快照 | 服务商和真实硬件现场验收仍各自独立 |

原测试见 [E059](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/notes/capture-clock.spec.ts)、[E060](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/notes/live-voice.spec.ts)、[E061](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/notes/notes.spec.ts)、[E062](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/notes/organization.spec.ts)。
