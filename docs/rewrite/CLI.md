# Astering 3.0 本机运维命令核对

对照 2.7.1-aster.81 的 [pkg/cmd](https://github.com/KanameMadoka520/Astering/tree/v2.7.1-aster.81/pkg/cmd)，候选入口见 [main.rs](../../server/crates/app/src/main.rs)。以下只记录隔离测试的结果。操作生产实例前，仍须在独立备份上校验所用数据库、文件目录、密钥、权限、未完成作业和回滚路径。不能让新旧作业同时使用一套数据。

## 命令矩阵

| .81 调用 | 候选调用 | 数据边界与差异 |
| --- | --- | --- |
| 不带子命令、`web` | 保留，另有 `serve` | HTTP 启动不会自动建库或升级。按部署环境单独启用作业。 |
| `version` | 保留，另有 `-V`、`--version` | 输出 Astering 和应用版本。旧脚本不得依赖 Go runtime 行。 |
| `help`、`--help` | 支持全局帮助 | 无需数据库、服务密钥或文件目录。命令提示统一显示常用入口。 |
| 全局 `--config PATH` | 兼容白名单内的 YAML 配置 | 只读显式指定文件，不自动扫描目录。服务密钥必须固定，支持文件间接取值。 |
| `healthcheck` | 保留 | 复用 API 的 PostgreSQL 可用性探针，两秒内查询一次。依赖异常退出非零，不启动 HTTP、迁移或任何后台作业。不能据此推断反向代理、证书、文件或外部服务健康。 |
| `doctor` | 保留，增加 `--probe-services`、`--probe-storage-write` | 检查版本、系统架构、工作目录、配置、时区、密钥、文件目录、数据库结构与摘要、二步验证、邮件、LDAP、OpenID、监听方式、跨域、代理来源、限流、Redis 和文件后端。失败返回非零。见[诊断模块](../../server/crates/app/src/cli/diagnostics.rs)。 |
| `testmail ADDRESS` | 保留 | 一个收件人，一次显式投递，失败返回非零。不启动其他邮件作业。 |
| `user list [-e EMAIL]` | 保留 | 每行一个 JSON 对象，按 ID 每页 256 条。按邮箱精确查询无匹配时返回非零退出码。包含账号邮箱，输出须作为私人资料管理。 |
| `user create -u NAME -e EMAIL [-a AVATAR]` | 保留，另有 `--language TAG` | 创建普通本地用户与默认项目，遵守容量和名称校验。无需打开公开注册。省略语言时沿用站点默认值。已启用邮件时，事务提交后发送确认邮件，用户确认邮箱才能登录。请先用 `testmail` 核对投递。 |
| `user update ID [-u NAME] [-e EMAIL] [-a AVATAR]` | 保留 | 修改名址会撤销登录。目录用户的身份字段由目录管理。 |
| `user reset-password ID` | 保留 | 无 `--direct` 时要求可用的账户邮件队列。必须是可用本地账号。 |
| `user reset-password ID --direct` | 保留 | 更改密码同时作废旧重置码和登录凭据，不删除已启用的二步验证。 |
| `user change-status ID [--enable 或 --disable]` | 保留 | 无选项按 .81 切换启停。禁止两个相反选项并用。普通启停不替代邮箱激活或解除二步验证锁定。保护最后一位有效实例管理员。 |
| `user set-admin USER --admin` 或 `--no-admin` | 管理员角色 | 启用 administration 后可由部署者授予或撤回，独立于系统运维权限。用法和角色保护见[站点管理](MANAGEMENT.md)。 |
| `user delete ID` | 加 `--confirm` | 通过邮件请求账号本人确认。不会因发送请求就立刻开始物理清理。 |
| `user delete ID --now` | 加 `--confirm` | 这是不可撤销的本机维护命令。先锁定真实用户，沿用[账号清理](../../server/crates/app/src/retirement/README.md)的多人项目、文件引用、并发导入和末位管理员检查。授权测试仅使用合成账户。 |
| `migrate` | 默认 `status`，执行改用 `init` 或 `up` | 空库初始化和已有 .81 基线追加变更独立执行。禁止原地运行未经验证的跨引擎转换。 |
| `migrate list` | 保留 | 先核对 169 个基线 ID、列定义与增量摘要，再显示旧 ID、说明、已应用和待应用的增量。 |
| `migrate rollback -n ID` | 只提供 `migrate rollback-additions` | 仅回退候选扩展。未清空的队列或可重用的动态码会阻止回退。不能回退至任意 .81 之前的版本。见[迁移规则](../../server/migrations/README.md)。 |
| `dump [-p PATH] [-f NAME]` | 独立归档入口 | 由[归档模块](../../server/crates/app/src/archive.rs)核对文件与数据库。部署配置和密钥须独立保全。 |
| `restore FILE [--preserve-config]` | 要求 `--preserve-config`，增加 `--dry-run` | 仅用于隔离的空库和指定文件目录，禁止覆盖运行站点的配置。恢复演练另行验收。 |
| `repair attachment-previews [--dry-run]` | 已实测 | 旧缓存中的附件预览清理，必须与真实文件删除分开。 |
| `repair file-mime-types [--dry-run]` | 已实测 | 只填补缺失的文件 MIME。 |
| 原版未提供等效命令 | `repair import-uploads` | 离线释放经过确认的旧上传占位，将原件保留在上传者的私人网盘。 |
| `repair orphan-positions [--dry-run]` | 已实测 | 清点引用已消失任务或视图的位置行。 |
| `repair projects [--dry-run]` | 已实测 | 孤儿项目重挂与祖先闭包重建，不得放宽继承权限。 |
| `repair task-positions [--dry-run]` | 已实测 | 重复位置需保留各视图中原有任务次序。 |

## 使用边界

[用户命令](../../server/crates/app/src/cli.rs)接受 ID 或用户名，正整数优先按 ID 解析。用户名本身是数字时，请先用 `user list -e` 确认对应的 ID。显式选项既可在目标前也可在目标后，重复选项或未知选项会拒绝执行。非交互脚本应用 `--password-stdin` 接收秘密管理器输出的一行内容。终端直接执行会遮蔽密码并要求再输入一次。保留 `-p`、`--password` 仅用于旧调用，命令行参数可能暴露在进程列表中。使用这些参数会给出警告。不要将密码、链接或令牌写入历史或工作日志。

用户维护命令与在线服务复用用户锁、事务、配置和授权检查。维护期间不开启会话回收、LDAP 登录探测、OpenID 发现、实时订阅或在线请求监听。显式启用账户邮件时保留必要投递队列并在退出前等待处理。日志与诊断写到标准错误，列表结果写到标准输出。

诊断默认只连接配置的 PostgreSQL。文件目录检查用私有、排他打开的新文件，先解除目录项，再验证写入和读回，不写入已有文件。默认不访问外部身份服务或邮件中继。选择 `doctor --probe-services` 才会尝试 SMTP TCP、LDAP 服务连接、OpenID 发现、已配置的 Redis 限流探针和 S3 只读探针。SMTP TCP 成功只确认能建立连接。须通过 `testmail` 确认中继是否接受具体邮件。超时后应先核对中继记录，以免重复发送。

`astering testmail --check` 使用已保存的 SMTP 配置检查连接和认证，随后退出，不提交邮件。使用私有 CA 时，请把包含该 CA 的可信证书库提供给容器或主机。

`astering doctor --probe-storage-write` 对配置的 S3 前缀执行一次独占写入、读回和条件删除。可以与 `--probe-services` 同时使用。只选择存储写入时仍会执行默认本机检查。S3 探针仅使用随机的 `.astering-doctor-<UUID>` 对象名和随机测试内容。开启版本管理的桶需要读取并删除该对象的确切版本。`--probe-services` 单独使用时仍只进行 S3 读取探针，本地目录沿用上述检查。

S3 写入、读回和删除各有 8 秒上限，失败返回非零。`cleanup=not_created` 表示服务明确拒绝创建，`cleanup=removed` 表示已确认删除本次对象，`cleanup=unconfirmed` 表示仍需核查。根据输出中的 `key_suffix`，在配置桶的原件前缀下查看这一个确切的对象。若同时提供了 `version_id_urlencoded`，先对该值做 URL 解码，再核对对应版本。网络超时后的请求可能迟到，应确认对象和版本归属后再手工清理该单项。诊断不输出凭据、请求头、测试内容或私有文件名。

[身份接入预检](../../server/crates/app/src/cli/diagnostics/sources.rs)与数据库结构检查共用一个只读事务。它只输出活跃真人数、缺少或未配置的发行方、空白外部主体、重复外部绑定影响的账号数和团队标识冲突数。OpenID 地址按完整字符串核对，单个尾斜杠也会影响匹配。被停用的账号同样会占用外部主体，重名时只计受影响的活跃真人。这些统计可能重叠。管理员有时会停用本地登录或特定发行方，因此这些项目作为警告，原有错误仍会使检查失败。诊断不验证个人口令、不预先绑定账号，也不替用户尝试登录。

测试邮件和账号邮件均优先使用受保护的管理员 SMTP 配置，密文读取失败时拒绝投递。测试邮件不会输出正文、地址、令牌或凭据。测试邮件不要求打开定时作业。账户重置和注销邮件另需 `ASTERING_JOBS_MAIL=1`。中继接收并不等于到达收件箱。关于事务预留和 SMTP 连接复用，见[账户邮件](../../server/crates/app/src/system/README.md)。

## 部署配置

[185 项配置清单](CONFIG.csv)来自 [Go 声明](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/config/config.go)。[白名单](../../server/crates/app/src/config/keys.txt)中 46 项有读取路径，126 项依赖额外条件或语义有变化，11 项只兼容停用状态或 PostgreSQL 下的无效参数。1 项测试凭据不进入生产认证，旧许可证字段仅兼容解析。[独立 HTTPS](AUTOTLS.md) 已接入，代理和旧插件等启用状态仍未等效，详见[旧版出站配置与定向 MCP](EGRESS.md)。这些是静态映射数字，不能替代逐项行为验证。生成清单时不会读取任何实际部署配置。

只从明确选择的配置文件启动。相同文件可用于各子命令。例如，先在隔离环境执行以下检查。

```sh
astering --config /srv/isolated/site.yml doctor
astering migrate list --config /srv/isolated/site.yml
```

- [参数和路径解析](../../server/crates/app/src/config/file.rs)发生在连接数据库和初始化后台作业之前。可用 `--config=PATH` 或 `--config PATH`，一次只能指定一份。没有显式文件时继续从环境读取，不自动扫描工作目录、用户主目录或系统目录。提供无法读取的文件会立即报错。
- 相对的 `service.rootpath` 以所选文件的父目录为基准，未指定时采用该目录。仅使用环境变量时，相对根目录以进程工作目录为基准。显式配置服务根后，省略文件目录和日志目录时分别采用根下的 `files` 和 `logs`，S3 对象前缀保持原值。文件存储相对路径、审计文件和引用的密钥路径再基于根目录解析。`.81` 镜像内置的 `VIKUNJA_SERVICE_ROOTPATH` 也可能覆盖 YAML。更换启动方式时请检查最终挂载。目录不存在时诊断不会自行创建。
- 普通值由 `ASTERING_` 环境优先，其次为 `VIKUNJA_`，最后为 YAML。对同一键，显式文件引用先于普通值，优先使用环境的 `_FILE`，其次为 YAML 的 `.file`。例如 `database.password.file: keys/database`。路径支持 `$NAME` 和 `${NAME}`，不会对读取的密钥内容进行替换。禁止用文件间接定义配置根。使用 `DATABASE_URL` 会覆盖单独的 PostgreSQL 连接选项。服务密钥在首次部署和切换时都要显式提供，不能重新生成。
- [布尔兼容表](../../server/crates/app/src/config/compatibility.rs)限定 49 个旧开关，可用 Go 支持的 `1/0`、`t/f`、`T/F`、`True/False`、`TRUE/FALSE` 和原小写形式。凭据、端口、用户名、公告文本和数值不参与转换。非法的公开团队或共享成员搜索设置会阻止启动。
- 与 .81 一样，服务密钥优先使用 `service.secret`。仅当该键未设置或值为字面空字符串时回落到 `service.jwtsecret`。全空白、类型错误、无法读取或内容为空的凭据文件直接拒绝。未提供稳定密钥时拒绝生成替代密钥，以免遗留的会话和加密文件无法读取。先在隔离副本验证两代签发的令牌可以互认。
- 单份 YAML 上限 512 KiB，引用文件上限 64 KiB，要求 UTF-8 普通文件，拒绝末级符号链接。含数字的凭据应加引号。引用内容去除首尾换行，空文件报错。另请用系统权限控制配置文件、密钥和各级目录。错误信息不打印解析原文。
- [解析限制](../../server/crates/app/src/config/file/yaml.rs)采用 [serde-saphyr 的解析选项](https://docs.rs/serde-saphyr/3.2.0/serde_saphyr/options/struct.Options.html)，只启用反序列化，限定单文档、嵌套深度、节点和文本大小，拒绝别名、重复键及合并键。白名单接受已适配的旧版配置键和 3.0 专用的 `auth.ldap.ca_pem`，不会把任意 YAML 键转换成系统环境变量。未知键和未接入的设置会阻止启动。管理员 ID、启用投递或清理作业等新选项仍由部署环境独立配置。
- [LDAP 私有证书](../../server/crates/identity/tests/ldap/README.md)可以通过 `auth.ldap.ca_pem.file: trust/directory.crt` 按目录单独配置，保留主机名校验。该新增项不计入旧版 185 项。
- [OpenID 提供商](../../server/crates/app/src/config/file/providers.rs)使用按名称分组的映射，保留名称中的下划线。已知字段可以通过嵌套环境键和单独的密钥文件指定。最终仍走服务原有的地址、授权和发行者检查。
- 目前使用 PostgreSQL 的 `public` 业务 schema 和本地文件根。选择 S3 后仍需本地目录，并单独验证存量迁移。请复核[数据库连接、证书与新账户默认设置](ENROLLMENT.md)、文件后端、出站请求、[受信代理与限流](../../server/crates/app/src/traffic/README.md)、[跨域与本地套接字](ACCESS.md)、邮件队列、插件与正式授权。旧私网例外、测试认证、监控或对外日志配置不会自动放开。

## 合成环境复跑

```sh
python3 tools/rewrite/config_keys.py
tools/rewrite/lab run python3 -Bu tools/rewrite/config_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/login_config.py
tools/rewrite/lab run python3 -Bu tools/rewrite/traffic_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/access_http.py
ASTERING_EDGE_BROWSER=1 tools/rewrite/lab run python3 -Bu tools/rewrite/access_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/policy_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/private_mcp.py
tools/rewrite/lab run python3 -Bu tools/rewrite/mail_queue.py
tools/rewrite/lab run python3 -Bu tools/rewrite/gravatar_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/cli_http.py
tools/rewrite/lab run python3 -Bu tools/rewrite/doctor_storage.py
tools/rewrite/lab run python3 -Bu tools/rewrite/schema_http.py
```

[命令检查](../../tools/rewrite/cli_http.py)使用内部 Compose 网络、独立临时库、伪终端、回环 SMTP 和随机用户。覆盖旧命令目录、健康检查、权限失败、损坏配置、真实中继拒收与接收、密码不回显、数字与文本选择器、关闭模块拒绝、会话与账号邮件。前后核对数据库和文件清单，结束回收临时库。这里的中继仅为合成回环服务。

[存储预检检查](../../tools/rewrite/doctor_storage.py)用回环服务验证请求、权限拒绝以及写入、读回和清理超时。为该脚本加上 `--minio` 并用 `LAB_MINIO_IMAGE` 指定本机已有的镜像，可继续验证签名、普通桶、版本化桶和原件留存。实验只使用内部网络上的一次性桶，前后对比对象及版本清单。

[初始化与迁移检查](../../tools/rewrite/schema_http.py)另外覆盖空库、双端读写、修改后旧会话失效、末位管理员保护、回滚一致性和回退后项目权限。尚未核对生产部署配置、真实外部邮件、真实目录服务器、长时间负载。

## 归档恢复实测

本机执行 `tools/rewrite/lab run python3 -B tools/rewrite/archive_http.py` 时，测试工具独立创建三套临时数据库和文件目录。先让 .81 写入任务、笔记、录音分段和 PNG，用原版命令导出包含 68 张表的 ZIP，再用候选程序试恢复和正式恢复到新库。新版读取后写入第二组记录，迁移过的数据库和包含隐藏子目录的文件树一起导出，再次恢复。逐表比对行摘要，逐个核对序列值和使用状态，再核对文件路径与内容。只允许本地迁移账本的安装时间变化。最后回退增量迁移，用原版读取两组记录，核验无权账号仍看不到内容。

- 操作前停止所有写入和定时作业。需要单独保全服务配置、加密密钥和服务器快照。ZIP 包含私人业务数据，应在受控目录或加密卷保管。只接收来源可信、校验通过的归档。SHA-256 清单用于发现内容损坏，无法验证归档来源。
- `astering dump -p /private/backup -f site` 输出新文件 site.zip，权限 0600。省略 `-p` 时输出到服务根目录，没有指定服务根或配置文件时使用当前目录。目录必须在文件根目录外。覆盖、不支持的文件名、缺少原件、无法识别的表与部分迁移会导致失败。新版导出不包含运行配置。支持 .81 基线及完成当前全部增量迁移的 PostgreSQL 库。
- 用配置指向另一个空库和全新的绝对文件路径。先用 `astering restore /private/backup/site.zip --preserve-config --dry-run`。数据库执行后回滚，临时文件夹自动清理。正式恢复去掉 `--dry-run`。只允许在可信的已存在父目录下新建文件根目录。正式恢复先原子发布新目录，再提交新库。若断电或提交状态未知，保留该副本，先核查新库，再选择新的空目标重试。
- .81 的 ZIP 使用 JSON 数组，旧包可能含密钥，程序跳过内含配置，不会覆盖本机配置。旧版包缺少独立序列状态，按现有 ID 最大值恢复。需要保留已删除记录的序列高位时使用 PostgreSQL 原生备份。此 CLI 只接受 .81 或相同版本的原生包，当前上限为一百万项、展开总量 1 TiB、清单 64 MiB 以内、旧格式单行 64 MiB 以内。
- .81 的 `dump` 只打包 `files` 表中的数字编号原件。旧 ZIP 无法恢复会话密文、独立加密附件等非数字文件。保留 .81 站点时，同一停写窗口内另存完整私有文件目录和对应配置、加密密钥。3.0 的原生站点归档会收录完整私有文件目录和数据库引用的附件原件，配置和密钥仍需单独保全。
- 当前结果适用于隔离的本地文件后端。外部对象存储、生产规模的停写窗口和线上还原均需单独验收。正式切换条件见 [迁移](MIGRATION.md) 和 [回滚](ROLLBACK.md)。

## 数据修复

在独立副本中执行 `tools/rewrite/lab run python3 -B tools/rewrite/repair_http.py`。准备两套相同数据库、PNG、重复与极窄排序间距、丢失的父项目、错误的继承记录、空 MIME 和失效位置行。一套用 .81 镜像，另一套用 Rust 命令。四个数据库命令的预览均使用只读事务，执行前后全表、序列和文件摘要一致。正式执行时先取得维护锁和相关表写锁。锁冲突不继续，运行期间应先停写。

- 修复后一致性检查通过。仅允许重挂项目的修改时间存在两次运行间的时间差，分别检查两个时间落在执行窗口内。重新执行不产生变化。发现循环继承时停止，拒绝链接文件、缺失原件或错误大小，避免写入部分结果。这两处比 .81 的跳过策略更严格。MIME 检测和上传共用识别器，未声称所有小众格式的猜测都相同。
- 旧预览单独使用 Redis 1.8.5 Rust 客户端，按指定逻辑库分页扫描和解除固定前缀的键。只有 `keyvalue.type=redis` 且明确启用 Redis 时会连接。内存缓存随旧进程退出释放。请先运行 `repair attachment-previews --dry-run`。测试在独立内部网络的 Redis 7.4.12 实例验证了错误口令拒绝、预览零删除、351 个旧键跨页清理、相似前缀和其他逻辑库保留、重复执行零删除。原件目录不参与此操作。扫描期间可能有重复命中，实际删除数单列。此命令用于提前停止旧写入后的遗留清理，连接中断后可重试。

### 恢复中断的旧上传导入

`.81` 的 CSV、TickTick、Wekan 和 Vikunja 文件导入会把原件与账号的导入占位关联。进程中断后，占位可能阻塞该账号继续导入。用与旧站点相同的配置在独立备份上演练。确认写入前，停止所有新旧服务、导入任务和后台作业，并断开该数据库的其他客户端。命令使用维护锁和排他表锁，检测到其他会话或锁冲突时退出。

```sh
astering repair import-uploads --dry-run
astering repair import-uploads STATUS_ID --dry-run
astering repair import-uploads STATUS_ID --confirm TOKEN
```

第一条只统计并列出最多 50 个 `ready` 状态 ID。第二条核对一个 ID，仅在 `ready` 时返回 `confirmation`。第三条使用刚取得的令牌写入该条记录。数据库身份、配置或相关记录发生变化时，必须重新预览和确认。新鲜心跳、无法识别的记录和关闭租约的配置都拒绝写入。租约至少按 `.81` 默认的五分钟计算。使用不同的历史 `migration.claimtimeout` 时，维护命令应配置原有的租约时长。

修复会标记该次导入 `interrupted` 并释放占位。原 `files` 行和存储内容原样保留。上传者在私人网盘的 `Recovered imports` 分类中可找到新增的保留项。已有有效网盘项时沿用原分类和元数据。网盘保留项计入用户的存储配额。命令仅读写数据库，无法核验已丢失的存储对象。用户可下载原件，先核对中断前可能已导入的项目和任务，再重新选择导入参数。清除了旧状态中的上传指针后，回退 `.81` 仍能通过网盘读取原件，旧导入清理器不会经该指针删除它。

专项隔离验证使用 `tools/rewrite/lab run python3 -Bu tools/rewrite/repair_imports.py`，核对临时数据库、原件字节及两代服务的访问权限。

## 站点品牌、日志与受保护指标

`service.customlogourl` 和 `service.customlogourldark` 仅用于 Rust 进程通过 `ASTERING_WEB_ROOT` 直接提供的前端。默认使用 Astering 的内置矢量图，无额外图片请求。单独提供一种图片时，浅色、暗色、星辰主题均使用同一张。图标读取失败会自动恢复内置标记。

设置值使用以单个斜杠开头的站内公开图片路径或 HTTPS 公开图片地址。不要放查询密钥、临时下载凭据、个人文件路径。远端图片需允许匿名跨域加载，并符合站点的内容安全策略。浏览器不发送来源页地址，远端仍可能看到访问者 IP，建议优先放在本站。修改设置请重启服务并刷新页面。服务按完整 HTML 内容生成 ETag，配置修改和撤回会重新验证。

服务默认不开启 Prometheus。指标凭据、日志分级与敏感信息保护见[运行日志与 Prometheus](TELEMETRY.md)。

### 2026-12-29 · 原生归档和迁移账本同步

`archive262a` 验到候选库完成 10 个升级后，ZIP 仍按第 7 版判断，实际导出被拒绝。现在版本上限及业务表直接取自迁移注册信息，提醒与邮件的伴随表也在同一处列出。单测逐项核对新增表顺序和唯一性。导出同时扫描数据库的实际关系，仍拒绝未识别表及部分迁移。恢复先按原清单安装相同版次并逐表收集统计，后续升级显式执行。支持同一应用版本内的原生基础库与第 7 至当前第 10 版扩展库。没有变更已安装迁移的内容或摘要。

`archive263a` 再次运行 `tools/rewrite/lab run python3 -B tools/rewrite/archive_http.py` 退出 0。原版 .81 生成的 ZIP 已恢复，用户资料和原件仍受原权限约束。由同一清单构造的第 7 版格式样本只含当时的表和序列，恢复后核对 7 版、确认拒绝从中间状态备份，再升级到 10 版。第 10 版复验对清理回执、笔记和星图防重记录都放入非空数据，核对逐表摘要、序列、文件和首轮统计。安装时间单列。损坏包、同库覆盖、预演回滚及旧镜像回读另有断言。未接触生产归档。

### 2026-12-29　优化构建的归档往返

以 `ASTERING_TEST_PROFILE=opt324` 再次运行 `tools/rewrite/lab run python3 -Bu tools/rewrite/archive_http.py`，`archive331a.exit=0`。已从 .81 ZIP 恢复、从第 7、10、11 版夹具升级到 12，并拒绝不完整的数据库文件。新归档不覆盖旧文件，不向活跃数据库写回，内容受损的测试包在安装前被拒绝。新格式的表和序列逐项一致，忽略安装时间差异，原件逐字节相同。两轮写入均由本人重新登录读取，另一账号被拒绝，旧版读回也通过。旧版 ZIP 没有完整的序列高位信息，保留这类历史仍需 PostgreSQL 原生备份。

## 2026 年 12 月 30 日 · 旧配置的未启用 Redis 段

.81 示例在关闭 Redis 时也会填写主机、数据库号和空密码。加载配置按最终生效的开关与实际存储选择执行。仅填写这些参数时不启用 Redis，也不会发起 Redis 连接。启用却仍选择内存限流、非法布尔值以及无法读取的密钥文件仍会报错。启用 Redis 存储时继续经过原有的地址、开关和连接校验。

在 `gate343a` 上 `tools/rewrite/config_http.py` 退出 0，两版使用同一份含完整停用配置的 YAML 启动，验证环境覆盖优先级、账户与文件互读。首次独立运行 Rust 测试时，构建用的源码归档不含 11 个仅测试使用的旧导入样本。补入相同 Git 版本的样本后在 `gate343c` 执行 `cargo test --locked --offline -p astering --lib config::`，13 项通过、1 项按源代码标记忽略。包括未填开关、显式关闭、开启冲突及非法开关。


## 根目录与回环监听复验

`tools/rewrite/lab run python3 -B tools/rewrite/config_env_paths.py` 在隔离库中切换工作目录、显式服务根、默认及相对文件目录，同时对照 .81 的文件与会话。覆盖两种环境变量前缀，比较归档内的原始密文字节。未修复的 gate344 会漏掉无附件会话的密文，即使 dump 返回成功。gate345 通过相同断言，配置与整库恢复脚本 `config_http.py`、`archive_http.py` 也通过。复核记录保存在实验目录的 `sol-gates344/config-cover/regression-gate345.log`、`config-path345.log` 和 `archive-root345.log`。

服务监听接受 `localhost:3456` 并固定使用 IPv4 回环。需要 IPv6 回环时请写 `[::1]:3456`。监听测试同时发起 HTTP 请求并调用 CLI 健康检查。
