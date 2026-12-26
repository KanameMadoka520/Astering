# 企业目录登录

站点启用 LDAP 时，登录页沿用用户名、口令与二次验证。只启用目录时页面显示「组织账号」，关闭本地注册和本地找回入口。服务端同样按登录方式注册对应路由，管理侧不能透过目录组变更站点管理员。目录关闭时不连接网络，不要求绑定资料。

## 配置与迁移

- 旧环境变量 `VIKUNJA_AUTH_LDAP_*` 沿用，优先使用 `ASTERING_AUTH_LDAP_*`。只支持一个受信任的部署目录，匹配 .81 的固定 `ldap` 发行方。切换整个目录会改变账号对应关系，必须先核对 `users.subject` 与 `teams.external_id` 的唯一性及对应关系。
- `ENABLED=true` 显式开启后，需要 `HOST`、`PORT`、`BASEDN` 与 `USERFILTER`。默认主机为 localhost，端口 389，TLS 开启，使用 LDAPS 的部署一般应显式填 636。默认和保留的远程方式为 TLS 加证书及主机名校验。禁止 `VERIFYTLS=false`。仅直接填写回环 IP 时允许显式关闭 `USETLS`，供同主机专属转发器使用。没有 StartTLS 自动协商。私有根证书可用受控 `SSL_CERT_FILE` 提供，注意这会影响同进程其他使用系统信任链的连接。证书过期或绑定失败会拒绝启动。
- `BINDDN` 与 `BINDPASSWORD` 必须成对设置。只有两项均留空时才做匿名查询。建议使用只读服务账号，避免授予修改目录的权限。绑定口令需由部署环境注入，不能随日志、前端或示例提交。查找表达式支持 `(uid=%s)`、`(|(uid=%[1]s)(mail=%[1]s))` 等，用户名作为转义后的值填入。只接受唯一且完整的目录结果。单次尝试限时 15 秒，最多 8 个并发目录请求。网络或目录异常会终止本次登录。只有明确未匹配账号或凭据错误时才会尝试已启用的本地登录。
- `ATTRIBUTE_USERNAME`、`ATTRIBUTE_EMAIL`、`ATTRIBUTE_DISPLAYNAME` 默认为 `uid`、`mail`、`displayName`。优先在首次启用时配置不可变的 `ATTRIBUTE_ID`，如 `entryUUID` 或 AD `objectGUID`。未配置时账号沿用用户名，团队沿用 DN。补配稳定 ID 时，只允许同一 LDAP 发行方、旧用户名一致且两端邮箱非空并一致的旧账号原位迁移。账号重名、缺少旧邮箱、属性重命名或跨目录切换需要先盘点。不会把同名本地、OIDC 账号改成 LDAP 账号。
- `GROUPSYNCENABLED=true` 启用同步。默认对比 `ATTRIBUTE_MEMBERID` 指定的成员值与用户 DN 或用户名。可按目录需求设置 `GROUPSYNCFILTER`，如 `(&(objectClass=groupOfNames)(member={userdn}))` 或 `(&(objectClass=posixGroup)(memberUid={username}))`。带这些占位符时，目录返回的组就构成本账号的授权集合，务必验证筛选只选本人。若用户无权列出完整成员，可显式打开 `GROUPSYNCUSESERVICEACCOUNT`。遇到查询失败、目录转介或不完整的范围成员属性时拒绝此次登录并保留原状态。每页至多 500 条，最多接收 10,000 个相关组、8 MiB 组标识和描述。移除组时同一事务清理已失去访问权的项目订阅、分派等。团队变更在成功登录时同步，未实现对目录的持续轮询。紧急撤销请同时在站点停用账户或撤销访问。
- `AVATARSYNCATTRIBUTE` 可填 `jpegPhoto` 或 `thumbnailPhoto`，留空关闭。在会话验证完成后通过有界队列读取本次查询得到的图像，使用网盘格式检查和头像转码，源文件上限为 4 MiB 并受站点上传上限约束。相同头像不重复入库。替换后旧网盘原件仍由本人管理。头像格式不支持或队列繁忙时登录继续，下次再尝试。

## 隔离复跑

只在实验机仓库使用合成的 `identity` 库。准备包含 slapd、back_mdb、三个 LDAP schema 及本机依赖的 Debian 包解压目录。测试脚本不会安装服务或写入系统配置。真实 LDAPS 仅监听 127.0.0.1，CA、密钥、初始口令、目录数据库和文件根均在临时目录。不要传真实目录连接或生产凭据。

```bash
(cd server && CARGO_BUILD_JOBS=2 nice -n15 cargo build --locked -p astering)
ASTERING_TEST_LDAP_ROOT=/opt/astering/worklogs/a3/ldap-bin tools/rewrite/lab run python3 -Bu server/crates/identity/tests/ldap/interop.py
```

九组实测覆盖本地回退、并发登录同一目录身份、旧版会话、组授权、头像、关闭本地、稳定 ID、TOTP、停用和组撤销、强制安全连接。这里使用真实临时 OpenLDAP。AD 的二进制 GUID 另有单元测试，未对接外部企业目录。自动化测试没有更改任何生产账号。
