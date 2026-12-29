# 新账户设置与 PostgreSQL 参数

## 首次创建

[入户设置](../../server/crates/identity/src/defaults.rs)在同一笔事务中应用于注册、命令行建号、管理员建号、目录与单点登录首次建号。已存在的账户保持自己的设置。修改环境配置后需重启服务，重启不会改写旧用户。下例展示如何保留私密性、按本地作息设置逾期提醒。

```yaml
defaultsettings:
  avatar_provider: initials
  avatar_file_id: 0
  email_reminders_enabled: false
  discoverable_by_name: false
  discoverable_by_email: false
  overdue_tasks_reminders_enabled: true
  overdue_tasks_reminders_time: "09:00"
  default_project_id: 0
  week_start: 1
  language: zh-CN
  timezone: Asia/Shanghai
```

- 未明确指定时，沿用 .81 初始值。周起始日为 0（周日），用户语言为空，时区跟随 `service.timezone`，其他项目如上例。已有显式语言的注册表单优先。无效的个人默认时区会回退到服务时区并告警。提醒遵循个人开关，另需配置[后台投递](../../server/crates/app/src/notifications/mail/README.md)。
- 机器人继承头像样式、语言、周起始日、时区和提醒时间。邮件提醒、逾期汇总、按姓名或邮箱被发现均关闭，不建私人项目。
- 每个真实用户都有独立的 Inbox。如果指定其他项目作为默认值，将在首轮邀请或身份提供方的团队授权后核对写权限和存档状态。未获得写权限时，个人 Inbox 仍为默认项。普通注册和本机建号不会因此加入任何其他人的项目。
- `avatar_file_id` 为 0 时不挂默认图片。指定非零值时，只允许复用已有活跃用户正在对站内登录者展示、尚未回收且仍存在的头像。不会把私人网盘原件或已丢失文件转成新头像。该设置不改变文件所有权。[Gravatar](../../server/crates/app/src/drive/README.md) 需要单独开启。开启前应告知用户，读取头像会向外部服务发送邮箱哈希值。

## PostgreSQL 服务连接

[连接设置](../../server/crates/app/src/config/database.rs)适用于应用、命令行和数据库监听。下面是带客户端证书的示例，路径相对于显式 YAML 配置的根目录。

```yaml
database:
  type: postgres
  host: pg.example.test:5432
  user: astering
  database: astering
  sslmode: verify-full
  sslrootcert: pki/ca.crt
  sslcert: pki/client.crt
  sslkey: pki/client.key
  maxopenconnections: 12
  maxidleconnections: 4
  maxconnectionlifetime: 1800000
```

- 数据库主机支持名称、IPv4、IPv6 和 Unix 目录。方括号用于给 IPv6 附加端口。端口缺省 5432。设置 `DATABASE_URL` 时优先选用 URL。显式 `database.sslmode` 必须与 URL 得到的模式一致。数据库密码及私钥文件不要写入仓库或日志。
- 远程部署建议 `verify-full`，验证证书链和服务器名称。`verify-ca` 仅验证证书链。按旧驱动约定，显式 `require` 配合 `sslrootcert` 时也校验证书链。单独的 `require` 只要求加密。配置客户端证书必须同时给出私钥。配置上述证书文件后拒绝可回落为明文的连接模式。没有 TLS 选项时，分项连接参数保留 .81 的 `disable` 默认行为，URL 模式由 SQLx 解析。`database.tls` 是旧 MySQL 专用选项。
- `maxopenconnections` 是业务连接硬上限，须为正数。多个实例分别计数。部署 0004 后，每个实例另有一个持续收取通知的 LISTEN 连接。运维命令使用独立连接。
- `maxidleconnections` 缺省 50，上限为业务连接数。0 表示归还即关闭。较小正数约在并发请求结束后 100 毫秒合并回收，慢速连接可在后续检查中收敛。只关闭已经空闲的连接。
- `maxconnectionlifetime` 以毫秒计。0 表示不按年龄轮换，默认 30 分钟。已借出的连接可完成事务再回收。

### 业务表的查找路径

默认使用 PostgreSQL 的 `public`。HTTP 服务和账号命令在建立每个新连接时设置 `search_path=public,pg_temp`，避免角色名或数据库的默认配置把查询带入其他同名表。升级前请确认应用的业务表在 `public`，并检查这个 schema 的建表权限。

通过受信的数据库连接参数显式指定 `search_path` 时，业务连接池保留该路径。用于读取或操作已经独立安装的数据前，先核实目标数据库、schema 和权限。不要把多个不同租户的命名空间列在同一个搜索路径中。

`database.schema` 仍只支持 `public`。初始化、迁移、数据库检查和修复、整库备份与恢复包含限定名称的表和函数。连接参数显式指向其他 schema 时，相关命令会停止并说明限制。请先在隔离环境把整套数据转到独立数据库的 `public` 并复核，不能只删掉搜索路径选项后继续运行命令。仅测试连通性的 `healthcheck` 不能替代这项核对。

## 隔离复验

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/defaults_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/database_http.py
```

[账户脚本](../../tools/rewrite/defaults_http.py)使用内部测试网络及独立临时库，对照 .81 和 Rust 的真实账户、机器人、个人头像和原件边界，检查已有资料保持不变。[数据库脚本](../../tools/rewrite/database_http.py)只在新建、无外网、无对外端口的临时 PostgreSQL 容器使用生成的一次性证书和虚构账户，检查旧端与新端均可用、证书拒绝行为、Unix 连接、并发上限、回收和重新获取。

数据库脚本还在同一个临时实例上执行两组验证。先让数据库默认指向空的 `other`，确认每次新建业务连接、`user list` 和 `doctor` 仍读取 `public`。再把合成数据整体移到 `selected`，分别用 `options=-csearch_path%3Dselected` 和 `options[search_path]=selected` 验证 HTTP 与账号命令读取同一用户，同时要求检查、迁移、备份、恢复和修复命令在读取或写入空的 `public` 前停止。这两组检查已在 gate46 的 PostgreSQL 15 隔离实例上通过。

### PostgreSQL 证书名和连接地址分开配置

2026-12-29，`pg-mtls330a.exit=0`。隔离专用 PostgreSQL 的临时证书同时声明了测试 IP 和 `db.fixture.invalid`。Rust `opt324` 在 `verify-full` 下由 URL 的 `hostaddr` 连接该 IP，再按 DNS 名校验证书。Web 读取同一合成账号且数据库看到客户端证书，CLI 健康检查成功。固定同一地址换用不匹配的 DNS 名、切换为不受信的 CA，或只从环境继承与配置主机不匹配的地址，都按预期拒绝。未修改服务器外部 DNS 或现网信任设置。
