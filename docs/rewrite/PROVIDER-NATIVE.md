# 外部服务接口的独立进程验证

## 本次结论 · 2026-12-28

在 gate123 上完整运行 witness124，158 组均通过。基线的 369 项 SDK 中，标准程序直接返回成功 362 项。另有 7 项由独立进程链接同一版非测试 Rust 应用库，使用本机协议替身完成成功路径。该进程既没有参与正式构建，也没有给标准程序新增切换上游的开关。下文 gate115 的限制描述保留为最初对照。

| 接口 | 成功路径与可观察结果 | 异常与范围 |
|---|---|---|
| 023、046、061、062 | 标准服务经限定的 TLS 连接完成模型目录、连接测试、转录与整理。保留原始文字、核对调用顺序与原设置 | 错误账户、目标、证书、撤销共享及未登录访问 |
| 117 | 标准服务完成 Planka 私有导入，五个项目、归档栏、两条评论、封面及重启回读 | 临时会话注销、重复提交、证书与重定向 |
| 065、066、067、167 | 应用库与本机图库服务返回原图、缩略图、检索与设置背景。核对媒体字节、ETag 及 304，标准服务与 .81 独立回读 | 匿名 401、无权 403、过期条件 412、无效内容 502、上游繁忙 503 |
| 115、122、125 | 应用库分别与三个本机协议端点交互，标准服务与 .81 读回三个项目、四张任务卡及完成状态 | 错误账户先提交不消耗原授权，同一授权两次并发提交仅一次成功。另验已消费授权、异常翻页、他人不可读 |

上游均不使用真实账户或付费请求。这里验收的是 HTTP 行为、权限、错误路径和数据落盘。第三方真实账号、人机授权界面、线上速率和供应商策略仍应在有相应凭据时分别复核。SDK 覆盖不能替代前端、移动设备、全量迁移或持续运行验收。

### 可复核依据

标准程序 SHA-256 为 `feebb5f0c3271f84fde616ecb7ba4fb2d918b84d6fd32bdd639881957775fb3e`，独立宿主为 `f00fb3f149201993b1e6d7d7f0538ae62b431ff56989b8c53c96e3e19ed910ce`。原始 `index.csv` 仍单列标准程序的 362 项成功结果。离线报告读取两类证据，核对宿主、适配器、测试脚本和最初的 369 项身份列。只有指定的 7 项同时记录 200、401 时才接收该类结果。异常路径的现场配置与真实平台表现不作外推。

在已完成配置的隔离工作区、保留 witness124 目录及同版本测试代码时执行下列命令。复测时使用新目录，不覆盖已封存记录。

```bash
python3 -B tools/rewrite/verify_records.py witness124 --extended --identity --records --access \
  --profiles --lifecycle --retirement --files --notifications --handshake --filters --compass \
  --public --group content --group workspace --group assistant --group work-items --group imports \
  --group modules --group models --group planka --group providers
python3 -B tools/rewrite/witness_report.py witness124 --reviewed
```

严格核对 97 组中的 4,154 条必需观测，逐项复核相应代码及断言。离线索引在 1366、390、320 宽度测试分类、检索、逐条详情和无横向溢出。首轮 witness123 在功能开关断言与只读矩阵遇到新增的打卡并发保护字段，修正两者的预期后重新跑完全部 158 组。

相关程序见 [固定服务的连接接口](../../server/crates/app/src/connectors.rs)、[独立宿主](../../server/crates/app/examples/contract_host.rs)、[替身](../../tools/rewrite/providers/catalogue_peer.py) 与 [数据库复核](../../tools/rewrite/provider_contract.py)。私网部署的范围及关闭方式见[出站说明](EGRESS.md)。

## 初始对照 · gate115

2026-12-28 在隔离实验室运行原始 gate115 应用二进制，向 12 个依赖外部服务的 SDK 入口发起真实 HTTP 请求。普通应用按现行网络策略拒绝本机模型、语音和 Planka 服务。图库与另外三种迁移使用固定的服务商地址。**本轮新增 12 项拒绝边界证据，新增上游成功路径为 0 项。** [原有独立协议回归](COMPATIBILITY.md) 继续提供合成响应、成功转换及持久化证据。这两类结果分别保留。

## 为什么普通应用不能接入本地替身

- [模型目录](../../server/crates/agent-runtime/src/discovery.rs)、[模型请求](../../server/crates/agent-runtime/src/transport.rs)、[音频上传](../../server/crates/agent-runtime/src/speech.rs)、[实时语音](../../server/crates/agent-runtime/src/speech/socket.rs) 和 [Planka](../../server/crates/app/src/imports/sources/planka/client.rs) 共用受限出站通道。HTTPS 和 WSS 连接前校验解析得到的全部地址并固定解析结果。任一地址属于回环、私网或文档保留段即拒绝，系统代理与自动重定向也已禁用。保存连接设置只验证输入结构，实际调用还会执行出站校验。
- [出站配置](EGRESS.md) 仅允许给特定 MCP 连接或 OpenID 身份提供商单独绑定私网上游。这两种配置都不适用于模型、语音、图库或数据迁移。[启动检查](../../server/crates/app/src/config/policy.rs) 拒绝全局放开非公网地址。
- [图库](../../server/crates/app/src/drive/unsplash/source.rs) 固定 API、图片和浏览通知来源，配置项仅启用功能和设置应用凭据。[云导入](../../server/crates/app/src/imports/cloud.rs) 固定数据源地址，[授权实现](../../server/crates/app/src/imports/cloud/auth.rs) 固定授权及令牌交换地址。调整同站回调不能改变上游。

因此前五项仍需符合现行出站条件的真实可访问上游才能证明成功。其余七项还需固定供应商提供有效授权及数据。本轮未访问任何此类服务。没有更改名称解析、证书、路由、代理、二进制或网络策略。

## 真实请求结果

所有路径都在 `/api/v2` 下。两名用户由本轮新注册。首次重启时仅指定第一人为合成部署管理员，以行使产品已有的模型共享和撤销能力。第二人保持普通用户。使用程序生成的无声 WAV 和临时随机标记，未使用真实录音、账户或服务商凭据。

| SDK | 接口 | 身份、输入与结果 |
| --- | --- | --- |
| 023 | POST `/ai/cleanup` | 已选模型返回 400 和 `ai_provider_unavailable`，选项已变化返回 409，匿名 401。 |
| 046 | POST `/ai/models` | 已保存连接、带临时密钥的草稿、变更地址后沿用已保存密钥均为 422，匿名 401。 |
| 061 | POST `/ai/test` | 对话、带音频的上传测试和 WSS 握手探测均为 422。另一账户使用原连接编号得到 404。 |
| 062 | POST `/ai/transcribe` | 文件和实时协议均为 400。自身连接返回 `ai_provider_unavailable`，未授权的他人连接返回 `ai_connection_unavailable`。授权期间只向接收人展示共享编号，撤销后连接列表移除入口，原编号重新返回连接不可用。 |
| 117 | POST `/migration/planka/migrate` | 合成令牌和用户名密码两种登录均为 400/14204，HTTP 地址为 400/14203，匿名 401。已有其他导入时为 412/14005。无迁移任务写入。 |
| 115、122、125 | POST `/migration/{provider}/migrate` | Microsoft To Do、Todoist、Trello 的跨用户、跨来源、重启和重放状态均为 400/14019。有效状态遇到已有任务返回 412/14005。 |
| 065、066、067 | GET `/backgrounds/unsplash/images/{image}`、其 `/thumb` 及 `/backgrounds/unsplash/search` | 匿名 401。登录后以无效图片编号或页码请求得到 422，未发起图片或搜索下载。 |
| 167 | PUT `/projects/{project}/backgrounds/unsplash` | 固定提交无效图片编号。无项目权限为 403，所有者持有陈旧条件为 412，所有者正常请求进入图片编号校验后为 422。 |

### 副作用与权限

- 服务地址使用同一隔离环境中已绑定并在监听的回环端口。端口保留到服务进程退出，随后检查待接入队列为空。测试能够区分连接前拒绝和连接建立后的协议失败。未为自有监听器签发或信任证书。
- 应用重启前由三个 `/auth` 接口签发独立状态。仅解析返回的 URL，绝不访问授权页。在临时库内为第一人插入一条活跃的 CSV 导入记录，确认只有该用户能读到它。每种来源再次签发状态，由另一人和错误来源尝试后，原用户与正确来源仍能抵达忙碌检查。该次请求已消费状态，紧接着重放被拒绝。已有导入使服务在令牌交换前停止。没有启动真实迁移，也没有通过模拟授权结果伪造任务。
- 业务请求前后比较项目、任务、评论、附件、笔记、文件、个人存储、图库、迁移及模型授权表的记录数和行版本总和。额外检查导入占用记录未被改写，结束后只移除本次合成记录。模型诊断前后核对设置回读及模型文件内容，响应头和正文不含本轮提交的密钥、测试文本或音频。共享能力通过产品接口发放和撤销。

## 复跑与证据

[启动脚本](../../tools/rewrite/provider_native.py) 仅从实验室 `reference` 读取合成基线。只读复用[隔离容器工具](../../tools/rewrite/rehearsal/sandbox.py)，以本机缓存的 PostgreSQL 18.7 和 Python 3.12 镜像内容编号启动，缺镜像时终止，禁止拉取。数据库使用 `--network=none`，客户端只与本次数据库共享网络空间。[HTTP 驱动](../../tools/rewrite/providers/probe.py) 启动前确认唯一接口为回环。应用和数据库都只监听回环，不映射宿主端口。只读挂载普通应用二进制、驱动脚本和现生成的合成密钥文件。测试目录、凭据和会话位于临时内存文件系统，完成后销毁。

在仓库根执行，要求本地隔离实验室已初始化，应用构建已完成，并具备单独启动临时容器的权限。与隔离恢复实验相同，脚本核查本机无交换分区、可用内存至少 3 GiB，且 `/dev/shm` 位于内存文件系统。

```bash
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate115
test "$(cat "$L/gate115-build.exit")" = 0 && test -x server/target/gate115/astering || exit 1
umask 077
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/provider_native.py
```

应用二进制的 SHA-256 为 `dd16ac828d1f829367a71a06a024e8f22b7514645b10bbafa091bb79563b8be8`。脚本只读匹配 [SDK 目录](PARITY.csv) 的请求方法与静态路径模板，汇总为独立的 `BOUNDARY` 记录。原有观测器和通过条件不变。

本轮日志位于 `$L/board/provider-native/`。第一次准备合成用户时遇到缺省关闭注册的 404，随后仅在准备进程启用注册，业务验证阶段重新关闭。`gate115-2.log` 记录首次完整回归。`gate115-3.log` 和 `gate115-3.exit` 记录最终版本，含 12 条按真实响应汇总的模板记录、文件核对、三次启动和容器清理后的成功退出。

格式整理后另用 gate116 复测。普通二进制 `provider116c` 的 12 项边界、隔离监听和数据库核对均通过。配套测试二进制以 `prov116` 完成 16 个 SDK 调用的协议替身回归，其中包含 12 个仍待普通进程成功见证的方法。两组返回码均为 0，测试二进制的结果单列。

## 更新　gate118 的模型和语音文件

按 [私网模型绑定](EGRESS.md) 使用实际运行的 Rust 服务和仅含合成内容的 TLS 上游。此轮在 `mod118` 观察到 023 返回 200、400、401、409，046 返回 200、401、422、502，061 返回 200、401、404，062 返回 200、400、401、409。已核对工具测试只返回合成项目，音频只上传静音样本，私网主机名不进共享回执，撤销后不返回在途转录。上述证据独立于 witness116，通过下一次组合验收后更新 [接口表](PARITY.csv)。

## 更新　gate119 的 Planka 导入

[自管来源](EGRESS.md#部署自管的-planka) 的独立测试 `private_planka119` 返回 0。匿名、其他用户、错误绑定、证书颁发者不符、重定向和并发重复导入均被拒绝。普通 Rust 进程从临时 TLS 服务完成 API 密钥、密码两种导入，核对五个项目、分页存档、两条评论、封面字节和其他用户不可读取。密码方式的两次临时会话均收到退出请求。撤掉该站点配置后重启，项目与文件可独立读回。测试使用 Planka 协议替身，未用真实账户联网。

## 浏览器导入联测 · gate123 / pw129

执行 `tools/rewrite/lab run python3 -B tools/rewrite/import_ui.py pw129 import-ui-<新目录> <引擎>`，使用经过检查的本机前端构建和临时数据库。浏览器测试同时覆盖 .81 和 Rust 普通构建的三个外部来源关闭及开启状态。独立应用库另验 Microsoft To Do、Todoist、Trello 的完整导入流程。模拟的同意页只允许三个精确目标、已知回调主机和路径。Rust 生成并消费一次性状态，校验授权码流程的挑战值。Trello 通过片段返回。回站后先清理地址，授权参数不出现在正文或站内持久化存储。核对页尚未发起写入，每次确认只提交一次。重载显示保存的状态。新启动的无上游普通服务再次核对四项任务和三个项目。

- Chromium 1366 中文在 import-ui-129b 的独立应用库和 import-ui-129c 的四组常规服务中通过。
- Firefox 320 英文在 import-ui-129e 完整通过。
- WebKit 390 中文在 import-ui-129d 通过四组常规服务，模拟服务返回 302 时 Playwright 未能完成重定向。改用只含定向导航的模拟同意页，import-ui-129f 的三种授权均完成。首次装载器误选了只读对比测试使用的临时库名称，独立宿主拒绝启动。改为专用实验库名称后重跑，未放宽宿主限制。

## 2026-12-28 · 档案与服务入口

- [来源目录](../../web/src/transfer/Migrate.svelte) 按实际启用的导入项分为「从文件导入」和「连接其他服务」，空分组不呈现。卡片保留真实链接，支持浏览器打开新标签和当前页内跳转。每种格式有对应图标。返回来源列表和返回设置的按钮分别位于二级页和一级页。
- [导出页](EXPORT-CHECKS.md) 和导入页共用矢量纸张与入站、出站标记，小屏收窄插画，保留来源名称和导航。用户选择减弱动画时没有入场移动。旧 ZIP 的格式名用于说明导入兼容性。
- `import-ui-132-chromium`、`import-ui-132-firefox`、`import-ui-132-webkit` 在 1366、320、390 像素分别完成 `rust-on`、`rust-off`、`roundtrip`，退出码均为 0。三条授权链逐项确认，重载不重发，独立应用重启后仍有三个项目、四项任务及预期完成状态。该组继续使用上文的隔离提供商。新版目录独立构建和类型检查见[个人数据导出](EXPORT-CHECKS.md)。
