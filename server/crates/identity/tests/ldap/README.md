# 企业目录登录

站点启用 LDAP 时，登录页沿用用户名、口令与二次验证。只启用目录时页面显示「组织账号」，关闭本地注册和本地找回入口。服务端同样按登录方式注册对应路由，管理侧不能透过目录组变更站点管理员。目录关闭时不连接网络，不要求绑定资料。

## 配置与迁移

- 旧环境变量 `VIKUNJA_AUTH_LDAP_*` 沿用，优先使用 `ASTERING_AUTH_LDAP_*`。只支持一个受信任的部署目录，匹配 .81 的固定 `ldap` 发行方。切换整个目录会改变账号对应关系，必须先核对 `users.subject` 与 `teams.external_id` 的唯一性及对应关系。
- `ENABLED=true` 显式开启后，需要 `HOST`、`PORT`、`BASEDN` 与 `USERFILTER`。默认主机为 localhost，端口 389，TLS 开启，使用 LDAPS 的部署一般应显式填 636。默认和保留的远程方式为 TLS 加证书及主机名校验。禁止 `VERIFYTLS=false`。仅直接填写回环 IP 时允许显式关闭 `USETLS`，供同主机专属转发器使用。没有 StartTLS 自动协商。未单独配置证书时沿用系统信任链。尽量不要通过进程全局的 `SSL_CERT_FILE` 引入目录私有根，以免影响其他服务。证书过期或绑定失败会拒绝启动。
- `BINDDN` 与 `BINDPASSWORD` 必须成对设置。只有两项均留空时才做匿名查询。建议使用只读服务账号，避免授予修改目录的权限。绑定口令需由部署环境注入，不能随日志、前端或示例提交。查找表达式支持 `(uid=%s)`、`(|(uid=%[1]s)(mail=%[1]s))` 等，用户名作为转义后的值填入。只接受唯一且完整的目录结果。单次尝试限时 15 秒，最多 8 个并发目录请求。网络或目录异常会终止本次登录。只有明确未匹配账号或凭据错误时才会尝试已启用的本地登录。
- `ATTRIBUTE_USERNAME`、`ATTRIBUTE_EMAIL`、`ATTRIBUTE_DISPLAYNAME` 默认为 `uid`、`mail`、`displayName`。优先在首次启用时配置不可变的 `ATTRIBUTE_ID`，如 `entryUUID` 或 AD `objectGUID`。未配置时账号沿用用户名，团队沿用 DN。补配稳定 ID 时，只允许同一 LDAP 发行方、旧用户名一致且两端邮箱非空并一致的旧账号原位迁移。账号重名、缺少旧邮箱、属性重命名或跨目录切换需要先盘点。不会把同名本地、OIDC 账号改成 LDAP 账号。
- `GROUPSYNCENABLED=true` 启用同步。默认对比 `ATTRIBUTE_MEMBERID` 指定的成员值与用户 DN 或用户名。可按目录需求设置 `GROUPSYNCFILTER`，如 `(&(objectClass=groupOfNames)(member={userdn}))` 或 `(&(objectClass=posixGroup)(memberUid={username}))`。带这些占位符时，目录返回的组就构成本账号的授权集合，务必验证筛选只选本人。若用户无权列出完整成员，可显式打开 `GROUPSYNCUSESERVICEACCOUNT`。遇到查询失败、目录转介或不完整的范围成员属性时拒绝此次登录并保留原状态。每页至多 500 条，最多接收 10,000 个相关组、8 MiB 组标识和描述。移除组时同一事务清理已失去访问权的项目订阅、分派等。团队变更在成功登录时同步，未实现对目录的持续轮询。紧急撤销请同时在站点停用账户或撤销访问。
- `AVATARSYNCATTRIBUTE` 可填 `jpegPhoto` 或 `thumbnailPhoto`，留空关闭。在会话验证完成后通过有界队列读取本次查询得到的图像，使用网盘格式检查和头像转码，源文件上限为 4 MiB 并受站点上传上限约束。相同头像不重复入库。替换后旧网盘原件仍由本人管理。头像格式不支持或队列繁忙时登录继续，下次再尝试。

## 私有目录的独立证书

在 3.0 中可设置 `ASTERING_AUTH_LDAP_CA_PEM_FILE=/run/astering/directory.crt`，也可使用 `ASTERING_AUTH_LDAP_CA_PEM` 直接传入单份 PEM 根证书。显式 YAML 配置支持 `auth.ldap.ca_pem.file: trust/directory.crt`。相对路径从配置的根目录解析，文件应为可读的常规文件。

- 先独立核对颁发机构及证书指纹。只接受一份不超过 12 KiB 的有效 CA 证书。不要填服务器叶证书、私钥或多证书列表。若证书声明密钥用途，必须允许签发证书。
- 设置后该目录的所有连接只使用这份 CA，不回退至系统根。维持主机名校验，每次连接前复核 CA 有效期。明文回环连接不能同时提供 CA。证书轮换后重新执行 `doctor --probe-services` 并重启进程。探测会实际连接已开启的其他服务，请先核对隔离配置。
- 独立 CA 设置不改变浏览器、OIDC、SMTP、MCP 或数据库客户端的信任范围。`.81` 没有这个设置，回退前应保留旧目录的信任链部署方案。

## 隔离复跑

只在实验机仓库使用合成的 `identity` 库。准备包含 slapd、back_mdb、三个 LDAP schema 及本机依赖的 Debian 包解压目录。测试脚本不会安装服务或写入系统配置。真实 LDAPS 仅监听 127.0.0.1，CA、密钥、初始口令、目录数据库和文件根均在临时目录。不要传真实目录连接或生产凭据。

```bash
(cd server && CARGO_BUILD_JOBS=2 nice -n15 cargo build --locked -p astering)
ASTERING_TEST_LDAP_ROOT=/opt/astering/worklogs/a3/ldap-bin tools/rewrite/lab run python3 -Bu server/crates/identity/tests/ldap/interop.py
```

九组实测覆盖本地回退、并发登录同一目录身份、旧版会话、组授权、头像、关闭本地、稳定 ID、TOTP、停用和组撤销、强制安全连接。这里使用真实临时 OpenLDAP。AD 的二进制 GUID 另有单元测试，未对接外部企业目录。自动化测试没有更改任何生产账号。

### 证书与登录来源预检

```bash
ASTERING_TEST_LDAP_ROOT=/opt/astering/worklogs/a3/ldap-bin tools/rewrite/lab run python3 -Bu tools/rewrite/ldap_preflight.py
```

[诊断测试](../../../../../tools/rewrite/ldap_preflight.py)复用下方的内网目录环境，验证专属根与系统根相反时的连接结果、错误证书拒绝，以及原账号绑定缺失或重复时的警告。检查前后比对所有合成表、序列和文件指纹。

## 两代服务往返与撤权

```bash
ASTERING_TEST_LDAP_ROOT=/opt/astering/worklogs/a3/ldap-bin tools/rewrite/lab run python3 -Bu tools/rewrite/ldap_legacy.py
```

这项检查另建临时库，从实验室 `reference` 还原合成数据。在内部 Docker 网络启动独立临时 OpenLDAP，使用本机已准备的 `python:3.12.16-slim-bookworm` 和 x86-64 的 Debian 运行库。只挂只读的临时目录及服务证书，不映射宿主端口，私有 CA 签名密钥不进入容器。两代应用轮流使用这一个目录、库和文件根，结束后删除临时资源。全程校验证书和目录地址。

1. `.81` 使用用户名和组 DN 建立目录用户，将合成项目的写权限授予该组。
2. Rust 接受原 SID，两个同时进行的登录将账号和组迁到 `entryUUID`。原收件箱、用户和团队 ID 不变，能新建任务并关注项目。
3. 改用不再匹配该组的筛选条件。用行锁阻塞组同步，在 PostgreSQL 确认同步和旧会话的写操作都已进入等待后解除阻塞。组同步提交，排队中的任务创建返回 403，库中没有新增该任务，原关注已清理。新旧 SID 都能读取自己的资料，但都不能再读取此项目。
4. 回切 `.81`，确认能继续使用新 SID。恢复原组匹配条件后重新登录，仍能通过同一团队读取之前成功保存的任务。回退时保留新设的 `ATTRIBUTE_ID`，避免再次更换登录标识。

这项验证覆盖下次成功登录时的组同步和数据库并发。管理员刚在目录移出成员而该用户还未重新登录时，本站暂不会获知这一变化。
