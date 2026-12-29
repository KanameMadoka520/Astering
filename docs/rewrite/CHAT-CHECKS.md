# 会话控制与附件互通 / Conversation control and media

## 顺序与边界

[普通构建验收](../../tools/rewrite/chat_contract.py)使用独立合成数据库与文件目录，旧版和新版先后写入并交叉读取。

- SDK-027、030、037、055 核对空值、重复值、范围和编码。GET 取首项，空分页按默认值，显式零无效，未指定导出格式时默认 ZIP。会话可按范围筛选，自动化列表不由于同名的未使用参数改变权限。预览工具能力时未知参数新端返回 422，避免拼错参数后显示高于原预期的可用工具。旧端忽略这些拼写。
- SDK-028–034、036、038、040、041、045 核对不同用户访问、事件流、过期回执、非法修改、原图上传、重复上传、删除与下载。对比附件的权限、字节与缓存标识。脱离会话或删除后旧条件请求不能以 304 恢复访问。所有者仍可使用网盘原件。JSON、ZIP 检查导出格式和可见范围，检查压缩包路径与文件字节。
- [普通模型拒绝测试](../../tools/rewrite/agent_lifecycle.py)覆盖 SDK-035、039、042、043、044、056。临时用户使用未在监听的本地测试地址，未调整任何出站策略。检查断流后的失败记录、停止、重试、幂等请求、过期决策、账户隔离、数据库业务数量和重启后回执。没有向真实模型提供数据。
- 插话在模型失败前到达应获 201，在结束后到达应获 409。witness106 两端的文字请求都先结束，缺少 201。保留文字用例，增加三份仓库图像作为输入，逐份核对上传 SHA-256。要求本轮至少有一次进行中的新插话，跨代重放同一请求必须仍为 201 且仅一条，改变内容则为 409。两端都检查已结束的轮次不接收新请求。

## 复验

配置隔离实验库、指定构建后运行以下命令。

```sh
tools/rewrite/lab run python3 -B tools/rewrite/chat_contract.py
tools/rewrite/lab run python3 -B tools/rewrite/agent_lifecycle.py
```

2026-12-28，gate108 的 chat108-108、added108、steer108 通过。conv108 中 62 个会话测试全部通过，包括必须显式执行的隔离测试。早期 conv106 发现错误工具模块预览曾被当作默认值，已经修复。补充检查见[请求形状](AGENT-SHAPES.md)、[会话持久化](CONVERSATIONS.md)和[对话性能](CONVERSATION-SCALE.md)。

A real HTTP exchange with the original build verifies private history, export bytes and steering receipts. Refused provider requests exercise the actual failure path. The successful upstream model calls covered separately by isolated fixtures do not certify a live provider.

## 单独运行需要配套服务的用例

`gate344` 的 Rust 工作区常规运行通过 405 项，另外 48 项需要专用测试服务。按名称核对单独运行结果，其中 22 项领域操作及模型协议用例写入 `domain-gate344.log`，18 项持久化、账号和会话用例写入 `extra344.log`，2 项副本操作写入 `labextra344.log`。断开请求、Pebble 本地签发、图片浏览、看板与笔记、完整对话的结果分别在 `conncancel344`、`cert344`、`extra344-photo`、`extra344-board-notes` 和 `extra344-full4` 的日志及退出码。计数为 1、1、1、2、1，其中签发脚本重复执行的 3 项常规测试不重复计数。所有组退出码均为 0。使用临时 PostgreSQL 副本、内部网络及本地服务替身。

对话 Chromium 联测覆盖 1440、390 像素中文及 320、430 像素英文。旧脚本仍假设点击新对话会提交创建、删除场景后保留写权限、切换服务地址会无条件继承密钥。更新断言，检查未发送草稿无写入、选中场景删除后退回仅聊天、切换地址后停用和重新授权。手工恢复的失败文本允许在当前浏览器标签页找回，清除后刷新不重发。沿实际移动菜单往返日历并检查未读、选择语音来源、语音跳转第十个看板栏、插话、审批、停止和压缩都有明确断言。拒绝不合法的插话请求预期为 HTTP 400。

### 可复算的独立测试清单

```bash
python3 -B tools/rewrite/ignored_matrix_test.py
python3 -B tools/rewrite/ignored_matrix.py "$L"/{gate344-test,domain-gate344,extra344,labextra344,conncancel344,cert344,extra344-photo,extra344-board-notes,extra344-full4}.log
```

`L` 为本机实验日志目录。按工作区测试名列出需要单跑的项目，并要求各专项退出码为 0、测试结果完整、成功数和实际名称数吻合。重复成功不会抵消缺测。证据只导出组名、用例名和日志的 SHA-256。脚本无法单凭输出推断服务、二进制和前端资源是否来自同一提交，使用前仍应按构建清单核实输入。
