# 从 .81 的其他数据库迁入隔离的 PostgreSQL

这个独立的 Rust 工具用于已经停止写入的 .81 副本。服务仍只在 PostgreSQL 上运行。它支持 SQLite 文件、MySQL 和 MariaDB 的 InnoDB 只读快照。不能对正在变化的来源做增量追赶，也不能将 PostgreSQL 的后续写入反向同步到 MySQL 或 SQLite。

## 先核对来源与副本

1. 备份源数据库、完整文件目录、原有密钥及服务配置，先用副本操作。停掉副本上所有写进程和计划作业。加密文件须与原站密钥配对，不要生成替代密钥。对象存储需先取得完整的本地副本。本工具不向外部服务发送请求。
2. 在 server 下用 `cargo build --locked -p astering-source-transfer` 构建，使用相同提交下的 `astering` 执行新增迁移。迁移工具和服务分开编译。
3. 把配置放在仅运行者可读的临时环境中。不要把密码或数据库 URL 作为进程命令行参数。TRANSFER_SOURCE_FILES 是副本的绝对文件目录。TRANSFER_STAGE 是工具专用、与来源互不包含的绝对路径，首次运行时该路径应当不存在，父目录必须存在且可信。TRANSFER_TARGET_URL 指向独立空 PostgreSQL 库，必须有新建表的权限。测试网络以外务必配置验证证书和主机名的安全连接。
4. SQLite 使用 TRANSFER_SQLITE_FILE 指定停写的文件。MySQL 和 MariaDB 使用 TRANSFER_MYSQL_HOST、TRANSFER_MYSQL_PORT、TRANSFER_MYSQL_DB、TRANSFER_MYSQL_USER、TRANSFER_MYSQL_PASSWORD，账号仅需读取。可通过 TRANSFER_MYSQL_CA 指定 CA 证书。默认校验服务端身份。隔离测试的无 TLS 配置不得用于真实数据。

## 执行与恢复

以 SQLite 为例，MySQL 和 MariaDB 分别把命令中的 sqlite 换成 mysql 或 mariadb。先确认服务仍与测试副本隔离。

```bash
./astering-source-transfer sqlite preflight
./astering-source-transfer stage-files
./astering-source-transfer verify-files
./astering-source-transfer sqlite rehearse
./astering-source-transfer sqlite copy-into-empty
```

- 预检核对 68 个表的 553 个列名和完整的 169 个迁移编号，SQLite 另做 quick_check。拒绝结构偏差。预检不代表数据行或所有业务关联已验证。
- 文件复制到暂存目录下的 files。单个文件写完并同步后才发布，复跑时逐字节计算并比较摘要，跳过已验证的文件。冲突、不明文件、异常链接、磁盘不足或不完整输出会停止。出现冲突时保留损坏副本调查，在新暂存目录重新准备。不得把可能包含数据库或其他凭据的上层目录作为来源。运行期间目录必须由操作员独占，不能作为服务目录。
- 演练对空库执行完整操作后回滚。正式复制使用独立事务，按行传输，按列处理空值、布尔、日期、二进制和文本。按表比较重读的记录数和与顺序无关的校验值，校对原件大小、任务附件和网盘引用。数据库保留原始编号，无需重排 ID。序列同时参考现存最大值和来源自增水位。MySQL 全零时间按旧版零时间映射为公元 1 年。截断精度等会影响内容的异常直接停止。
- 数据库失败重跑整个事务，已校验的文件可以复用。如果提交结果不明确，先检查目标，重复运行不会覆盖非空库。不要以重试为由清空已有数据。该工具只写入 .81 基线，后续使用新库与相应文件权限配置，在同一个隔离副本上执行 `astering migrate status`、`astering migrate up`。确认七项新增迁移、服务启动、角色拒绝、会话解密、文件读取、任务版本、自动化与调度状态后再决定是否进入其他演练。正式切换条件见 [迁移](MIGRATION.md) 和 [回退](ROLLBACK.md)。

## 复测与界限

运行 `tools/rewrite/lab run python3 -B tools/rewrite/source_http.py`。复测时需要预先在本地准备 .81、MySQL 8.0.44 和 MariaDB 10.2.44 镜像，工具脚本不拉取镜像。使用非默认构建目录时，把 CARGO_TARGET_DIR 指向独立迁移工具的输出根目录。候选 HTTP 服务取自 server/target/debug。

2026-12-27，cross-sqlite-08、cross-mysql-08 和 cross-mariadb-08 分别在真实 .81 镜像写入后完成 235 行小样本转换，四项单元及静态检查通过。包括删除过最大编号、带零字节的二进制、换行制表、原样保留反斜线、同长度错误字节拒绝、文件断点重跑、重复复制禁写和回滚后的旧版 HTTP 验证。回滚读回使用的是 .81 配合 PostgreSQL。每次测试末尾也重新启动未改写的原数据库，验证原服务可用。尚未覆盖实际生产体量、所有旧版方言、所有表的非空边界数据和外部对象存储。

## PostgreSQL 目标一致性

服务与离线迁移器共用 `astering-postgres`。升级 SQLx 0.9.1 后，父进程设置的 `PGHOSTADDR` 可能改变实际 TCP 目标。配置了主机名或 IP 时，两条入口在连库前检查。如果继承地址与显式 IP 不一致，或主机名无法静态确认相同，启动和复制均停止，错误中不回显地址、URL 或口令。部署时先核对目标并清除多余环境变量。明确使用独立拨号地址的部署可在连接 URL 内指定 `hostaddr`，SSL 模式仍须与服务配置一致。Unix 套接字、等价的映射 IPv6 和未显式给出主机的 URL 继续沿用已有规则。

12 月 29 日隔离复验。在 `gate324` 和同源码离线工具上，`config324b` 通过环境主机、完整 URL 冲突、同地址和显式 hostaddr，以及 YAML、密钥文件和旧配置加载。首次成功样例漏写与 YAML 相同的 sslmode，程序正确拒绝冲突，修正测试 URL 后重跑。分别运行 `transfer324-postgres`、`transfer324-clippy`、`transfer324-build` 和 `transfer324-all`，均返回 0。三份来源各 68 表、553 列、169 项迁移标识、235 行、两份合成文件，包括 SQLite、MySQL 8.0.44 与 MariaDB 10.2.44。仅验证这些小样本。配置覆盖和迁移验证分别见 [服务配置](../../tools/rewrite/config_http.py) 和 [来源迁移](../../tools/rewrite/source_http.py)。
