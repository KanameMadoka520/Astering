# 工时接口与界面验收

2026-12-28 在本机隔离合成库对照 .81 和 gate113。Rust 独立工时 HTTP 12 组、模块关闭跨代 5 组、真实浏览器 8 组均通过。新版的正向测试由 Rust 进程直接读写旧表。原 .81 实例只验证缺省关闭、历史数据不变、令牌互读和回退。没有修改旧软件、连接外部授权服务或测试旧版已开通站点。

## 接口证据

所有路径以 `/api/v2` 为前缀。见 [后端契约](../../tools/rewrite/time_contract.py) 和 [关闭模块对照](../../server/crates/app/src/time_entries/interop.py)。

| SDK | 方法与路径 | 核验结果 |
| --- | --- | --- |
| 160 | GET `/projects/{project_id}/time-entries` | 项目直属和当前任务工时均可读。移动任务后归属随之变化，原项目成员不可见。 |
| 243 | GET `/tasks/{task_id}/time-entries` | 可读成员可以查看其他作者工时，任务详情和列表的扩展计数一致。 |
| 290 | GET `/time-entries` | 字面搜索、同起点按编号排序、分页、作者、项目、任务、空终点和时区筛选正确。查询跨越纽约春季 23 小时日，按 UTC 重查边界行不同。 |
| 291 | POST `/time-entries` | 201。只能选一个归属。服务端确定作者。手填已结束工时允许重叠，不影响计时器。开启计时可带旧版本或无活动计时条件。 |
| 292 | POST `/time-entries/timer/stop` | 200。只停止本人计时，重复停止 404/18005。旧版本或要求存在但没有活动计时返回 412。 |
| 293 | DELETE `/time-entries/{id}` | 作者删除 204，重复删除 404。项目所有者不能删除别人工时，陈旧版本不删除。 |
| 294 | GET `/time-entries/{id}` | 200。项目所有者和只读成员分别得到最大权限 2 和 0。带匹配 ETag 读取为 304。 |
| 295 | PATCH `/time-entries/{id}` | 合并补丁与 JSON Patch 均可更新。测试条件失败 409，改作者、未知字段和整行复制 422。 |
| 296 | PUT `/time-entries/{id}` | 完整回写兼容只读字段，路径编号和已验证作者优先。迁移同时复核旧目标和新目标。 |

## 权限、计时及历史数据

- 独立 Rust 缺省站点公开三个模块，另一起进程只启用 `time_tracking`。`enabled_pro_features` 为空。关闭模块的 Rust 与原 .81 都拒绝匿名请求 401，已登录但不可用的九个端点返回 404。管理员、部署操作员、管理员分享链接均不例外。已有活动行没有被停止。
- 启用模块后，非成员及分享主体的列表为空。单条读取和越权写入为 403。分享不返回任务工时计数。撤销分享后再用其令牌得到 400/13003，撤销 API Key 后为 401。单独的任务读取权限不能扩展工时计数，缺少独立读取范围时为 401。
- 撤销计时中成员的读取权后，不能直接停表、删除或把不可见记录移至个人项目。显式停止为 404，带旧版本切换为 412。开启其他合法计时时可原子结束隐藏记录。WebSocket 仅提示新增，不发送原备注。任务被删除时同样验证不能显式停表、可以安全切换。删除任务及项目隐藏历史行，脚本核对原行仍在。
- 两个 Rust 进程连接同一临时库。用真实行锁强制两次开始重叠，普通请求为 201/201，带 `If-None-Match: *` 为 201/412，两次请求结束后只留一个活动计时器。同版本并发编辑为 200/412，并发停止为 200/404。四轮共 12 组。另在两笔写入等待项目锁时移除上级项目授权团队的成员关系，两笔都返回 403，原行未改动。
- 新计时通过延迟约束注入提交失败，返回 500。旧计时、插入行及通知均回滚。正常切换先收到本人旧计时更新，再收到本人新计时创建。另一用户只收到自己的事件。WebSocket 实测限同一进程，跨进程只确认 HTTP 和数据库一致性。
- 旧表合成记录覆盖空任务编号、空备注、异常未来起点和多个活动计时。缺省备注读为空串，修改备注保留原始时间。新活动计时起点在未来返回 400/18008，负时长 400/18007，重开已结束工时 400/18006。可见的旧未来起点可手动修正。多个活动计时返回 409，逐条处理后恢复。未来起点同时失权时需先恢复访问，不自动填写结束时间。
- 正向场景结束后先关闭新进程，启动原 .81 观察关闭状态，再依次启动禁用及重新开启工时的 Rust。按编号逐行比较所有列，与切换前完全一致。此项不含 .81 与 Rust 同时写同一计时的保证。

## Web 验收

[浏览器脚本](../../tools/rewrite/time/browser.mjs) 使用 Chromium 英文桌面 1366×850 和中文窄屏 320×680。每个尺寸使用独立成员、真实登录、默认及关闭模块两套临时站点。浏览器只允许回环站点的 HTTP 和 WebSocket，不模拟工时接口、站点能力或事件响应。

关闭模块的深链没有工时导航且发出零次工时请求。只读成员看到其他作者的记录但没有改删按钮，可在同一项目创建自己的记录、迁至任务、筛自己、处理并发修改及确认删除。真实计时验证秒数更新、时钟落后的更正入口、提交前检查、条件切换和停止。另一会话在切换确认框打开后启动计时，界面显示更新并拒绝原确认，保留新计时器。撤权后刷新移除工时、合计和项目名。时钟偏差只在浏览器内模拟，旧表未来起点另由 HTTP 专项核对。

## 复跑与结果位置

从仓库根执行，使用已初始化的隔离实验室、已构建的候选二进制和可用的 Chromium。脚本先核查内部网络、专用数据库及合成基线。每次从只读基线恢复独立临时库，结束销毁。浏览器构建和测试串行，产物写入实验室私有目录。

```bash
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate113
test -x "server/target/$ASTERING_TEST_PROFILE/astering" || exit 1
tools/rewrite/lab run python3 -Bu server/crates/app/src/time_entries/interop.py
tools/rewrite/lab run python3 -Bu tools/rewrite/time_contract.py
umask 077
export A3_WEB="$(mktemp -d "$L/time-web.XXXXXXXX")"
export TIME_EVIDENCE="$(mktemp -d "$L/time-screens.XXXXXXXX")"
(cd web && flock "$L/heavy.lock" nice -n15 pnpm exec vitest run src/time src/core/events.test.ts --maxWorkers=1)
(cd web && flock "$L/heavy.lock" nice -n15 pnpm exec vite build --outDir "$A3_WEB")
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/time_contract.py --browser
```

验收日志位于 `$L/board/time-proof/`。其中 `gate113-2.log` 为 HTTP 12 组，`gate113-off-1.log` 为关闭模块 5 组，`gate113-browser-1.log` 为浏览器 8 组，`screens/` 有 14 张截图。`web-units-1.log` 为工时及事件 17 个前端单测，`web-build-2.log` 为本次浏览器使用的生产构建。Rust 输入与补丁单测记录在 `$L/gate113-test.log` 的 `time_entries::edits::tests`。
