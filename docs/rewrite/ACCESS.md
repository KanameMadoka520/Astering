# HTTP 入口与跨域兼容

本文对应 [HTTP 监听器](../../server/crates/app/src/listener.rs)、[浏览器来源校验](../../server/crates/app/src/cross_origin.rs)和 [MCP 入口](../../server/crates/app/src/inbound.rs)。先参阅[配置加载规则](CLI.md)和[代理来源](../../server/crates/app/src/traffic/README.md)。以下为隔离示例，不涉及现网站点。

## 选择一个监听方式

保留原来的 TCP 部署时使用 `service.interface`，默认只绑定回环。设置了 `service.unixsocket` 后，应用只创建本地 Unix 监听器，忽略 TCP 地址。反向代理继续负责 TLS，公开地址仍填写浏览器使用的完整 HTTP(S) 站点。

```yaml
service:
  publicurl: https://tasks.example.test/
  unixsocket: /run/astering/api.sock
  unixsocketmode: 0o660
  ipextractionmethod: xff
  trustedproxies: 127.0.0.1/32
```

- 使用受控的 Linux 运行目录。部署方创建无符号链接的规范路径，确保目录由服务账户控制，不允许同组或其他人写入。代理用户通过所属组获得目录遍历和套接字访问权限。若采用容器挂载，共享目录，避免单独绑定套接字文件。
- 在显式 YAML 中，相对路径根据服务根目录解析。环境变量单独使用时请写绝对路径。Linux 路径和同目录下的临时路径都要满足 Unix 套接字路径长度限制。默认权限 `0o660`，数字按十进制解析。可用 `0o600` 或十进制 `384` 限制为服务账户。拒绝所有人可写的模式。
- 绑定前先检查目标，临时套接字在同盘私有目录创建，权限就绪后原子发布。不会覆盖已经存在的监听器、普通文件或软链接。正常关闭仅在设备号、inode 和类型与启动时一致时清理。异常退出后先检查持有进程和路径，确认没有服务仍在使用再处理残留。旧端会在启动时移除原目标，回退前必须停止新端并核实目标。
- 与 .81 相同，Unix 对端使用回环地址归入请求额度。只有明确授权 `127.0.0.1/32` 且代理确实重写请求来源时才能正确区分客户。该权限覆盖所有能连接套接字的本机程序，请限制目录和所属组。
- `doctor` 不会绑定、替换或连接套接字。对目标已存在的情况，诊断按新服务无法绑定处理，即使该路径是当前运行服务创建的。切换探针请另外访问 `/health`。

## 只授权指定的浏览器应用

默认启用 CORS 响应，只匹配 `service.publicurl` 的来源。保留 .81 的显式域名和端口通配能力。旧端默认允许任意本机开发端口。迁移时需要在配置中逐个添加仍需接入的来源。建议固定端口，内部调试才使用 `:*`。

```yaml
cors:
  enable: true
  maxage: 240
  origins:
    - https://companion.example.test
    - http://127.0.0.1:4800
```

- 允许 YAML 列表，环境变量接受逗号或空格分隔的来源。按协议、主机和有效端口精确判断。禁止路径、用户信息、全局 `*` 及通配子域。请求携带凭据，只应列出有权代表站点读取账户数据的应用。默认预检不附加缓存秒数。
- 只为 API 和探针处理跨域预检，DAV 与独立订阅源保留各自的 OPTIONS、Basic 质询行为。响应按 Origin 区分，预检额外按请求方法与请求头区分。开放分页头、ETag、资源版本和重试时间等业务头。未知请求头与不受信的跨域预检返回 403。普通跨域请求不因浏览器来源而获得业务权限。
- 标准 MCP 客户端允许不携带 Origin，浏览器式请求必须满足公开站点或显式授权的来源约束。仍须提供有效的 `mcp.access` API 令牌，调用单项工具继续验证其所需权限和项目边界。关闭 CORS 后不接受额外来源。
- CORS 不扩展设备上记住、切换、清除账户的权限。即便来源在允许列表中，设备仍需具备同源证据及 `X-Astering-Account-Intent: manage`。重复或矛盾的来源标头、跨站 Cookie 请求会被拒绝。常规和语音 WS 保留同源校验，原生客户端可不附加 Origin。无需改动既有同源 Web 应用。

## 可重复验证

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/access_http.py
ASTERING_EDGE_BROWSER=1 tools/rewrite/lab run python3 -Bu tools/rewrite/access_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/mcp_http.py
```

[HTTP 脚本](../../tools/rewrite/access_http.py)使用内部隔离网络和独立临时库。验证旧端与新端的浏览器来源、设备隔离、真实 MCP 密钥、Unix 权限和回退。另一个入口由 [Playwright](../../web/tests/edge.mjs) 在 Chromium、Firefox 和 WebKit 中验证真实预检、带凭据访问、未授权来源和设备同源保护。需要 Node 与本地浏览器。测试不连接真实外部服务。
