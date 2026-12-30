# 阿罗娜的有状态 MCP 会话

.81 的 [MCP 运行期](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/modules/tcyai/external_mcp_runtime.go#L162) 在一次执行内按连接 ID 和修订版复用远端会话。[普通运行](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/modules/tcyai/runtime.go#L240)、[审核续跑](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/modules/tcyai/runtime.go#L674) 各自拥有会话，[运行中压缩](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/modules/tcyai/context_runtime.go#L260) 会结束当前远端会话。这个边界对依赖临时句柄的远端工具有实际影响，例如用户要求先取得一份报告的句柄，再读取同一份报告。

旧 3.0 会为发现、准备与执行分别初始化连接。gate274 的 `arona-mcp-stateful274-base1` 走真实 HTTP、真实 Rust 执行和两个隔离 TLS 上游，退出 1。一次发现和两次只读调用合计初始化并关闭五个远端会话。第二个工具抵达远端时无法读取第一个工具在该会话内保存的值。回合状态仍为已完成，三个动作均返回有效响应。

修正后，只有当前运行持有按连接 ID 和修订版索引的活动会话。工具目录和执行请求仍重新核对当前账号、连接修订、已发现的工具定义、入参、审批和授权。跨轮、审批暂停、压缩、独立子代理及重新进入会话均有独立的运行边界，远端会话 ID 只保存在活动传输内。远端会话失效后，当前执行必须重新发现才能建立新会话，直接调用旧句柄会失败。

执行结束、停止或超时时，仍授权的连接收到有时限的关闭请求。撤权或退出后，服务结束本地会话并禁止向旧连接发送关闭请求。已经提交且结果未能确认的外部写入保留 `WRITE_UNCERTAIN`，由用户确认外部状态后决定后续操作。

## 隔离复验

在隔离环境配置 `ASTERING_TEST_PROFILE=gate276` 后，经实验室工具运行 `tools/rewrite/lab run python3 -Bu tools/rewrite/mcp_stateful.py <case>`。每次使用临时合成账号数据、独立数据库和两台内部网络上的 TLS 夹具。服务端接入和会话权限使用真实 Rust，模型输出与工具数据由各自的夹具提供。仅记录操作类型、计数和状态。

| 用例 | 检查 |
|---|---|
| `normal` | 同轮取得和使用临时句柄，只初始化并关闭一次，下一轮明确选择同一连接后仍无法读取旧句柄。随后省略工具连接选择，模型尝试请求原连接时也没有任何 MCP 网络请求。 |
| `expired` | 工具服务提前结束会话，连续请求旧句柄均未在远端执行，没有自动重连。显式发起新一轮后恢复。 |
| `review` | 等待审核时关闭远端会话，另一账号审批被拒绝，原账号审批后以新会话执行一次。 |
| `revoked` | 禁用已选连接后停止当前回合，无后续工具或关闭请求；重新授权并发起新一轮后使用新会话。 |
| `model-change` | 原模型正在响应时修改模型，回合终止，仍获授权的 MCP 会话正常关闭。 |
| `logout` | 模型回包前退出，旧登录令牌和另一账号均无法访问会话，无后续工具或远端关闭请求。 |
| `stopped` | 模型尚在响应时停止，工具未执行，获授权的远端会话关闭。 |
| `timeout` | 已发出的只读请求未在时限内返回，回合达到截止时间，关闭会话且未重放。 |
| `write-timeout` | 已审批的写入抵达远端但迟迟未返回，最终记录 `WRITE_UNCERTAIN`，远端只收到一次写入。 |

首轮 gate276 的 `arona-mcp-stateful276-first-normal` 退出 0。成功读取同一会话中的值，初始化、读取和关闭各一次，并验证新一轮无法继承远端值。

`arona-mcp-stateful81-normal2` 使用独立 .81 容器，经 `normal --legacy` 退出 0。临时容器和两台夹具只接入实验室内部网络，未绑定宿主端口或配置默认路由。模型先用 `find_tools` 装载旧版工具入口，再完成两个 MCP 调用。旧版同轮只初始化一次，第二步读到有效值，新一轮持旧句柄仍失败。夹具未收到旧版的远端关闭请求。gate276 另行验证正常结束、手动停止或超时时，仍授权的连接收到关闭请求。

候选服务以 `43268384d` 的 Rust 源码为基线，叠加会话管理相关改动，`arona-gate276-build3` 退出 0。`arona-mcp-stateful276-final` 使用同一二进制通过了上表的九项验收。追加复验 `arona-mcp-stateful276-final-follow-normal` 验证省略连接后没有继承授权，`arona-mcp-stateful276-final-follow-review` 验证审批后的执行成功回执，两项均退出 0。写入超时同时核对回合错误和同一审批回执的 `unknown` 状态。

子代理工作任务被直接中止时，关闭操作仍会执行，见 `arona-gate276-unit2`。会话 crate 的 Clippy 检查见 `arona-gate276-clippy2`。两项均退出 0。

## 其他相关流程

语音控制、模板恢复和跨账号共享的既有验收仍单独计数。语音文档覆盖浏览器权限、本站转写、供应商 TLS 替身及明确的设备级测试边界。模板记录覆盖新开会话和重载后独立选择工具。跨账号设置包含共享来源读取、授权撤销后原选择失效以及保留本地未发内容。[语音控制验收](VOICE.md)、[AI 连接与模板验收](AI-CONNECTION-CASES.md)、[跨账号共享与撤销](AI-CONNECTION-FLOWS.md)
