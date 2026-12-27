# 可信来源与请求限流

适用于 Astering 3 的 HTTP 入口。业务处理、持续语音连接数和任务执行额度仍有各自的授权与容量限制。本节只涉及[请求入口](../traffic.rs)和[身份限流](../../../identity/src/throttle.rs)。

## 接入前选择来源

默认 `service.ipextractionmethod=direct`，一律使用 TCP 对端。登录会话中保存的地址和各协议使用的请求地址从同一次解析得出。旧端的 Echo 解析允许某些内网地址隐式充当代理，迁移时需要重新核对。

- 代理链请选 `xff`。将 `service.trustedproxies` 指向**实际写入转发头的代理**，以逗号分隔标准 CIDR。只信任 TCP 直接来源命中的请求，从 `X-Forwarded-For` 右向左越过已知代理，取首个未受信地址。如果整条链都是已知代理，则取最左端地址。
- 只有上游能保证无条件覆盖 `X-Real-IP` 时才使用 `realip`。仍须列明可信代理。禁止使用透传外部请求值的配置。
- 不隐式信任 Docker 网段、私网或本地回环。无可信范围、非规范网络号和覆盖全部地址的 CIDR 会导致启动失败。只列出必要的代理地址，防火墙阻止任何非代理来源接入专用端口。
- 重复头行、查找目标前遇到无效地址、超长链等情况回到 TCP 对端。IPv4 映射地址会按 IPv4 归并。无需 IP 解析的客户端协议不从请求正文、URL 或任意头指定地址。

以下仅为隔离文档网络示例。实际范围须由运营者确认，含 CDN、反向代理和容器边界。接入后请分别验证真实远端、不同客户共享出口、多层代理和服务器本机访问，核对账户的设备记录。不要让未受信的客户端自行填写最终来源。

```yaml
service:
  ipextractionmethod: xff
  trustedproxies: "192.0.2.10/32,2001:db8:1::10/128"
ratelimit:
  enabled: false
  kind: user
  period: 60
  limit: 100
  store: memory
  noauthlimit: 10
  tokenrefreshlimit: 60
  basicauthlimit: 10
```

## 每类请求如何计入

| 作用范围 | 默认限额 | 键及行为 |
| --- | ---: | --- |
| 凭据、分享认证、记住或切换账户、常规 WS 升级 | 每分钟 10 次 | 同一来源 IP 共享 `noauthlimit`，v1/v2 不能各自再使用一份 |
| 刷新会话、OAuth 授权与交换 | 每分钟 60 次 | 独立的 `tokenrefreshlimit`。与 .81 相比授权申请也受此保护 |
| CalDAV 和 Atom 的 Basic 认证 | 每个自然分钟 10 次 | 有用户名及密码格式的请求才预占，失败保留，成功归还，正常的空凭据挑战不收费 |
| 语音 WS 握手 | 每个自然分钟 10 次 | 与凭据额度数值相同、计数独立。建立连接前预占，首包鉴权及录音槽位检查通过后，转为每账户每分钟 60 次连接预算。没有初始帧、令牌失效或并发超额会保留预占。音频帧、字幕和工具调用不会重复消耗握手预算 |
| API 全局限额 | 默认关闭 | 开启后 `limit` 次，每个窗口 `period` 秒。新请求消耗一次，SSE 不按事件另计费。v1 资源转交 v2 不重复计费。静态资源和独立 `/health` 不参与 |

默认只启用前四类保护。各项数值必须是正整数。`kind=user` 时已校验、未撤销的登录及已迁移 API 令牌按真实持有人合并，分享以独立访客身份计入，其他请求按 IP 计算。旧式 API 令牌在首次成功升级到现行摘要前由 IP 额度保护。限流判定不会触发旧摘要升级，也不替代路由鉴权。选择 `kind=ip` 始终使用 IP。开启全局限额时需评估多人共用出口、前端并行获取数据和移动端重连造成的峰值，避免把低流量默认数值直接用于团队部署。

超过预算时返回 HTTP 429、`Retry-After` 和 `X-RateLimit-Limit`、`X-RateLimit-Remaining`、`X-RateLimit-Reset`。重试时间是相对秒数，重置字段是 Unix 秒。具体接口的头优先于全局头。已升级语音通道会返回 `rate_limited` 并结束，调用方不应立即循环重连。

## 跨进程计量

- 默认 `memory` 以单调时钟管理当前进程的窗口，最多 65,536 个存活键，分批释放旧键。容量或存储异常返回 503。进程重启后本地计数清空。多进程部署请选择 `ratelimit.store=redis`，显式设置 `redis.enabled=true`、`redis.host`、`redis.db` 和 `redis.password.file`。旧配置的 `ratelimit.store=keyvalue` 会解析 `keyvalue.type`。该兼容别名不会打开任意应用缓存。
- Redis 仅使用受控内网 TCP。需要私有逻辑库、认证、访问隔离，禁止外网开放。当前不接 TLS、集群或哨兵。建议由独立 Redis 实例提供过期键空间，监控容量和重启。清空键、强制淘汰或主从数据损失都会放宽既有预算，不能将计量作为唯一安全控制。
- 各实例须使用相同部署密钥、Redis 地址、数据库编号和额度配置。键前缀为 `astering:limits:v1:`，标识由 HMAC 生成，不包含明文账户、地址、令牌、路径或音频。新旧 Redis 格式互不读取，切换前冷却至少一个最长计费窗口，停止旧入口，避免预算重置叠加。
- [原子操作](../../../identity/src/throttle/window.lua)使用 Redis 时间，按原窗口到期，延迟归还不能减少新窗口。脚本缓存丢失可重建。任何可能已经写入的异常都不会重放扣款，连接不可用时拒绝请求，不降级到新本地额度。连接恢复后按原有共享记录继续。
- `doctor` 默认只检查该部分的配置。`doctor --probe-services` 和 HTTP 启动还会执行一条带 1 秒过期时间的独立原子探针，检查登录、选库、脚本和写权限，失败时拒绝启动。探针凭据不进入输出。
- 登录额度共享不等于所有防护都已分布式。多实例使用 TOTP 时还要按[身份迁移说明](../../../../../docs/rewrite/IDENTITY.md)启用数据库重放保护。按账户密码再验证和发信冷却仍有进程内状态。

## 隔离复验

仅在已有内部合成网络中运行。需要 Node 24、Python requests、Docker、Redis 7.4.12 测试镜像及独立旧版样本库。脚本仅启动随机回环端口、一份临时数据库、旧版容器和隔离 Redis。语音测试使用没有模型配置的合成用户，无外部请求。

```sh
cd server
cargo test --locked -p astering-identity --lib throttle
cargo test --locked -p astering --lib traffic
cd ..
tools/rewrite/lab run python3 -Bu tools/rewrite/traffic_http.py
```
