# 阿罗娜在看板上改任务

[浏览器操作](../../web/tests/assistant-board.mjs)以 1366×820 和 390×844 先后进入同一个测试看板，选用逐项审核模板，发送改名要求。只在[测试二进制内部](../../server/crates/app/src/assistant/tests/domain/browser.rs)注入固定的模型回复。普通服务未开放替换模型、签发凭据或改变验证的测试路由。

- 使用新建的合成用户、一次性 PostgreSQL 模式和临时文件目录。每次测试只绑定 127.0.0.1:13789。登录、模型连接设置、流式事件、操作发现、权限校验、审批、变更通知、页面更新和任务保存均走应用实现。
- 预定的工具顺序为 `get_task`、`find_tools`、`invoke_tool(update_task)`，审批后提供分段文本。要求只有四次模型请求。回复使用的服务是本地测试替身，不能据此推导真实服务商的推理准确率、响应时间和计费。
- 审批前保留原标题，审批后网页必须显示新标题。保留原栏目 DOM 节点，页面主框架只加载一次。最小化后从看板再次检查该卡可见，同时用任务和所属项目双重条件从数据库回读新标题。手机模拟切换以桌面最后一次已保存的标题为起点。
- 只在单项目、单任务、完整前值、工具参数与预定后值完全匹配且仅含标题和任务号时，默认收起技术字段。原始数据仍可展开。转移、附加字段、批量更新、外部操作和无法确认的操作保留更详尽的核对流程。编辑原始参数后必须重新预览。

## 在隔离库重放

需具有 `tools/rewrite/lab` 实验室及已初始化的独立 conversations 数据库，Chromium、ffmpeg、Node 与 GNU timeout 可用。使用预先构建的候选前端，避免测试过程中替换资源。先在仓库根执行 `(cd web && pnpm build)`，再运行以下命令。

```bash
export A3_WEB="$PWD/web/dist"
export WALK_OUTPUT="$(mktemp -d)"
tools/rewrite/lab run bash -eu -c '
    export ASTERING_TEST_PG="${DATABASE_URL%/candidate}/conversations"
    cd server
    cargo test --locked -j1 -p astering --lib assistant_board_journey -- --ignored --nocapture
'
```

`WALK_OUTPUT` 只用于合成用例截图与无声 WebM。不要指向用户文件目录。批量执行领域层测试且没有浏览器环境时，应单独运行上述用例，其他领域测试可用 `--skip assistant_board_journey` 与其分开。不能将略过的项目记为通过。
