# Astering 3.0 私有安装、升级和恢复

适用于持有可信离线运行包的 Linux amd64 自托管维护者。按交付记录确认完整 Git 提交、包 SHA-256、数据库版本和本地文件后端。本例采用 PostgreSQL `public`、专用非 root 系统账户 `astering` 和本机 Nginx。首次空库安装、现有 .81 升级分开执行。SQLite、MySQL 和对象存储先走[相应的迁移验证](SOURCE-TRANSFER.md)。

## 1. 从空库安装

让系统账户 `astering` 拥有 `/srv/astering`，限制其他账户访问。准备专用 PostgreSQL 库和能在该库 `public` 下迁移的所有者角色。若尚无这两个对象，在所选的 PostgreSQL 服务器上用数据库维护账户将下面的几行作为一份脚本执行，例如在终端运行 `env -i PATH="$PATH" HOME="$HOME" psql -X -W --host=127.0.0.1 --port=5432 --username=postgres --dbname=postgres --file=create-astering.sql`。运行前确认 127.0.0.1 的 5432 端口确实指向独立空实例，并按实际情况替换端口与维护角色 postgres。首次提示输入维护角色口令，后两次输入新角色的同一个新口令，应用只使用后者。重复使用同名库或角色时请停止并换名。`\password` 交互输入，不在命令行写口令。示例角色名和库名均为 `astering`。

```sql
\set ON_ERROR_STOP on
CREATE ROLE astering LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE DATABASE astering OWNER astering;
REVOKE ALL ON DATABASE astering FROM PUBLIC;
\password astering
```

在与交付包对应的源码检出根目录设置 `ARCHIVE`（本地绝对路径）、`REVISION`（完整提交）和 `ARCHIVE_SHA256`（独立留存的预期值）。以下首次安装操作使用系统账户 `astering`。先验证归档，再将同一文件解压到新目录。运行包自带网页和静态资源。

```bash
set -e
umask 077
root=/srv/astering
python3 -B tools/rewrite/distribution/package.py "$ARCHIVE" \
  --commit "$REVISION" --sha256 "$ARCHIVE_SHA256"
mkdir "$root/releases" "$root/files" "$root/keys"
mkdir "$root/releases/$REVISION"
tar -xzf "$ARCHIVE" -C "$root/releases/$REVISION"
ln -sT "releases/$REVISION" "$root/current"
(set -C; openssl rand -hex 32 > "$root/keys/service")
```

将数据库口令放入 `/srv/astering/keys/database`，只允许服务账户读取。将以下内容存为 `/srv/astering/site.env`，按实际数据库连接和站点域名编辑，保留末尾 `/`。主机、数据库和反代分开时按[数据库连接](ENROLLMENT.md)和[代理信任说明](REVERSE-PROXY.zh-CN.md)调整。本机试用可先使用 `http://127.0.0.1:13458/`，启用域名时再设置实际 HTTPS URL。

```ini
ASTERING_DATABASE_TYPE=postgres
ASTERING_DATABASE_SCHEMA=public
ASTERING_DATABASE_HOST=127.0.0.1:5432
ASTERING_DATABASE_DATABASE=astering
ASTERING_DATABASE_USER=astering
ASTERING_DATABASE_PASSWORD_FILE=/srv/astering/keys/database
ASTERING_SERVICE_SECRET_FILE=/srv/astering/keys/service
ASTERING_SERVICE_ROOTPATH=/srv/astering
ASTERING_SERVICE_INTERFACE=127.0.0.1:13458
ASTERING_SERVICE_PUBLICURL=https://aster.example.test/
ASTERING_SERVICE_ENABLEREGISTRATION=false
ASTERING_FILES_BASEPATH=/srv/astering/files
ASTERING_WEB_ROOT=/srv/astering/current/site
ASTERING_MAILER_ENABLED=false
ASTERING_WEBHOOKS_ENABLED=false
ASTERING_JOBS_AUTOMATIONS=0
ASTERING_JOBS_REMINDERS=0
ASTERING_JOBS_MAIL=0
ASTERING_JOBS_NOTIFICATION_MAIL=0
ASTERING_JOBS_BARK=0
```

在没有其他站点环境变量的专用 Bash 会话内加载本机维护的这份配置。用已校验包的程序操作目标库。只有 `migrate status` 返回 `empty` 才能初始化。检查状态已达到该包的全部修订，`doctor` 通过后创建首个普通用户。换成实际接收通知的运维邮箱，用终端不回显提示设置密码。

```bash
set -e
set -a
. /srv/astering/site.env
set +a
APP=/srv/astering/current/astering
"$APP" version
install_schema=$("$APP" migrate status)
test "$install_schema" = empty
"$APP" migrate init
"$APP" migrate status
"$APP" doctor
"$APP" user create -u site-operator -e operator@example.test --language zh-CN
"$APP" web
```

前台验证结束后用 Ctrl+C 正常退出。长期运行交给服务管理器，沿用同一系统账户、工作目录和配置。若使用 systemd，可将下列单元保存为 `/etc/systemd/system/astering.service`，以系统管理员执行 `systemctl daemon-reload` 和 `systemctl enable --now astering`。保留足够的停机宽限，维护前先排空在途工作。

```systemd
[Unit]
Description=Astering
After=network.target

[Service]
User=astering
WorkingDirectory=/srv/astering
EnvironmentFile=/srv/astering/site.env
ExecStart=/srv/astering/current/astering web
UMask=0077
Restart=on-failure
RestartSec=5s
TimeoutStopSec=30min

[Install]
WantedBy=multi-user.target
```

## 2. 管理员、域名与上线验收

首个用户创建后可直接登录。需要管理权限时，从创建回执或本机 `user list -e EMAIL` 取实际数字 ID。在部署环境设置对应名单（多个 ID 用逗号分隔），并安排重启。分开保留一个普通账号，用来检查管理入口与未授权读取。

| 操作 | 授权与入口 |
| --- | --- |
| 管理账户状态和凭据 | `ASTERING_SUPERADMIN_IDS` ·「账户与显示」→「账号管理」`/user/settings/accounts` |
| 查看用量 | `ASTERING_USAGE_ADMIN_IDS` · `/user/settings/usage` |
| 管理站点发信 | `ASTERING_SETTINGS_ADMIN_IDS` · `/user/settings/mail-server` |
| 管理站点角色、项目归属和邀请 | 只在确有需要时在本机运行 `"$APP" user set-admin ID --admin`，打开启用 `administration` 模块的 `/admin`；邀请还需 `invitations` 模块 |

四项授权分别检查。核对当前登录身份、运行进程的名单和模块。入口与特殊情况见[管理和个人注销](MANAGEMENT.md)。保持公开注册关闭；待验证的发信、提醒和外部模型留在隔离环境。

在本机 Nginx 部署已验证的[配置示例](REVERSE-PROXY.nginx.conf)，更新 `server_name` 和实际证书路径。DNS 指向反代，应用仍绑定回环，同站根路径提供网页、API 和 WebSocket。此配置另在 `site.env` 设置 `ASTERING_SERVICE_IPEXTRACTIONMETHOD=xff`、`ASTERING_SERVICE_TRUSTEDPROXIES=127.0.0.1/32`。先执行 `nginx -t` 再平滑加载，保留 WebSocket 升级、SSE 无缓冲、原始缓存头。多层代理要重新核对可信地址链。[HTTPS 部署与复验](REVERSE-PROXY.zh-CN.md)

```bash
curl --noproxy '*' -fsS --max-time 10 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:13458/ready
origin=https://aster.example.test
curl -fsS --max-time 10 -o /dev/null -w '%{http_code}\n' "$origin/ready"
curl -fsS --max-time 10 "$origin/web-version.json"
```

前两项应为 `200`，第三项应返回交付的网页版本。还要核对首页引用的指纹资源及其摘要，同一个版本号可能对应不同的构建。`healthcheck` 成功只表示数据库可连，`/ready` 还检查业务结构。再用浏览器从实际域名登录，创建测试项目和任务、上传小文件、重启后回读原件与深链接，用无权账号确认拒绝。已启用的工时同步检查 WSS 认证和事件，已获准的阿罗娜连接检查 SSE 在完成前能收到部分答复。PWA 与仍打开的旧标签页按[网页升级](INSTALLATION.md)核对。

## 3. 从 .81 升级并保留可回退点

1. 在隔离副本完整演练后再安排维护窗口。记录原镜像、源码与包摘要、运行身份、配置、数据库和文件根，保留旧镜像。先阻止新写入和计划触发，原进程继续排空上传、录音、模型、导入、导出和投递。旧版导出要核对新归档编号和实际可读结果。未知外部回执须保留并对账。[活动盘点](ACTIVITY.md) · [停机排空](SHUTDOWN.md) · [旧版导出](STOP-EXPORT.md)
2. 所有写入方正常停止后，保全一致数据库及完整文件树、加密配置、原服务密钥、代理配置和文件属主。将 `APP` 指向本次已核验的候选程序，从本地文件后端运行 `"$APP" dump -p "$BACKUP_DIR" -f before-upgrade`。`BACKUP_DIR` 为文件根外的受控目录，归档名须尚未使用。运行配置和密钥另存。需保留旧版序列高位时另做 PostgreSQL 原生备份。[CLI 归档说明](CLI.md#归档恢复实测)
3. 还原到独立空库与新文件根，先核对可恢复性。维护终端须装载目标副本配置。使用候选程序执行 `migrate status`、`migrate activity`、`migrate audit`，确认 .81 基线、目标业务库的其他连接为零、无预备事务及审计干净，再执行 `migrate up` 并复查。空库初始化步骤不得用于旧库。现有 .81 Compose 安装只能在原项目与已核验的挂载、身份和健康检查下合并候选覆盖文件。一次只启动一个应用版本及一个调度者。[只读 Compose 预检及交接](HANDOVER.md)
4. 新实例在禁止外发的隔离状态验证旧登录、分享和撤权、历史、任务、附件、模型引用和计划状态。开放写入前完成一次可回退验证；开放后记录新的成功回执。实际目标的 HTTPS、移动客户端、缓存与计划分开签收。

按第 1 节目录运行的 3.0 单机也使用同样的停写、备份和副本验证。将新包解压至独立的 `releases/$REVISION`。确认停机、迁移和验收通过后，以服务账户切换 `current`，保留其此前指向的目录。应用与 `site` 随同一链接切换，完成后再启动服务并复查第 2 节。

```bash
set -e
root=/srv/astering
test -L "$root/current"
test -x "$root/releases/$REVISION/astering"
test -f "$root/releases/$REVISION/site/index.html"
ln -sT "releases/$REVISION" "$root/current.next"
mv -T "$root/current.next" "$root/current"
```

后续 3.0 版本的回退能力以对应版本记录为准。下面的 `rollback-additions` 是经过演练的 .81 回退路径。

## 4. 还原备份和退回旧版

还原时为目标准备独立空库及一个尚未创建的文件根，父目录须已存在且可信。副本配置使用该备份对应的原服务密钥。用新的专用 Bash 会话运行，避免 `DATABASE_URL` 或旧站环境覆盖 `$COPY_CONFIG`。`BACKUP_ZIP` 指向已核验的归档；`APP` 指向支持该归档修订的候选程序。

```bash
set -e
restore_schema=$("$APP" --config "$COPY_CONFIG" migrate status)
test "$restore_schema" = empty
"$APP" --config "$COPY_CONFIG" restore "$BACKUP_ZIP" --preserve-config --dry-run
"$APP" --config "$COPY_CONFIG" restore "$BACKUP_ZIP" --preserve-config
"$APP" --config "$COPY_CONFIG" migrate status
"$APP" --config "$COPY_CONFIG" migrate audit
```

先比对 `audit` 的干净状态、记录、序列和原件，再启动副本核验权限与实际文件。PostgreSQL 原生恢复另按相应方法保留属主、权限和序列状态，在恢复目标执行 `ANALYZE` 后再验收。[恢复证据](ISOLATED-RECOVERY.md) · [迁移审计与统计](MIGRATION.md)

- **尚未开放新写入。** 已证明可恢复的切换前一致副本可用于撤回。先确认确实没有候选业务写入和未知外发，再以该数据启动全新的 .81 实例，复核已有及已撤销会话、权限、文件和旧客户端。
- **已经有新写入。** 重新停写排空，保存包含新写入的最新状态和回执。在最新备份的恢复副本上用候选 CLI 核对 `migrate status`、`migrate activity`、`migrate audit`，满足保护条件后运行 `migrate rollback-additions`。用全新 .81 进程核对旧、新两批记录及权限，再决定是否恢复对外流量。回退拒绝、队列结果未知或旧版无法读回时维持维护状态并保留最新副本，停止后续步骤。[回滚与恢复后保留写入](ROLLBACK.md)

### 回退期间保护尚未确认的新建

当前 3.0 页面在服务器明确声明支持后，把受保护的新建和核对送往对应的 `/with-receipt` 子路径。.81 和引入子路径之前的构建不会在这些路径保存内容，直连各得到 404 或 405。页面会保留未确认的原稿，禁止把相同提交改投普通路径。即使中间代理去掉了请求头，新后端也拒绝执行没有合规回执键的子路径请求。

下面的代理规则另行保护早期 3.0 客户端和使用普通路径携带回执键的集成。这两种请求在旧服务上仍会命中普通新建接口。启用规则前要确认代理原样传递 `Idempotency-Key`，上游没有删除后缀的重写规则。

已经打开的 3.0 标签页可能刚确认新版能处理回执，就在发出重试前遇到回退。旧进程无法核对原任务 ID，收到该请求可能再保存一份。在恢复旧端写入前配置以下保护，使任务单条、任务批量、笔记、星图文章以及自动化计划的带非空 `Idempotency-Key` 的新建 `POST` 直接得到 `409` JSON，含 `Cache-Control: no-store` 和 `legacy_creation_receipt_unavailable`。响应表示这一次请求未转发，较早的写入仍需核对。旧客户端无键的正常请求继续转发。

1. 离线交接时随发布材料保存对应源码中的[请求匹配](../../tools/rewrite/bridge_receipt_routes.conf)、[拒绝响应](../../tools/rewrite/bridge_receipt_refusal.conf)、[旧端拦截](../../tools/rewrite/bridge_legacy_receipts.conf)及本地验证所需的[脚本](../../tools/rewrite/bridge_receipts_test.py)和[故障响应映射](../../tools/rewrite/bridge_unavailable.conf)。将三个新增片段复制到该主机受维护者控制的 Nginx 配置目录。在 `http {}` 中加载一次请求匹配，在该站点的 `server {}` 中加载拒绝响应。保留现有代理的请求头、WebSocket、缓存和故障响应设置。已有的故障响应映射继续和旧端拦截一起放在代理 `location` 内。
2. 在同一份可切换的代理片段中，一起选定 .81 的 `proxy_pass` 和引入 `bridge_legacy_receipts.conf`。该站每个会把这些 API 转发给 .81 的 `location` 都要应用。切回 Rust 时切换同一份片段，仅选择 Rust 上游，撤去这条旧端引入。两版各用独立的本地上游地址，关闭自动跨版故障转发，数据库和文件根仍按前述流程保证只有一个可写服务。
3. 保留停写，按该 Nginx 实例现有方式运行 `nginx -t` 并平滑加载。预先记录当前主进程下的 worker PID，核对这些旧 worker 已正常排空并退出，再恢复写入；一次新连接读到旧版 `/api/v2/info` 只能证明已有新配置开始接收，仍需确认旧 worker 的退出。必须复用同一个上游地址时，在让另一版进程接管地址前先停写并排空所有仍走旧代理配置的连接。实际主机需核对所有入口上的同一规则和上游地址。隔离试写用无键请求和合成键分别核对旧端，并确认重开新版后带键请求仍能到达 Rust。

例如，让现有代理 `location` 引入 `/etc/nginx/astering/active-upstream.conf`，以同一次配置加载替换其中的设置。`astering_legacy` 和 `astering_rust` 应为该站点已经定义的上游名称。

```nginx
# 退回 .81 时的 active-upstream.conf
proxy_pass http://astering_legacy;
include /etc/nginx/astering/bridge_legacy_receipts.conf;
```

```nginx
# 改回 3.0 时的 active-upstream.conf
proxy_pass http://astering_rust;
```

通过真实 Nginx 和两个只监听临时 Unix socket 的 HTTP 上游验证了未保护的旧端、Rust、启用保护的旧端以及再切回 Rust 四个阶段。五种新建路径都核对转发次数、正文和请求头。测试还覆盖带查询参数、路径编码、大小写混合请求头和相邻的其他操作。`$L/bridge-receipts-316-frozen.log` 和 `.exit` 记录了结果。实际维护前可在支持 pidfd 的隔离 Linux 主机从仓库根执行 `python3 -Bu tools/rewrite/bridge_receipts_test.py -v`，再按上述步骤核对其真实配置和 worker。测试只启动私有代理和合成上游。

首次安装证据为 `install-first303c`，HTTPS、WSS 和 SSE 为 `reverse-proxy306c`，两者对应 `dist297a`。`package304host1` 对应 `dist304a`，已在合成数据完成升级、回退和复升。实际主机的域名与证书、最终包、新一次一致性恢复、外部投递和设备仍须分别核验。[首次安装演练](INSTALL-REHEARSAL.md) · [当前交付记录](STATUS.md)

本指南补做了 `opt304` CLI 参数核对、现有 12 项主机交接预检测试，以及 Bash、Nginx 和 systemd 的语法检查。初始化和恢复的失败条件、复核顺序、版本链接切换分别用临时夹具验证，结果位于实验日志 `private-install-preflight-310/`。这些检查未启动服务或执行实际切换。

### 复验同一安装包

本机隔离构建 `dist325a` 的来源为 `ae4c1b32992ed7bab3125c8074d1cfd8357e6a08`。首次安装、反向代理和容器交接使用同一份压缩包。复验需改用尚不存在的证据目录名。下面两条命令通过已有的隔离环境执行，不能指定线上地址。

```bash
bundle=(--bundle dist325a --commit ae4c1b32992ed7bab3125c8074d1cfd8357e6a08
        --sha256 76d5886f92e1a2aa27690b9df38343f5579da575bf72b2ca67807c4bfbd2010e)
python3 -Bu tools/rewrite/install_from_archive.py install-first325b "${bundle[@]}"
python3 -Bu tools/rewrite/installed_proxy.py reverse-proxy325b "${bundle[@]}"
```

- `install-first325b` 和 `reverse-proxy325b` 都通过。未注册用户无法进入。普通数据库角色完成 12 项迁移，用 CLI 创建首个账户。浏览器新建项目和任务，数据库与应用重启后，新浏览器能登录并读回。Nginx 实际验证本地 HTTPS、WSS 双窗口工时更新和阿罗娜首段流式回复。第二段放行前已收到第一段，完成后核对持久化记录。服务商用本地替身。
- 初次复跑的两个旧脚本等待旧建卡路径，导致超时。脚本现按服务器声明校验精确的回执路径、幂等请求头和 201 响应。保留了原始无参数用例的包摘要和旧路径。
- `package325host1` 通过容器安装、重启及与 .81 相互交接。`cycle325b`、`rollback325a` 和 `ownership325b` 在相同的优化二进制上通过三阶段读写、文件、工时、权限撤销与账户删除测试。中断和只读场景均用合成数据。[浏览器草稿的回退限制](CUTOVER-DRAFT.md)需在切回前处理。
- 以上结果均来自隔离环境。正式切换仍需当次备份和核对。

### 用实际归档复验浏览器

在隔离环境运行 `tools/rewrite/distribution/assemble.py` 时按需附加 `--keep-test-manifest`。打包器在已核验归档旁单独保存 `test-vite-manifest.json`，并打印该文件的 SHA-256。它包含构建依赖图，只供本机浏览器定位资源与测量流量。发布和安装都不需要该文件，勿复制到静态目录。复测时核对归档 SHA-256、完整 Git 版本与清单 SHA-256，再在私有临时目录给测试器提供清单和从同一归档提取的 `site`。运行包中没有 `.vite` 目录。无此参数时输出保持原样。

## 2026 年 12 月 30 日　同一条链路上的回执和回退

[隔离演练](../../tools/rewrite/bridge_cutover.py)校验自用运行包 `3fbcffdfa973`、提取的 Rust 程序及本机已锁定的 .81 镜像。输入仅为合成项目和停用的自动化，使用一次性数据库、文件树和只监听临时 Unix 套接字的 [Nginx 实例](../../tools/rewrite/bridge_cutover_proxy.py)。每次改变路由都先检查配置、平滑加载并通过原 worker 的 pidfd 验证退出。每段写入前后均有维护期，进入维护后检查 503 和上游状态。

```bash
export ASTERING_LAB_DIR="$L"
ARCHIVE="$L/dist358a/Astering-v3.0.0-dev-linux-amd64-3fbcffdfa973.tar.gz"
flock "$L/heavy.lock" tools/rewrite/lab run python3 -Bu tools/rewrite/bridge_cutover.py "$ARCHIVE" bridge-cutover358check
```

每次选新的证据目录。首轮 `bridge-cutover358a` 测试误以为笔记、星图各有单独的能力声明。按现有契约改查 `/info` 三个声明和 OpenAPI 五条路径。原包复跑 `bridge-cutover358b` 退出 0。结果见该目录的 `summary.json` 和 `checks.exit`。

| 站点阶段 | 实际结果 |
| --- | --- |
| .81 无保护对照 | 同一键两次普通任务新建分别写入 ID 1 和 2。另对五类路径验证旧客户端无键写入。 |
| 3.0 | 单条和批量任务、笔记、星图文章、自动化首次和原键同内容重放均为 201，返回相同业务 ID。原键改内容均为 409。留存任务附件原字节。 |
| 停写后恢复副本 | 比对 137 个表及序列、4 份文件。三张回执表共 4 条生效记录阻止迁移撤回，拒绝前后快照相同。仅在可销毁合成副本内把这三张表的到期时刻置于过去，随后成功撤回。原库不变。真实交接必须遵守回执有效期。 |
| .81 带保护回退 | 五种普通带键新建都由 Nginx 返回 409 与 `no-store`，上游状态均为 `-`。五条专用路径由 .81 返回 404 或 405。没有新增业务记录。旧客户端无键创建仍成功。 |
| 再升 3.0 | 旧端原写入、3.0 写入、旧端回退后写入按 ID 核对，附件内容一致，其他用户仍受权限限制，自动化未执行。另用新键先投普通路径再投专用路径，两次返回同一任务 ID，库中只多一条。 |

这些结果不覆盖线上代理或真实用户的发送队列。正式交接前仍须核对该站全部代理入口、回执时效、运行中的 worker 与待投递记录。
