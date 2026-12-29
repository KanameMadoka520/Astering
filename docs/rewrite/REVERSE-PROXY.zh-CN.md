# 用 Nginx 为自托管 Astering 提供 HTTPS

将 Nginx 和 Astering 放在同一主机。Astering 的 HTTP 服务仅监听回环，Nginx 在站点域名上终止 TLS。保持前端、REST API 和 WebSocket 位于同一 HTTPS 源。发行包安装和初始迁移见[部署手册](OPERATOR-GUIDE.zh-CN.md)。

## 配置服务和 Nginx

在 Astering 的服务环境中设置以下选项。将 `aster.example.test` 换为站点的实际域名，保留 `ASTERING_SERVICE_PUBLICURL` 的末尾斜杠。

```bash
ASTERING_SERVICE_INTERFACE=127.0.0.1:13458
ASTERING_SERVICE_PUBLICURL=https://aster.example.test/
ASTERING_SERVICE_IPEXTRACTIONMETHOD=xff
ASTERING_SERVICE_TRUSTEDPROXIES=127.0.0.1/32
```

若 Nginx 使用单独网络命名空间，使用应用可见的固定反代地址替换信任范围，并限制应用端口仅接受该反代的流量。使用[示例 Nginx 配置](REVERSE-PROXY.nginx.conf)，替换 `server_name` 和证书链、私钥路径。按实际上传大小和 multipart 开销调整 `client_max_body_size`。在 Nginx 中检查放置位置属于 `http` 上下文，运行 `nginx -t` 后平滑加载配置。

- 示例反代完整请求路径。Astering 提供首页和历史深链回退，并保留 API 与缺失资产的错误响应。
- 反代覆盖客户端发来的 `X-Forwarded-For`，只向同一主机上的应用传递 Nginx 观察到的地址。若部署有多层代理，需要按实际入口重新检查信任链。
- `Upgrade` 和 `Connection` 允许 `/api/v2/ws` 升级。关闭响应缓冲让聊天事件流逐段送达，`proxy_read_timeout` 是两次读取之间的最大间隔。
- 保留 Astering 设置的 `Cache-Control`、`Vary`、`Last-Modified` 和 `Content-Encoding`。指纹资产允许长缓存，HTML 需要重新验证，`/web-version.json` 禁止存储。示例关闭反代缓存，保持登录、私有资源和写请求的授权边界。

## 验收

先从站点客户端检查 HTTPS 的 `/ready`、`/web-version.json` 和 `/`。使用普通用户登录后，创建一个合成测试项目和任务，用完整任务地址打开新页面。用无授权的账号核对私有任务接口拒绝读取。若模块启用，在另一窗口打开工时页后通过正常界面开启计时，确认窗口通过 WSS 更新。在已配置且有明确使用授权的模型连接上确认阿罗娜在回答完成前可显示流式文字。

本机复跑使用已核验的 `dist297a` 发行包、宿主机已安装的 Nginx、PostgreSQL 18.7 镜像和 Chromium。新建内部 Docker 网络，Nginx 只在其网络命名空间的回环监听，模型连接到一次性的本地 TLS 替身。curl 和 Playwright 的 Node 进程各用本次实验 CA，Chromium 仅在本次进程固定临时证书公钥。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/installed_proxy.py reverse-proxy306z
```

每次更换证据编号。测试结束后回收容器、网络、代理进程、临时证书和密钥。发行目标的实际域名、正式证书和多层入口须在其环境中验收。

## 本机实测

2026-12-29 的 `reverse-proxy306c` 使用 `12e4d2296bfe1dcdd8dbdf24b50ed9028bff9acf` 发行包和 Nginx `1.26.3`，外层命令与场内检查均退出 `0`。

| 操作 | 结果 |
| --- | --- |
| TLS 与静态入口 | 默认信任拒绝临时证书，传入本次 CA 后通过。首页和深链返回包内 HTML，首页要求重新验证，版本文件为 `no-store`。哈希脚本的 identity、gzip、Brotli 字节逐一匹配发行包，按修改时间协商返回 `304`。缺失资产、压缩旁路路径和缺失 API 返回 `404` |
| 登录、权限和写入 | Chromium 真登录返回 `200`，匿名和另一普通账户访问私有任务分别返回 `401`、`403`。项目、任务和工时三次界面写入均返回 `201`。注入的转发地址未进入数据库会话记录 |
| WSS | `/api/v2/ws` 返回 `101` 并完成应用认证。界面开启计时后，第二窗口实际收到 `timer.created`，保留原页面并更新视图 |
| SSE | 阿罗娜的 Rust 事件流通过 HTTPS 返回 `200`，Chromium 在本地模型还未放行第二段时已收到数据并显示第一段。放行后完整回答可见，服务端记录变为 `completed` |

证据在 `$L/reverse-proxy306c/`，包括 `static.json`、`browser.json` 和四张界面截图。装置早期的 `306a` 留存了 curl 对无响应体时保留旧输出文件的误判，`306b` 留存了 Playwright 请求进程未加载实验 CA 的脱敏错误。

## 3d3c0f13d 的回归验证

在 `reverse-proxy348a` 中，隔离模型进程被测试脚本的单一网段断言挡住，尚未发起流式请求。Docker 可以为新建的内部桥接网络选择不同私有地址池。脚本现在仍要求带本轮标记、没有公开端口的独立容器，且只连接本轮内部网络。模拟模型在它的网络命名空间中使用该容器的确切地址。选择地址的测试覆盖三类 RFC 1918 私网，以及不合适的地址、边界和地址族。

同一归档在 `reverse-proxy348b` 通过。该次实际分配在 172.16.0.0/12 内，其他池用独立地址测试核对。验证内容包括 30 份语言包、TLS 证书信任、静态文件压缩及缓存、匿名与已登录访问、两个浏览器之间的计时事件、模型先后发出两段内容以及刷新后的结果。没有修改产品的模型连接规则或线上代理设置。
