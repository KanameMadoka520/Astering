# 自动化计划创建回执

创建计划前，当前账号向 `/api/v2/info` 查询 `automation_creation_receipts` 和 `creation_receipt_paths`。两项均为真时，初次创建和重试都向 `/api/v2/ai/automations/with-receipt` 发送 UUIDv4。失去回执后，用户可以在十分钟内主动重试同一计划。候选会重新请求服务器能力，在发送前复核期限，并使用原键和同一份提交内容。若能力探测到达新版而创建请求到达旧版，独立路径会被旧版拒绝。收到明确的初次拒绝时，保留表单，可修改后正常提交。

待确认的提交和工作草稿只保留在当前登录会话的内存中。同标签页离开自动化后可从「核对待确认的计划」继续，退出登录会清理草稿。修改待确认草稿时，原样重试按钮暂不可用。服务器缺少回执能力、计划版本发生变化或期限已过时，可以按原名称读取当前计划列表并打开已有计划。列表无匹配只代表当前读取结果。另建一份必须先完成查读，再明确确认另建，最后点「另建一份计划」。

## 隔离实测

测试使用真实 Rust、一次性 PostgreSQL 和真实 Chromium 表单。测试计划是启用的未来站内提醒。Rust 实验站关闭调度和各种通知任务，浏览器只接通本次实验回环地址。`.81` 的原生路由探针只建立一条停用的对照计划。浏览器用例单独核对计划簿的计划和修订号，然后启动同一组临时数据上的新进程，读回计划数量、运行记录、通知和对话。异常由 Playwright 在需要时局部控制，服务端创建及身份权限由实际隔离站处理。

| 场景 | 核对点 |
| --- | --- |
| 旧版失回执 | 首次 POST Rust 已返回 201，浏览器丢弃响应。表单仍提供普通保存，第二次点击产生两份同名启用计划。 |
| 已提交，丢失 201 | 重试用同 UUIDv4 和同一份请求内容，得到原计划 ID。改稿后不能误重试，关闭并切页后可恢复同会话工作草稿。 |
| 未送达 | 第一次在进入 Rust 前被中断。显式重试用原键，只新增一份。 |
| 已改或已删 | 另一真实操作更新或删除原计划。旧提交真实返回 409，当前草稿仍可核对，未新建计划。 |
| 明确拒绝 | 测试让第一笔请求实际携带无效时区，Rust 返回 400。编辑器保留草稿，用户编辑后使用新的键成功创建。 |
| 旧服务和滚动回退 | 真旧服务无能力标记时只允许核对。候选服务先支持、重试前能力标记被代理移除时，同样没有第二笔 POST。 |
| 能力返回后到达旧实例 | `.81` 和 `opt304` 对独立路径均返回真实 405，只保留普通接口写入的停用对照。浏览器回归让能力响应模拟新版，并把重试请求送到真实 `opt304`。收到 405 后只有读回途径。 |
| 期限临界 | 显式重试开始时尚有时间，隔离浏览器时钟跨越期限时，能力读取仍在途。读取结束后依然没有重发。用户查读目录并明确确认另建后，才使用新键。 |
| 换号 | 另一标签页实际退出并切换账号。原标签页仍为同一文档，原用户未提交的文字和待确认操作立即收起。B 的目录和深链无法读取 A 的计划。再次登录 A 不恢复已退出会话的内存草稿。 |

浏览器时钟只用于前端期限分支，真实服务器按服务器时钟保存计划。前端仍可在未提供创建回执能力的旧服务上首次提交。兼容套件以 `opt304` 运行最终前端，回退能力标记缺失在候选后端中另以受控响应模拟。

| 证据目录（`$L`） | 构建和结果 |
| --- | --- |
| `automation-creation317f` | `opt304` 与 `pw314wp`。1366 宽复现旧版重复创建，重启后仍有两份计划。 |
| `automation-creation317c` | `gate317` 与 `pw317creation`。1366 宽八条候选场景通过。 |
| `automation-creation317d` | `gate317` 与 `pw317creation`。390 宽八条候选场景通过，迁移 12 版，重启读回 A 的 7 份合法计划，B 为 0。 |
| `automation-creation317g` | `opt304` 与 `pw317creation`。390 宽兼容通过，迁移 11 版，重启后保留原计划一份。 |
| `automation-creation318b` | `.81` 和 `opt304` 独立临时库的原生真实 HTTP。已登录的普通账户向独立路径发送合法请求，两版均为 405，运行和通知均为 0。 |
| `automation-creation318c` | `opt304` 与 `pw319receipt`。390 宽模拟新版能力响应后，重试到达真实旧实例并收到 405。浏览器未转用普通创建路径，重启仅保留一份原计划。 |
| `automation-creation318d` | `gate318` 与 `pw319receipt`。1366 宽八条候选场景通过。重启读回 A 的 7 份合法计划，B 为 0。 |
| `automation-creation318e` | `gate318` 与 `pw319receipt`。390 宽重复八条候选场景，重启确认同样的计划数量。 |
| `automation-creation318f` | `opt304` 与 `pw319receipt`。390 宽未宣告能力的旧服务兼容，重启保留一份计划。 |

以上退出码均为 0。最终的 `pw319receipt` 由 `3bc4ed204` 源快照、这组自动化前端及共用 `receiptRoute` 组装。Vite 构建和 Worker 类型检查通过，Svelte 检查为 0 错误、0 警告。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 tools/rewrite/automation_creation.py automation-creation319a --mode baseline
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 tools/rewrite/automation_creation.py automation-creation319b --mode compatibility --bundle pw319receipt --width 390
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 tools/rewrite/automation_creation.py automation-creation319c --mode old-wires
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 tools/rewrite/automation_creation.py automation-creation319d --mode rollover --bundle pw319receipt --width 390
export ASTERING_TEST_PROFILE=gate318
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 tools/rewrite/automation_creation.py automation-creation319e --mode fixed --bundle pw319receipt --width 1366
```

每次使用未占用证据目录。候选可再用 390 宽执行。证据使用 `build.json` 记录冻结摘要，`browser.json` 记录每分支观测，`server.json` 记录隔离 Rust 验证，`checks.exit` 保留实际退出码。
