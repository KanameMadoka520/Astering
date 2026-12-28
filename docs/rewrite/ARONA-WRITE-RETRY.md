# 工具写入完成后的模型重试

对应旧版 `frontend/tests/e2e/onboarding/assistant-chat.spec.ts:668`。旧例预置一段失败回合及成功工具记录，脚本处理重试响应。3.0 用真实浏览器、Rust、PostgreSQL 和私网隔离 TLS 模型，从真实的待审核写入开始。

1. 在指定项目和列中提议新建一个任务。审核前确认列为空。批准后读到实际任务及原操作的核验回执。模型下一轮停在进行中，窄屏执行记录同时显示已成功的 `create_task` 和仍在进行的请求。
2. 隔离模型在下一轮返回 HTTP 503。服务端把原回合标为可继续，保留已经完成的任务。重新加载同一会话后，仍能阅读已保存的回执并点击重试。
3. 隔离模型收到原工具回执和相同任务编号后返回分段回复。浏览器可以查看执行状态、编辑新草稿。结束时同一回合只保留一条经过核验的写入，真实项目仍只有一个原任务。浏览器仅提交一次原消息，之后发送的是批准和重试。新草稿未发送，原回合和请求编号未改变。

合成模型仅支持指定的测试项目、任务创建及回复。同源浏览器未拦截或替换应用接口。此例是已有核验写入后的下一模型请求收到 503。尚未确认的写入中断属于另一情形。各阶段核对窄屏无横向溢出，后续回复以正常服务端事件流显示。

## 证据和复跑

- `$L/arona-write-retry-live2.{log,exit}`（Chromium 触屏 390）和 `$L/arona-write-retry-live3.{log,exit}`（WebKit 触屏 320）均退出 0。首轮 `live1` 的隔离模型把服务端补充消息计作额外用户消息，返回 400；`live2` 分开核对原输入和工具回执，两者均恰好一次。
- 截图包括批准后仍在执行、重载后的失败回执、重试中保留的另一个未发草稿。

使用 gate196、候选静态构建 `pw213` 与正式套件 `write-retry`。`ENGINE=chromium` 使用模拟触屏 390 像素，`ENGINE=webkit` 使用模拟触屏 320 像素。

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate196
source "$ASTERING_LAB_DIR/pw-env"
export A3_WEB="$ASTERING_LAB_DIR/pw213-web"
export ARONA_EVIDENCE="$ASTERING_LAB_DIR/arona-write-retry-recheck" ENGINE=chromium
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py write-retry
```
