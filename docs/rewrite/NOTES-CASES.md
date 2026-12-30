# W005 笔记旧用例对照

`E060` 按原来的实时听写测试展开为 5 条，`E061` 为 5 条，`E062` 为 3 条。`.81` 指隔离的旧服务，候选浏览器使用重写版前端和临时 Rust 数据库。所有账号、笔记、录音与整理输入都是合成数据。下列日志和截图位于 `/opt/astering/worklogs/a3`，日志名后缀为 `.log`，同名 `.exit` 是实际退出码。

## E060 实时录音

原用例见 [live-voice.spec.ts](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/notes/live-voice.spec.ts)。

| 原 case | 原断言和新版对应行为 | 实证与边界 |
| --- | --- | --- |
| E060.01，38–241，1440 英文 | 16 kHz PCM 首帧和帧上限；切 24 kHz 与地址；两项录音偏好往返服务端、重载无自动录音；音量、临时字幕和录音期间首句；停止后第二句落盘、释放轨道；不上传附件、不复读正文、正文与修订原样，重载看见两段 | `notebook-cases-recording-prefs-f` 覆盖服务端派生的真实连接目录与默认选择。浏览器内构造 WebSocket 回执，确认结束状态、诊断编号、1 次临时字幕、2 段已保存。停止与断开竞争的候选专项见 `notebook-parity-capture-tail-a` |
| E060.02，38–241，320×740 中文 | 默认 24 kHz、切换 16 kHz；偏好和 PCM 同上一条；录制中切正文，能根据录音提示返回转录；窄屏可见，重载保留分段 | `notebook-cases-recording-prefs-f`。候选使用带录音状态说明的转录入口，实际发送量与完成计数在展开的诊断详情中；`notebook-parity-capture-tail-a` 另证晚到尾句只落一次 |
| E060.03，243–265，取消未完成的麦克风授权 | 取消后才让麦克风请求兑现；迟到轨道已停止、不打开 socket，可重新开始 | `notebook-parity-diagnostics-final` 两版验证。浏览器中是真实 `MediaStreamTrack`，权限兑现时机由测试控制 |
| E060.04，267–370，1440 有声无识别 | 等候告警；中间字幕出现并清除等候；服务故障后显示可辨识指标和有用诊断，正文未修改 | `notebook-parity-diagnostics-final` 两版实测，浏览器生成 PCM 并注入安全 WebSocket 状态。候选不回显任意上游原始错误字符串 |
| E060.05，267–370，320 静音 | 音量停在静音地板、提示输入静音；收到协议故障后安全细节仍可见、音轨结束且正文未改 | `notebook-parity-diagnostics-final` 两版实测，真实浏览器静音轨；.81 电平底值 −60 dBFS，候选 −64 dBFS。`notebook-parity-catchup-fix1` 另证先后到达的分段查询不会覆盖较新的状态 |

连接列表、偏好、原始分段及正文是真实 HTTP 存取。浏览器以合成输入驱动真实 AudioWorklet 与应用的 WebSocket 客户端，协议回执由夹具发送。`notebook-cases-recording-prefs-e` 的候选两尺寸通过，.81 的 1440 一次报原站协议错误，仍存两段且服务端诊断可见。随后相同断言在 `notebook-cases-recording-prefs-f` 双版均通过，退出 0。截图见 `notebook-parity-recording-prefs-cases-f/{legacy,candidate}/`。

## E061 正文、下载和隐私

原用例见 [notes.spec.ts](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/notes/notes.spec.ts)。原窄屏交接宽度是 **390**，旧专项表所列 **320** 是补充验收宽度。

| 原 case | 原断言和新版对应行为 | 实证与边界 |
| --- | --- | --- |
| E061.01，15–95，1440 英文 | 新建、正文填入与保存、重载；转录独立；实际 Markdown 下载，选区保留来源和 `[00:00–00:06]`，可交接到阿罗娜未送出的草稿，页面可达 | `notebook-parity-handoff-final` 双版。旧版逐项关闭工具；候选创建空会话，交接原话只入草稿，未产生消息或笔记工具授权 |
| E061.02，15–95，390×844 中文 | 按同一流程创建、编辑、保存和下载；在真实触屏布局选择分段；跳到带时间及来源的未发送草稿 | `notebook-cases-handoff-390-a` 双版，`notebook-parity-handoff-390-a/{legacy,candidate}/` 含各自实际下载文件、选择预览与未发送草稿截图。候选没有把原话写入地址或两类浏览器存储 |
| E061.03，97–125，正文并发 | 二端真实并发 409；提示显示原稿及服务器正文；主动采用本稿并保存才改写；修订及刷新内容正确 | `notebook-parity-editing-a` 双版，另有 `notebook-parity-append-fix1` 验证自动追加与正文编辑冲突；双版正文失回执和 408 见 `notebook-parity-article-receipt-a` / `-b` 与 [NOTEBOOK-UX.md](NOTEBOOK-UX.md) |
| E061.04，127–157，320×640 和 1120 | 手机一屏能编辑正文；新建、删除操作可达；桌面进入转录仍保留正文和转录焦点 | `notebook-parity-article-viewport-g` 双版。候选手机从「更多」触达删除，关闭还原焦点；1120 实测正文与转录宽 386 / 330 px |
| E061.05，159–172，另一账号直达 | 旧断言标题与正文不外泄；补测另一个真实会话冷开 `?section=transcript`、直接详情和原始分段均 404；无标题、正文或原话进入界面，无后续浏览器分段 GET | `notebook-cases-private-link-a` 双版，`notebook-parity-private-link-a/{legacy,candidate}/390-private-note-deep-link-denied.png`。浏览器每版只发一条详情 GET，同时用独立会话证实有权人可正常访问。旧版导航遇实验容器 `ERR_NETWORK_CHANGED`，仅重试无副作用的页面读取 |

## E062 整理、确认写入和清理

原用例见 [organization.spec.ts](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/notes/organization.spec.ts)。模型测试走测试准备的 TLS 服务和真 HTTP/SSE，记录大小与次数；没有向公开模型提供商发送资料。

| 原 case | 原断言和新版对应行为 | 实证与边界 |
| --- | --- | --- |
| E062.01，22–233，1440 私人模型 | 真实保存模型配置；整理起跑后离开，首个响应可阻塞，返回续见已有进度和结果；分批请求小于等于 5880 bytes、无工具且用 SSE；预览前及预览时保持原正文和转录、确认才以正确修订落盘；清理只动整理数据 | `notebook-cases-jobs-b` 双版，两个账号并行，含另一账号真实 404、第二端 409 后显式采用和一次修订推进；清除后的复读与用量回收由同组的 390 私人模型直接执行 |
| E062.02，22–233，390 私人模型 | 在手机实际预览、选择追加、二次确认，明确保留原正文和转录；一次 POST 将修订加一；Discard 后整理预览和用量归零到作业之前，正文、修订、转录保持 | `notebook-cases-jobs-b` 双版，`notebook-parity-jobs-cases-b/{legacy,candidate}/390-private-apply-confirmation.png` 与 `390-private-preview-discarded.png`。候选应用后回到正文，旧版提示已应用 |
| E062.03，22–233，390 共享模型 | 被授权人仅看到配置元信息，作业留在自己的空间；真实 TLS 流式整理、越来越长的分批输入受上限；确认后写入，删除清理其预览和用量；撤销后旧连接不能继续当成有效授权 | `notebook-parity-shared-job-final` 双版，最多 5848 bytes、未启用工具；[NOTEBOOK-UX.md](NOTEBOOK-UX.md) 保存逐项方法、复验与需要显式授权的差异 |

候选另用真实落盘加丢回执核对追加。这次 `notebook-cases-apply-408-a` 在源服务回 201 后向浏览器返回非 JSON 408，旧版需手动回正文核对，原候选没有发核对 GET，继续停在确认框。修复后 `notebook-cases-apply-408-b` 的候选通过，旧版当次遇七次 `ERR_NETWORK_CHANGED` 而退出 1。原步骤用 `notebook-cases-apply-408-c` 完整双版复验退出 0，候选只有一次写入并主动核对正文与修订。普通断线和只读核对返回 503 的双版回归 `notebook-cases-apply-receipt-b` 退出 0。`notebook-parity-checkpoint-d` 验证取消后恢复已完成的整理阶段，`notebook-parity-transcript-job-b` 验证 105 句输入按原顺序跨 API 分页，且生成期间新到的转录不会混入已选快照。

## W005 跨原用例行为

| 关注点 | 双版或候选专项 |
| --- | --- |
| 超过一页、权限和读失败 | `notebook-parity-pages-a` 旧版通过，当时的候选失败，修复见独立的候选 `notebook-parity-pages-b`。两者以 103 段真实数据读 100 + 3，含第二页 503、显式重试、零写入和跨账号 404。后续 `notebook-pages-selected-b` 一次运行双版均通过，只把第 101–103 段放入未发送预览，在明确保存后正文修订才增加一次，原始转录不变 |
| 有时区的原始时间戳 | `notebook-parity-clock-zones-b` 覆盖上海与纽约的重复小时（选择较早时刻），设置展示时区后原正文中已追加的文字不改写；原三个 spec 只要求相对时段。附加证据与局限见 [NOTEBOOK-UX.md](NOTEBOOK-UX.md) |
| 长录、静音重连和账号切换 | `notebook-recorder-d` 跑实际浏览器 Worklet，多连接累计约 1 MB 合成音频；`notebook-parity-capture-tail-a` 和 `notebook-parity-catchup-fix1` 覆盖终止重连及已确认段的查询顺序；`notebook-identity-a` 构造切账号，停止旧轨且迟到事件不写新人的页面。真实外部识别账户、物理麦克风与操作系统后台策略不在这些证据内 |

此次复验可从仓库根执行，环境使用已有的实验 `pw-env`、已安装浏览器与本地产物。例如：

```sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate224
source ../tools/env.sh
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/notebook_parity.py notes-cases-confirm-b notebook-cases-local jobs \
  --migrate-creation-receipts
```

把 `jobs` 换为 `apply-408`、`apply-receipt`、`handoff-390`、`private-link` 或 `recording-prefs` 可单独执行。迁移只作用于本次临时候选数据库。
