# 运行日志与 Prometheus

这两类输出按站点生效。系统用量面板和管理员审计沿用各自的授权与保存策略。开启指标不会授予任何管理权限，也不会读取个人文件或对话内容。

## 日志

- `log.enabled` 默认开启。关掉后不启动日志写入线程。启动或命令执行失败仍通过标准错误输出固定的操作提示，保留非零退出码。
- `log.format` 接受 `text` 和每行一条 JSON 的 `structured`。`log.level` 默认 `INFO`，支持 `DEBUG`、`INFO`、`NOTICE`、`WARNING`、`WARN`、`ERROR`、`CRITICAL` 和 `OFF`。各通道未指定级别时继承总级别。
- 日志目标可以是 `stdout`、`stderr`、`file` 或 `off`。命令行子命令的控制台日志固定走标准错误，防止进入备份文件或 JSON 结果。文件目标在 `log.path` 下按通道名追加，例如 `http.log`。不跟随路径内的符号链接，不接受硬链接、多余的组或其他用户权限。相对路径从显式配置文件的根目录解析，建议使用单独的私有目录。
- 单进程使用 1024 条有界队列，输出目标慢时允许丢弃诊断日志，以免影响 HTTP 和后台作业。关停时最多等一秒排空。常驻服务建议交给容器的日志驱动做限额轮转。选择文件目标时需自行管理磁盘保留期限，重命名日志后要重新启动写入进程。
- `log.enabled` 不关闭管理员审计。审计记录使用单独的持久化路径、许可和保留期限。

| 通道 | 默认目标 | 单独的日志级别 | 内容 |
|---|---|---|---|
| `log.standard` | `stdout` | `log.level` | 应用事件、就绪提示、启动诊断 |
| `log.http` | `stdout` | `log.httplevel` | 方法、路由模板、状态码、到响应头就绪的耗时 |
| `log.database` | `off` | `log.databaselevel` | SQLx 查询耗时、返回和影响行数。普通查询为 DEBUG |
| `log.mail` | `off` | `log.maillevel` | 邮件投递过程中的应用事件 |
| `log.events` | `off` | `log.eventslevel` | 通知、实时事件、Webhook、Bark |

日志订阅器忽略应用事件的所有动态字段和第三方日志。事件名来自编译期静态元数据，没有专用名称时由代码模块与行号定位。仅 SQLx 查询允许三个数值字段。HTTP 直接取得框架注册的路由模板，未匹配路径为 `unmatched`，未知方法为 `OTHER`。不写出 SQL 文本、上传参数、URL 实际参数、查询串、IP、账户编号、请求头、用户代理或文件内容。日志仍可透露操作种类与繁忙程度，应限制访问。HTTP 耗时不包括串流内容完全传输的时间。

## 指标入口

默认关闭。开启时必须设置独立采集凭据，缺少任一字段则拒绝启动。只允许在 HTTPS 反代后或受保护的本机采集网络内使用。HTTP Basic 验证成功只允许读取聚合指标，浏览器会话、分享令牌与其他 API 密钥不能代替采集凭据。失败的 Basic 尝试受到 `ratelimit.basicauthlimit` 保护。

```yaml
metrics:
  enabled: true
  username: collector
  password:
    file: private/prometheus-password
  pprof: false
```

- 地址仍为 `GET /api/v1/metrics`。返回 Prometheus 文本格式和 `private, no-store`。保留 .81 六项 `vikunja_*_count`，任务剔除软删除记录。表数量由一次 SQL 查询取得，并发刷新合并，缓存 30 秒。查询失败返回 503 并冷却 5 秒，避免过载时持续重试。
- `vikunja_active_users` 与 `vikunja_active_link_shares` 分别统计过去 30 秒内通过该进程验证的账户和链接。仅在请求范围内观察验证结果，无额外鉴权查询。进程最多暂存 65536 个不同主体，满载时可能低估。多个实例中的同一账户可能重复出现，不应将实例间数值相加解释为唯一人数。
- `go_sql_max_open_connections`、`go_sql_open_connections`、`go_sql_in_use_connections`、`go_sql_idle_connections` 保持 .81 的 PostgreSQL 标签。实际值来自 SQLx 业务池，不含独立 LISTEN 等连接。未提供 Go 运行时计数、Go 连接关闭与等待累计指标。显式开启 `metrics.pprof` 会启动失败，Rust 服务不开放 Go 进程调试路径。
- `astering_http_responses_total` 仅按 HTTP 状态码大类分组。`astering_log_dropped_total` 表示队列满或写入失败时丢弃的诊断记录。这两个计数随进程重启清零。指标内容没有用户或资源标签。

## 隔离复测

在隔离实验室中编译候选服务后，运行下列命令。脚本新建随机数据库，用旧镜像核对指标名及标签，随后验证候选进程的默认关闭、凭据、不正确的配置、限速、统计与私有日志。测试不读现网设置或凭据。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/telemetry_http.py
```
