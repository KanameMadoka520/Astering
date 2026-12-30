# 站点邮件设置与负载采样

对应 SDK 234～237。账户与用量监管见 [站点账户](../collaboration/README.md)。这四个接口与实例付费管理面板的授权互相独立。

## 权限与迁移边界

| 路径 | 权限 | 用途 |
| --- | --- | --- |
| `GET /system/settings-access` | 有效真人会话 | 返回当前人是否可以读写 SMTP |
| `GET /system/mail-settings` | 站点配置管理员 | 只返回允许展示的字段、密码是否存在和版本号 |
| `POST /system/mail-settings` | 站点配置管理员 | 校验版本和表单后原子保存，成功为 201。版本不符为 409 |
| `POST /system/mail-settings/test` | 站点配置管理员 | 用指定的已保存版本发送固定内容测试邮件。204 表示中继确认接收，客户端需自行查收。 |
| `GET /system/status` | 有效真人会话 | 服务器与应用汇总数据，不含用户路径、会话或其他用户内容 |

`ASTERING_SETTINGS_ADMIN_IDS` 以逗号分隔账户 ID。只有该变量不存在时才读取历史变量 `TCYMC_SETTINGS_ADMIN_IDS`。显式空值表示无人获授权。配置管理员与 `ASTERING_SUPERADMIN_IDS`、数据库中的 `is_admin` 是各自独立的权限。机器人、分享链接、API Key 不可使用。所有响应在应用层禁止缓存。不要给浏览器发送原密码、服务密钥、密文、磁盘路径或挂载配置。

优先读取文件目录下的 `.tcymc-smtp.enc`。迁移与回退需**一起**保存和恢复原文件、权限、服务密钥以及下列环境配置。旧版与新版不可同时修改文件。无保存记录时从 `ASTERING_MAILER_*` 读取，兼容 `VIKUNJA_MAILER_*`。支持 `ENABLED`、`HOST`、`PORT`、`USERNAME`、`PASSWORD`、`FROMEMAIL`、`AUTHTYPE`、`FORCESSL`、`SKIPTLSVERIFY`。保存时清空密码要求显式勾选，留空保留现值。已有密码时更改用户名或主机需重新输入密码或明确清空。启用身份认证时必须同时提供用户名与密码。

沿用 .81 密文、字段名、随机数和密钥派生格式。每次保存使用独立随机数，文件权限为 0600。同目录进程通过文件锁和版本号串行保存，落盘后原子换名和同步目录。拒绝符号链接、多重硬链接、截断、超长、解密失败与已观察到的版本倒退。若服务密钥与文件不匹配，启动失败。进程已经加载文件后，删除文件不会静默切换为免邮件直接注册。**合法回退要先停写并停止所有相关进程**，再恢复一致备份并重启。首次启动前需独立核对现场文件清单，缺少整个文件时无法与从未配置区分。

身份模块根据当前保存的邮件启用状态决定是否要求确认。配置修改后的新请求在各进程重新读取，已经开始处理的请求仍可能沿用原判断。设置 `ASTERING_JOBS_MAIL=1` 后启用账户邮件投递，默认关闭。当需要邮件却没有可用队列时，确认注册会中止并回滚。保存成功只表示配置持久化成功，不能据此判定可投递。

SMTP 验证依赖运行环境的 CA 证书库。镜像从固定版本的 [Alpine CA bundle](https://pkgs.alpinelinux.org/package/v3.24/main/x86_64/ca-certificates-bundle) 复制公开信任根。使用私有 CA 时，请提供包含该 CA 的可信系统证书库。`astering testmail --check` 仅检查实际保存配置的连接和认证。需要验证中继是否接收邮件时，管理员在发信设置中指定测试邮箱，再到相应收件箱查收。

## 采样与资源消耗

- 每个进程每 5 秒最多生成一份状态，合并同时请求。只有读取时采样。CPU 使用两次计数差，首次或计数器回退时为未知。一次只读数据库探测等待上限 1 秒。
- 主机指标仅取 `/run/aster-host-proc` 或旧路径 `/run/tcymc-host-proc` 下的 `stat`、`meminfo`、`loadavg`、`uptime`。部署只需逐文件只读挂载。不要将整个宿主 /proc、容器管理套接字或设备目录暴露给应用。缺失时用 null 和可用性标识表示，数据分区只采样文件目录所在分区。
- 应用指标按 cgroup v2 读取累计 CPU、配额与有效 CPU 集合、内存用量与上限。单个逻辑核心满载为 100%，多核可超过 100%。仅检测设备是否存在，不假设 GPU 利用率为 0。公开 GPU 占用率需后续独立支持。版本由 Rust 包版本提供。
- 应用存储包含本机文件目录的逻辑字节与所在 PostgreSQL 数据库总大小。后台独立采样，间隔 60 秒，最多 100 万目录项、128 层，5 秒协作式预算。跳过符号链接，拒绝越界，读取异常时不返回不完整总数。该统计与单个用户的占用及可回收空间口径不同。

## 复跑与合成数据

在仓库根执行。只使用实验室的 identity 库和内网 .81 临时容器，不需要真实邮箱或任何站点凭据。先按身份模块文档准备实验室。

```bash
export CARGO_BUILD_JOBS=2
export ASTERING_LAB_DIR="${ASTERING_LAB_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/astering3-lab}"
tools/rewrite/lab status
(cd server && flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 cargo build --locked -p astering)
(cd server && flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 cargo test --locked -p astering --lib system::)
(cd server && flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 cargo clippy --locked -p astering --no-deps --all-targets -- -D warnings)
tools/rewrite/lab run python3 -Bu server/crates/app/src/system/interop.py
```

- `interop.py` 在两个临时工作目录间只拷贝本次生成的合成密文。验证双向回读、角色隔离、并发版本、旧密钥拒绝、链接和密文破损、跨进程注册策略和主机不可用时的汇总结构。
- 单元测试用合成内核计数、旧挂载回退、配额、计数器回退、文件循环和超时验证统计。真实主机加载、GPU 标定、迁移副本、部署挂载与故障恢复演练待完成。

## 账户邮件

事务内预留内存队列位置，提交后投递。账户队列容量由 `mailer.queuelength` 设置，默认 100，上限 4096。邮箱变更会同时通知原地址与新地址，必须一次预留两封。为避免持有数据库锁等待，旧版的 0 或 1 均按最少两封处理。满载时需要投递的申请会返回 503 并撤销事务，不写入未能排队的新令牌。每封邮件最多处理 30 秒。

`mailer.queuetimeout` 是 SMTP 连接的空闲秒数，默认 30，最大 3600。0 表示发送后立即关闭。进程关闭时最多等待该时长再加 10 秒。复用之前先重新读取管理员设置，配置和版本相同时再以两秒为限检查 NOOP。失效连接仅可在发送新信件之前重连。收到 DATA 后响应丢失时不重发。该复用仅作用于账户通知，定时提醒与协作通知仍走独立的持久化队列，CLI 测试邮件只用单次连接。

自动模式的 465 端口使用隐式 TLS，其他端口要求 STARTTLS。仅为无用户名和无认证的 127.0.0.1 回环邮件收集器保留明文连接。服务端日志不记录地址、验证码和原始 SMTP 响应。

`tools/rewrite/lab run python3 -B tools/rewrite/mail_http.py` 在独立数据库和回环收集器验证真实发件人和收件人、未知邮箱、重置令牌仅生效一次、旧会话失效和变更告知。验证三种在线导入的授权链接和跨账户拒绝，未访问外部授权端点。

用 `tools/rewrite/lab run python3 -Bu tools/rewrite/mail_queue.py` 在回环中继复测复用、限额和断线。尚未测试外部中继、证书轮换和认证失败。此队列不跨进程重启持久化，最终确认丢失时不自动重发。受控投递、协作通知及恢复演练仍是切换前的检查项。
