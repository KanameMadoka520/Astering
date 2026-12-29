# 外部 MCP 写入回执与进程停机

在一次性 PostgreSQL 副本中通过实际 Rust 对话 API 启动回合。回环应用只使用两个经明确绑定的内网 TLS 夹具，一个提供合成模型，另一个开具 MCP 工具目录和执行结果。用户必须先审批同一个写操作，另一个合成账户尝试审批得到 404。参与者、模型和工具都在当前隔离实验网，测试不调用真实对端。

本地 MCP 工具每收到一次 `tools/call`，先提交一条 SQLite 账本记录再等待。账本文件位于与 Astering 数据分开的临时目录。账本保留对重复调用的记录，即使参数相同也会新增一行。探针从独立只读连接证实第一条已经提交，应用仍向客户端公开同一回合与操作为运行中，并且尚无回执。完成所有当前 HTTP 请求后向被测进程发 SIGTERM，直到其监听端口拒绝新连接，再扣留约 450 毫秒。原客户端在这段时间没有占用任何 SSE 或 HTTP 请求。

对端随后选择三种传输结果。正常发送完整的 JSON-RPC 工具回执，发送回执前断开 TLS，或发送 HTTP 200 和半个响应正文后断开 TLS。应用退出后在相同数据库与文件目录重启。所有用例核对原回合 ID、操作 ID、公开回执及浏览器使用的真实 delta-v1 SSE 首帧。再次提交相同的审批和重试请求都须拒绝，复用同一 `request_id` 应只返回原回合。最后再次查独立账本与模型、MCP 事件，证实没有第二条写入或自动发起后续调用。

这项探针覆盖请求已经交给对端、回执尚未确认的边界。应用从不读取对端的合成账本，只有探针能证明操作实际生效。缺少完整回执时，记录应该保留原操作号并明确为未知，提示用户核对操作记录和目标内容。对端只返回 HTTP 200 也不足以确认外部写入。

## 与已有证据的关系

`inflight-agent277a` 暂停的是首个模型结果，本探针暂停的是审批之后已经送达并写入的 `tools/call`。原有 `mcp_stateful.py --case write-timeout` 覆盖运行期限耗尽后的未知回执，本次额外覆盖 SIGTERM 后正常确认、无确认及收到不完整响应的情况。应用放弃重复执行外部写入的行为见 [MCP 工具执行](../../server/crates/conversations/src/http/runs/worker/external.rs#L309)、[对话停机等待](../../server/crates/conversations/src/lib.rs#L235)和 [客户端恢复提示](../../web/src/conversations/recovery.ts#L25)。[在途模型验收](SHUTDOWN.md) · [既有状态化 MCP 探针](../../tools/rewrite/mcp_stateful.py)

## 实测结果

使用冻结的 `gate282` 与 `pw282s-web`。三组均在 SIGTERM 后约 30–31 毫秒停止接受新连接。在试验端暂停回执期间进程仍存活，并在释放后以 0 退出。以下时间从发出 SIGTERM 起算，仅用于展示先后顺序。

| 对端回执 | 解除暂停 | 观测到进程退出 | 重启后 API 与 SSE |
| --- | ---: | ---: | --- |
| 完整 JSON-RPC | 483 毫秒 | 600 毫秒 | 回合 `completed`、操作 `succeeded`，保留成功正文 |
| 响应头前断线 | 481 毫秒 | 545 毫秒 | 回合 `failed`、操作 `unknown`，错误码 `WRITE_UNCERTAIN` |
| HTTP 200、正文传输一半时断线 | 481 毫秒 | 595 毫秒 | 回合 `failed`、操作 `unknown`，错误码 `WRITE_UNCERTAIN` |

三组账本均只有审批的原始写入。重启、API 和 SSE 读取、重复审批、重试和按原请求号查回均未触发模型或 MCP 的新调用。重复审批与重试各返回 HTTP 409。Chromium 在 390 像素宽下显示正常成功正文。截断组在对话中显示「未收到执行确认，部分更改可能已经生效。」，并在输入区上方显示「无法确认执行结果，已禁止重试。请先核对操作记录和目标内容。」两组均无重试按钮，打开会话未提交写入请求。

三组全部通过，外层退出码为 `0`。证据保存在隔离工作日志的 `stop-mcp-gate282-b.log`、`stop-mcp-gate282-b.exit` 和 `stop-mcp-gate282-b/`，目录内有逐组 JSON、退出码、二进制和前端清单摘要、两张截图。第一轮 `stop-mcp-gate282-a` 独立通过了完整回执和响应头前断线两组。

## 复跑

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
. "$L/pw-env"
export ASTERING_TEST_PROFILE=gate282
run="$L/stop-mcp-gate282-rerun"
status=0
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
  tools/rewrite/stop_mcp.py "$run" --web "$L/pw282s-web" >"$run.log" 2>&1 || status=$?
printf '%s\n' "$status" > "$run.exit"
```

可用 `--case acknowledged`、`--case ack-lost` 或 `--case ack-truncated` 单跑。省略 `--web` 则只复验 API、SSE、停机和账本。每组分别保存 JSON 和退出码，`profile.txt` 保存 Rust 程序摘要。提供冻结的 Svelte 产物时，从正常应答与截断回执两组各保留一张 390 像素 Chromium 截图。
