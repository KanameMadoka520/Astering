# 独立 HTTPS 与证书续期

当前站点的反向代理已负责域名和 HTTPS。沿用这种部署时，维持默认的 `autotls.enabled=false`，候选服务不会注册账户、申请证书、监听 80 端口或创建证书缓存。这里记录的是没有外部 TLS 终结器的旧版部署可使用的能力。未改动现网配置。

## 启用前

- 确认操作者有权代表站点接受证书服务条款。沿用 .81 的自动同意行为。只有服务启动且需要签发时才向 Let's Encrypt 的正式目录申请，发送站点域名与注册联系邮箱。没有通配、多个主机名、DNS 验证或从请求头推断域名的逻辑。
- `service.publicurl` 必须为带有合格 DNS 名称的 HTTPS 地址，`autotls.email` 是有效的 ASCII 邮箱。配置 `autotls.renewbefore` 时支持 Go 时长语法，默认 720h，非正值使用默认值，提前量最多是证书有效期的一半。三项自动签发配置也接受 ASTERING 和 VIKUNJA 环境变量前缀，详见[配置表](CONFIG.csv)。
- 服务绑定 TCP，不能同时设置 `service.unixsocket`。HTTPS 服务端口不能是 80。外部 443 必须映射到 HTTPS 服务监听口。相同监听 IP 的 80 如果可用会单独接受 HTTP-01 验证，其他同域 GET 与 HEAD 按配置的 HTTPS 源和原路径跳转，保留显式非默认端口。其他域名和方法不会转发给应用。若无法绑定该端口，只尝试 TLS-ALPN-01。域名验证原理见 [Let's Encrypt](https://letsencrypt.org/docs/challenge-types/)。
- 文件根目录需提前创建，避免软链接、路径回退及组或其他用户可写。不得位于公开静态目录中。`.certs` 和私有子目录必须仅服务用户可访问，不能对外开放或做成公开网盘。相同缓存只允许一个签发者，使用目录独占锁。对象存储部署仍需要持久的本机私有目录。
- 先运行 `astering --config /srv/isolated/site.yml doctor` 检查配置。这一步不创目录、不绑定端口、不验证域名归属，也不验证 ACME 服务可用性。启动时另检查文件权限和锁。

## 行为和回滚

[证书模块](../../server/crates/certificates/src/lib.rs) 使用 [instant-acme](https://docs.rs/instant-acme/0.8.6/instant_acme/) 与 rustls。普通 TLS 连接要求 SNI 与配置匹配，按域名、信任链、时间、私钥匹配结果装载证书。只在挑战期间为仅协商 `acme-tls/1` 的客户端提供 [RFC 8737](https://datatracker.ietf.org/doc/html/rfc8737) 域名验证材料，该连接无法进入 HTTP 路由。最多同时等待 128 个 TLS 握手和 64 个明文验证请求，各有 10 秒超时。

- 签发上限 180 秒，失败从 60 秒退避到最长 1 小时。有明文验证端口时交替尝试两种验证方式。续期期间继续使用原有未过期证书，证书不可用时拒绝普通握手，不切换为明文应用。
- 以私有权限原子落盘并同步文件和所在目录。新缓存位于 `files.basepath` 下的 `.certs/astering-v3/<域名>/`，包括 `account.json` 和 `current.pem`。二者均含秘密。只接受当前用户拥有的独立小型普通文件。备份时单独加密和限制权限。
- 缺少有效新证书时只读尝试原始 `.certs/<域名>` 和 `.certs/<域名>+rsa`。不改写旧缓存，不复用旧账户密钥。回滚到 .81 前检查旧证书剩余有效期与签发限额，不能假设旧版会读取新的缓存。
- 测试使用临时本地信任根。上线前对实际入口核查 TLS 配置、端口映射、证书到期和请求转发。代理部署无需为此打开自动签发。

## 本机复验

在工作区根目录执行。使用 [Pebble](https://github.com/letsencrypt/pebble) 测试签发服务，脚本只在回环地址绑定 24182–24185，临时证书和原始日志随测试删除。公共签发服务不参与。

```bash
GOBIN="$L/issuer" go install github.com/letsencrypt/pebble/v2/cmd/pebble@v2.10.3
ASTERING_TEST_PEBBLE="$L/issuer/pebble" tools/rewrite/auto_tls
tools/rewrite/lab run python3 -B tools/rewrite/policy_http.py
```

[复验脚本](../../tools/rewrite/auto_tls) 要求授权不复用、至少一次 HTTP-01 且共两次验证成功。第二次只提供 TLS-ALPN-01。检查账户重用、HTTP 跳转、错误 SNI、慢连接、缓存文件替换、原版文件布局和签发端点离线时重启。

2026-12-27 本机记录。首次回环试验发现通用证书加载器拒绝专用的关键 ACME 扩展。改成独立的挑战材料和签名器后，`issuer/origin` 通过 3 项常规测试和 1 项带签发服务的测试。最后一次签发后将文件移入 .81 布局，关闭可用签发端点，重启服务并通过受信 TLS 客户端读回探针。显式 HTTPS 端口跳转、域名不符和文件独占也已验证。冻结构建 gate57 的 `tls-57-policy_http`、`tls-57-config_http`、`tls-57-traffic_http` 均通过。签发试验使用本机测试域名和测试程序，未验证公网签发、真实到期日轮转或生产网络。
