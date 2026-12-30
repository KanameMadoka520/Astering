# 旧版出站配置、内网 MCP 和身份提供商

## 切换前

`astering --config /srv/isolated/site.yml doctor` 会先检查配置。默认不连接身份、模型和消息服务，也不会发送邮件。遇到下面的阻断项，请先确认相应服务已经迁移或确实可以停用。不能仅为了通过检查而删除安全边界。

| .81 设置 | 新服务的行为 | 仍需处理 |
|---|---|---|
| `webhooks.proxyurl`、`webhooks.proxypassword` 及 `outgoingrequests` 下的同名键 | 只允许空值。不会自动改成直连 | 使用代理的部署仍需等效的出站策略。不能直接切换 |
| 两处 `allownonroutableips` | 只允许关闭。内网 MCP 和 OpenID 可以分别绑定一个上游 | 其他私网集成仍需逐个设计和验证 |
| `sentry.enabled`、`sentry.frontendenabled` | 独立开关和 HTTPS DSN，缺省关闭。只允许固定的路由和错误分类，密钥仅后端持有 | [私有错误上报](TELEMETRY.md)不含原始异常栈、离线补发和未登录浏览器事件。依赖这些信息的部署需要复核 |
| `autotls.enabled` | 默认关闭。启用时仅为站点域名签发并续期 | 见 [独立 HTTPS](AUTOTLS.md)。已有代理管理 HTTPS 时应保持关闭 |
| `plugins.enabled` | 只允许关闭。允许保留 `native` 和 `yaegi` 类型及目录名，不会加载目录 | Go 插件、脚本和相关 API 需单独迁移 |
| `database.path` | 明确使用 PostgreSQL 时不打开该路径。服务不会自动创建空的文件库 | SQLite 数据需要离线转换并核对记录 |
| `database.tls` | MySQL 专用。只接受空值或关闭 | PostgreSQL 按 [sslmode 与证书](ENROLLMENT.md) 配置 |
| `service.testingtoken` | 拒绝通过 YAML 加载，不提供测试身份 | 不应进入生产配置 |

[旧配置](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/config/config.go)会把弃用的 Webhook 代理与私网选项提升至整个共享 HTTP 客户端，且[共享客户端](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/utils/httpclient.go)还会读取系统代理环境。在候选服务中，模型、MCP 和受保护资源的 HTTP 传输使用显式客户端，不继承系统 `HTTP_PROXY`、`HTTPS_PROXY` 等。仅依赖环境代理的部署需在运维层另外核对出口，不能将 `doctor` 成功视为代理可用的证明。诊断不打印 URL、DSN、凭据或私网目标。

## 请求时限

`outgoingrequests.timeoutseconds` 为整数秒，默认 30。使用 1 至 3600 秒可以收紧单次远端请求的等待时间。0 不附加更低的全局上限。各业务始终保留自己的时限。

- 云端导入和附件下载单次最多 30 秒，Planka 注销最多 8 秒。DNS 解析与下载内容读取各自有限制。重定向需单独检查。
- Gravatar 获取和重编码最多 5 秒。Unsplash 资源最多 10 秒，浏览记录最多 4 秒。OpenID 发现与凭据请求最多 12 秒。站点管理、邀请和工时由本机模块配置决定，不发起许可查询。
- 保持 .81 的独立控制。Webhook 使用 `webhooks.timeoutseconds`，Bark 单次最多 10 秒。模型流、MCP、语音、对象存储与账号邮件按各自的协议和运行时限制执行，不以此值拉长或截断长连接。

## 定向访问一个内网服务

适用于服务拥有有效 HTTPS 证书、需要将一个账号的特定 MCP 连接直接指向内网地址的情况。默认无绑定。普通公网 HTTPS 服务沿用原有连接设置，不需要增加此选项。此功能限出站 MCP，不改变本站被外部访问的权限。

1. 由使用者打开个人模型设置中的 MCP，输入目标 HTTPS 地址，选择 Streamable HTTP。可先停用连接并保存。再次打开“配置与测试”，展开“私网授权信息”。只将账号编号、连接编号及地址交给管理员。不传服务密钥。
2. 管理员核对授权关系、服务端点、IP、端口与证书。使用独立服务域名。内网地址必须是单个 RFC 1918 IPv4，目标域名仍用于 TLS 验证。不能用 IP 作为 URL 主机名，不能使用通配、地址段、查询参数、凭据、片段、重复斜线、编码路径或目录跳转。请使用规范化地址，默认 HTTPS 端口省略 `:443`。
3. 在受信部署环境中设置变量 `ASTERING_MCP_PRIVATE_UPSTREAM`，值为一份 JSON 对象。该变量不进入项目、用户备份、旧 YAML 或客户端。以下仅为虚构示例。

```json
{
  "user_id": 42,
  "connection_id": "623b30fc-60d3-44cd-8692-a293513450a7",
  "url": "https://billing.example.test:8443/api/agent/mcp.php",
  "address": "10.12.34.56"
}
```

   省略 `ca_pem` 时按内置的 WebPKI 公共根验证证书。使用私有证书颁发机构时，可在上面的对象中增加 `ca_pem` 字符串，值为单份 PEM 编码的受信根证书。使用 JSON 序列化工具处理换行，不能填写私钥、证书路径或一组证书。整条配置最多 16 KiB，证书字段最多 12 KiB。根证书的来源和指纹需由管理员单独核对，不应接受普通用户提交的根证书。

   配置后，只有这条绑定使用此根证书，并且不再接受公共根。客户端仍会验证域名和证书有效期，服务端需提供必要的中间证书。其他 MCP、模型、共享连接与整机证书库不变。证书到期或轮换时请先在隔离环境测试新的信任链，再逐一替换所有实例并重启。不要通过停用 TLS 验证来排查。

4. 在隔离环境运行 `doctor`，重新启动所有实例，再由本人填好密钥并测试工具目录。模型共享不共享此连接。实例配置不会自动打开个人 MCP、会话选择、工具读写或无人审核权限。Wallos 预设仍然核对已知网址和工具名，不能仅凭选择预设信任另一台服务器。
5. 紧急停用时由账号持有者关闭连接，等待运行中的请求结束。管理员撤销时先停用旧连接，再移除环境值并重启所有进程。移除绑定后正常的公网 DNS 解析会恢复，应先核对地址，防止把内网专用凭据发送给同名公网服务。迁移、恢复或切换数据库后应重新核对账号和连接编号。

[绑定规则](../../server/crates/agent-runtime/src/mcp/private.rs)将目标主机在 MCP 通道内保留给唯一的账号、连接、完整地址和 Streamable HTTP。其他账号、不同路径或端口、旧 SSE 动态端点均拒绝，不能退回公网上的同名服务。绑定后的请求保留原始 HTTPS 名称，固定 IP，不跟随重定向，不使用系统代理，不自动重放工具调用。[调用守卫](../../server/crates/conversations/src/http/mcp.rs)在每次调用前复核会话和连接修订。该绑定不为其他模型、下载器或 Webhook 建立私网权限。

## 内网 OpenID

只有身份提供商位于内网时才需要以下绑定。先完成[提供商声明](IDENTITY.md#openid-connect)，核对公开的回调地址、提供商代号和完整发行方标识。所有实例同时部署 `ASTERING_AUTH_OPENID_PRIVATE_UPSTREAM`，该环境变量接受以下结构的 JSON 对象，示例中根证书需要另行提供。认证源未启用时不会连接。生产环境应显式设置该提供商的 `requireavailability`，并确认浏览器本身能解析和访问授权、退出登录页面。

```json
{
  "provider": "directory",
  "issuer": "https://signin.example.invalid/tenant",
  "address": "10.5.0.24",
  "ca_pem": "<独立核对的单份 PEM 根证书>",
  "jwks_path": "/tenant/jwks",
  "token_path": "/tenant/token",
  "userinfo_path": "/tenant/userinfo",
  "avatar_prefix": "/tenant/avatars/"
}
```

[授权边界](../../server/crates/app/src/openid/private.rs)包括一个提供商代号、准确的发行方标识、端口、单个 RFC 1918 IPv4 和上述服务端路径。网络连接验证原始域名与单独配置的根证书，不依赖外部 DNS，不使用代理或重定向。发现文档只能位于发行方地址后追加的 `/.well-known/openid-configuration`。密钥集和令牌交换路径必须一致，UserInfo 路径按对端实际声明提供或省略。服务端请求不得携带 URL 查询参数、认证信息或转义路径。发现文档中的额外源不能扩大私网权限。其他提供商不能复用该域名。整个对象最多 24 KiB，其中证书最多 12 KiB。

头像同步默认关闭。如果明确启用 `ASTERING_AUTH_OPENID_SYNC_AVATAR=true`，内网绑定还需单独指定 `avatar_prefix` 才能读取头像。它限定一个专用目录，以斜线结尾，不得覆盖前述端点，只允许下一级的单个文件。不会携带访问令牌和登录 Cookie。不同账号有权上传图片时，不得把内部资料库用作该目录。公网上的额外头像源需事先由部署者核实并在提供商声明中逐个允许。

应先在隔离环境运行服务并核对健康状态，再用无特权的合成用户完成登录、退出、团队移除和再次登录。证书或固定地址轮换需在所有实例同步进行。撤回授权时应先停用该提供商，停止进程，再移除私网绑定，避免同名域名被当作普通公网服务。

## 隔离验证

在内部合成环境执行下列命令。使用临时数据库、独立的内部 Docker 网络和临时签发的测试证书，不调用真实 MCP、第三方模型或代理。私有 TLS 测试需本地已有 `python:3.12.16-slim-bookworm`。它核对同主机授权、私有根与域名校验、禁止重定向、原始 SNI 与 Host、分页工具目录、撤权和密钥脱敏。运行时单测另覆盖地址与端口、协议、失效守卫和公网分支。附加浏览器实测可在 `private_mcp.py` 后指定实验室前端构建名。真实部署切换前还需核验内网路由、受信 TLS 证书及对端的实际授权。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/policy_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/private_mcp.py
tools/rewrite/lab run python3 -Bu tools/rewrite/private_mcp_tls.py
tools/rewrite/lab run python3 -Bu tools/rewrite/oidc_tls.py
tools/rewrite/lab run python3 -Bu tools/rewrite/oidc_legacy.py
cd server
cargo test --locked -p astering-agent-runtime --lib mcp::
```

## 账号专用的内网模型与文件语音识别

公网模型沿用默认出站检查。运营者自建兼容服务时，可在受保护的部署配置中提供 `ASTERING_MODEL_PRIVATE_UPSTREAMS`，重启生效。缺省没有内网绑定。配置含 1 至 32 项，最多 64 KiB，示例仅展示格式。

```json
[
  {
    "user_id": 42,
    "connection_id": "station",
    "base_url": "https://models.example.invalid/v1",
    "protocol": "openai-chat",
    "address": "10.30.0.4"
  },
  {
    "user_id": 42,
    "connection_id": "dictation",
    "base_url": "https://models.example.invalid/v1",
    "protocol": "openai-transcription",
    "address": "10.30.0.4",
    "allow_shared": true
  }
]
```

- 使用用户数字编号及该用户已保存的连接 ID。精确匹配协议、规范 HTTPS 基址和端口。基础地址不带末尾斜杠、凭据、查询或片段。只允许一个 RFC1918 IPv4 固定地址。账号和连接编号组合不能重复。信任私有 CA 时可增加只含一张 PEM 证书的 `ca_pem`，仅供这一客户端使用。依然核验证书、域名和 SNI。私钥、模型凭据不属于此处。
- 模型协议支持 `openai-chat`、`openai-responses`、`anthropic`，文件语音支持 `openai-transcription`、`openai-audio`、`mimo-asr`、`sensevoice`。实时语音单独按下述规则绑定。没有通用出站代理。模型目录仅允许已存 HTTP 连接的同协议同址请求。原生搜索不得将私有模型密钥转送至其他路径。注册的模型主机不会在身份、协议或地址不匹配时转用公网解析。
- 一个私网绑定默认仅限所有者。显式允许 `allow_shared` 后，还需在站内逐个授权。共享界面不展示私网主机名、密钥和真实请求端点。修改策略关闭共享后，历史授权对接收人不可用，所有者可撤销。恢复共享开关前应核对历史授权。撤销时无法召回已发给服务商的内容，尚未交付的识别结果将再做权限校验。
- [本机替身](../../tools/rewrite/private_models.py) 随实验签发临时证书，使用隔离容器检查主机、身份、路径、上传、流式工具测试和计费前的权限。gate118 的 `private-models118b`、`mod118` 均退出 0。SDK-023、046、061、062 各有未修改的独立 HTTP 应用成功路径。公网供应商可用性需按实际部署验证。

### 部署自管的 Planka

默认不提供私网访问。部署者可在 `ASTERING_PLANKA_PRIVATE_UPSTREAM` 设置单个账户可用的迁移来源，例如下面的合成配置。

```json
{"user_id":42,"api_url":"https://planka.example.invalid:8443/archive/api","address":"10.12.3.4"}
```

- `api_url` 须为以 `/api` 结尾的规范 HTTPS 地址。真实用户填写完全相同的地址。端口或路径不符、其他账户借用此主机，均在建立连接前被拒绝。固定目标为 RFC1918 IPv4。可选的 `ca_pem` 仅容纳一张该客户端独占的信任证书。密钥和密码通过原有导入表单提交。
- 只有迁移器生成的登录、退出、用户、项目、看板、存档、评论和附件路径可用。私网请求不跟随重定向。密码登录临时会话分别用于凭证检查和实际作业，使用后请求注销。令牌方式不注销用户已有的会话。已完成的项目、评论和附件独立保存，读取时无需保留该环境变量。
- [应用验证](../../tools/rewrite/private_planka.py)和[协议替身](../../tools/rewrite/providers/planka_peer.py)使用仅在隔离环境签发的临时证书。部署之前应核对真实 Planka 版本、目录结构和本地存储容量。需要重定向到对象存储的私有实例不在此选项的范围内。

## 共享模型在网页中的可用范围

在“模型与语音”中直接选择语言模型、语音识别或 MCP。语音页只放语音识别默认项，语言页管理对话、转录整理和语气。链接 `/user/settings/ai?tab=transcription` 可直接定位。笔记录音配置空缺时也会进入此页。切换与返回使用同一份导航历史。设置页与录音页[共用授权查询](../../web/src/core/liveSpeech.ts)，按当前账号实际从笔记接口取得的连接及采样率标记“连续听写”。列表暂时无法读取时可主动重试，不会把请求失败误报成不支持。离开未保存的连接编辑器前要求确认，编辑期间没有向本地存储写出密钥。

在 `gate123`、`pw126` 和本机临时 TLS 服务上运行了[两账户隔离脚本](../../tools/rewrite/private_models_ui.py)及[浏览器操作](../../web/tests/private-models.mjs)。`pmod126a` 中 Chromium 1366、390、320，WebKit 390 和 Firefox 320 五组均退出 0。涵盖英文和中文、窄屏首屏、返回键取消放弃后保留连接与 MCP 草稿、刷新语音页、加载共享默认值、长期授权及仅剩撤销权限时的界面。Firefox 英文 320 的早期测试 `pmod125a` 发现操作按钮仅有 61% 进入视口，缩短窄屏添加按钮的标签后保持原无障碍名称，再测要求整个共享操作按键可见。

实际授予的是一个文件识别连接。接收者只获得不透明编号，不能读取提供者的私有文本连接、模型入口或密钥。每组仅一次合成音频到达本地替身。关闭该路由的共享许可并重启后，已有使用者无法再选用或调用，提供者仍能撤销旧授权。私有在线调用能力以运维设置为准。未向公开模型计费服务发送请求。

## 自建实时识别通道

私有实时识别默认关闭。仅部署人员可通过 `ASTERING_MODEL_PRIVATE_UPSTREAMS` 给已经保存的连接做精确绑定。使用同一份用户编号、连接编号、协议、HTTPS 基址、私网 IPv4 和共享设置。实时通道额外要求显式提供单张 `ca_pem`，不得填入私钥。填写 HTTPS 基址，服务在连接时转为 WSS，既有公网 WSS 连接无需修改。没有在本机生产配置上启用这项选择。

| 协议 | 仅允许使用的识别路径 |
| --- | --- |
| `openai-realtime` | `/realtime?intent=transcription` |
| `qwen-asr-realtime` | `/api-ws/v1/realtime`，查询项 model 为编码后的已存模型名 |
| `dashscope-asr` | `/api-ws/v1/inference` |

路径相对于已绑定基址，同一完整后缀只使用一次。会先核对授权人、连接、完整地址和协议，再连固定地址。TLS 用原主机名验证，单独信任指定的证书根。HTTP 与实时识别是不同的传输类型，实时绑定没有通用模型目录或任意路径读写能力。模型名可手填。无法验证时不会改走公共 DNS、系统代理、其他证书或另一个通道。共享还需 `allow_shared` 与站内有效的接收者授权，模型服务只收到服务器转交的识别数据。

### 重放本地识别测试

用 `tools/rewrite/private_realtime.py` 和 `tools/rewrite/providers/recognizer_peer.py` 运行。测试环境采用一个内网临时机、合成 PCM、临时证书与随机访问令牌。浏览器侧的 WebSocket 客户端由测试程序模拟，服务端使用实际编译的 Rust 程序。测试专用依赖放在实验目录，运行时离线验散列并直接导入纯 Python 包，服务和发行包没有此依赖。

```sh
python3 -m pip download --only-binary=:all: --platform any --implementation py --abi none --no-deps --dest "$ASTERING_LAB_DIR" websockets==15.0.1
ASTERING_TEST_PROFILE=gate186 tools/rewrite/lab run python3 -Bu tools/rewrite/private_realtime.py
```

gate186 的构建、Clippy 与五个库测试退出 0，290 通过、33 忽略。运行日志 `wss186a` 验证了合成上游的文件、笔记写入和授权撤销。`wss186b` 暴露夹具未处理 Qwen 实时端的服务端切句，修正后分别验证了文件的显式提交和流式的服务端切句。`wss186c` 捕获同一共享撤权在最终分段到达与周期授权复核两条路径的错误标识差异。`wss186d` 按原标识分别断言，验证三次语音指令只开一次上游连接，私有根与域名不符时没有 HTTP 升级、拒绝及断流不重放，重新共享后旧编号无效。已撤权的分段既未落库也未改变笔记正文。上述覆盖服务和应用对接，不评估真实识别准确率、计费或互联网延迟。

### 实时转录中途失去共享许可

`gate187` 的 `wss187a.exit=0` 跑完隔离服务的 11 组。新建连接时仍可明确报告所选连接不可用。连接就绪后，定时复核先发现撤权或转录结果抵达时才发现撤权，这两条路径统一终止并报告 `authentication`。前者在服务发送临时字幕后停止，后者特意放行迟到的最终字幕，笔记正文和分段都不变。重新共享后只接受新授权标识。这里验证的是临时签发的 TLS 证书和隔离服务的完整线路，未调用商用语音接口。
