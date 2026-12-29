# 正常停机和在途回执

2026-12-29。仅适用于 Rust 服务收到 SIGTERM 或 Ctrl+C 并获准自行退出。这里记录进程级保障和已验证的边界。线上仍运行 .81。

## 顺序和语义

1. 收到信号先通知所有调度循环停止取下一份工作，同时 Axum 停止接收新连接。已接收的请求继续处理。收到停止通知不会使正在等远端回复的 future 失效。
2. 等各轮询器自行结束。邮件发送、Bark、Webhook 在本次投递边界保存回执，Webhook 等待已领取的并发项结束。提醒、清理、历史快照等在事务或小批次边界检查停止信号。自动化停止扫描和派发。
3. HTTP 和调度入口都退出后，通过 Tokio TaskTracker 等待已应答受理的导出、自动化、对话和压缩，包括尚未创建的自动化子轮。然后结清本地邮件队列，关闭 PostgreSQL 池，等待日志和诊断通道退出。任务跟踪器不保存请求内容或输出。异常结束的轮询器会让程序返回失败。
4. 进程遭强制终止时仍遵守原有持久化协议。SMTP DATA 已交付但未得到确认时保留待核实记录，不自动重投。投递外部 Webhook 仍有第三方收到但本地未能提交确认的故障窗口，接收方需按投递标识去重。

## 隔离证据

采用临时库、独立文件目录、回环服务与一次性 TLS 端点。gate277 本机调试构建 `338fe85e86b7ef5b8d51a1eada87e24282e2ac2a277df1736b93276c2e34dd3f`，Build、Clippy（拒绝警告）、301 项单测退出 0。另列的 33 项隔离测试不算入该单测数。

| 证据名称 | 核验内容 |
| --- | --- |
| `inflight-mail274a` | 旧候选进行完 DATA 后等待确认时收到信号，立即退出。正常响应本可结清，实际留下两条记录，其中一条占用。 |
| `inflight-mail277b` | 分支一收到肯定确认，退出时只剩未领取的一封。分支二故意丢失确认，原件保持待核实。重启只发尚未开始的第二封。早期首次断言还把 SMTP 正常 QUIT 计作多发，已将独立的 QUIT 与 DATA 区分。 |
| `inflight-http277a` | 新建数据库同时启动所有轮询器，使用合成任务的临时数据库触发器把事务停住三秒。收到信号后监听端口拒绝新连接，先前请求最终收到 201。全部工作进程再启动，同一会话只读到一份任务，空闲停机也正常完成。 |
| `inflight-delivery277a` | 回环 HTTP 接收者延迟回复，投递中取消轮询，回执写入后退出。下一份同订阅投递未领取。重新启动后按顺序送出。 |
| `inflight-agent277a` | 接收完 201 后，在受控 TLS 模型尚未返回第一段内容时通知服务停机。模型完成前服务进程仍存活。重启 Rust 和退回 .81 均读到同一份完整结果且另一账号不可读，端点只收到一次推理请求。 |
| `inflight-automation277a` | 两处 SIGKILL 模拟分别保留中断和确认未知状态。第三次在实际通知 INSERT 期间发 SIGTERM，旧版与新版复用同一请求标识，只看到一次成功执行、一个已发送标志和一条通知。 |
| `inflight-queue277a`、`inflight-hook277a` | 邮件限流及队列和 Webhook 出站、撤销、捕获、事务回滚相关既有用例复跑通过。 |

```sh
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate277
for name in mail_handover http_handover agent_handover automation_restart mail_queue webhooks_queue; do
    tools/rewrite/lab run python3 -Bu "tools/rewrite/$name.py" || exit 1
done
tools/rewrite/lab run bash -eu -c '
    export ASTERING_TEST_PG="${DATABASE_URL%/candidate}/conversations"
    "$L/gate277-test-bin" fifo_retry_and_independent_delivery --ignored --nocapture
'
```

## 运维边界

- 切换前仍需暂停入口与定时触发，清点现有计划、录音、上传、外发和连接，让在途项完成。旧版、候选、回退版禁止同时写同一数据集。正常退出后再做一致性快照。
- 已在执行的模型调用可能长于预览容器的 45 秒停止宽限。预览 Compose 的停止命令不适合直接用来排空长作业。维护窗口先发正常终止信号，观察退出状态，确认没有在写或仍需人工核实的投递。不得让编排器以短超时强杀后无条件继续，或在维护中自动拉起旧进程。
- 本轮未把活跃 Android 后台录音、外部系统对已处理请求的去重、宿主突然断电等情形计为通过。无法确认外发结果时保留回执，在独立快照中核对，不强制清空队列或直接用旧备份覆盖。
