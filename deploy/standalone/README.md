# Astering 3.3.0 · Docker Compose 首次安装

这套配置会为**新站点**创建独立的 PostgreSQL 18 数据卷和文件卷。适用 Linux x86-64、Docker Engine、带 `--wait` 的 Docker Compose v2 或更高版本、OpenSSL 和常用 GNU 工具。应用镜像由 GitHub Release 提供。数据库镜像固定为 PostgreSQL 18.7 Alpine，首次启动需要从 Docker Hub 下载或预先导入该镜像。

**已有站点请直接阅读[升级与恢复](https://github.com/KanameMadoka520/Astering/blob/v3.3.0/docs/rewrite/PRIVATE-INSTALL.md)。** 请保留原服务密钥、数据库、附件和权限映射。禁止在已有库执行 `migrate init`。原有 SQLite、MySQL 和对象存储先按[数据转移指南](https://github.com/KanameMadoka520/Astering/blob/v3.3.0/docs/rewrite/SOURCE-TRANSFER.md)处理。

## 1 · 获取并校验

在新的空目录运行，建议将发布页给出的文件摘要与本地结果单独核对。已有这两个压缩包和 `SHA256SUMS` 时可以从 `grep` 开始。

```bash
set -e
base=https://github.com/KanameMadoka520/Astering/releases/download/v3.3.0
for f in SHA256SUMS astering-v3.3.0-linux-amd64.docker.tar.gz astering-v3.3.0-compose.tar.gz; do
  curl -fL --retry 3 "$base/$f" -o "$f"
done
grep -E '  astering-v3\.1\.0-(linux-amd64\.docker|compose)\.tar\.gz$' SHA256SUMS > install.sha256
test "$(wc -l < install.sha256)" -eq 2
sha256sum -c install.sha256
docker load -i astering-v3.3.0-linux-amd64.docker.tar.gz
tar xzf astering-v3.3.0-compose.tar.gz
cd astering-3.3.0
sh configure.sh
```

`configure.sh` 用系统随机源生成数据库维护密码、应用数据库密码和服务密钥。它拒绝覆盖已存在的 `.env`。保管好这个文件，勿截图外传、提交仓库或贴出 `docker compose config` 的展开结果。容器管理者能读取其环境变量。默认 Compose 项目名为 `astering-standalone`。如需在一台机器运行多个实例，先为每个实例分别设置唯一的 `COMPOSE_PROJECT_NAME`、`HTTP_PORT` 和 `PUBLIC_URL`，此后始终使用相同项目名管理对应卷。

## 2 · 建库并创建首个用户

```bash
set -e
docker compose config -q
docker compose up -d --wait db
docker compose run --rm -T app version
state=$(docker compose run --rm -T app migrate status)
printf '%s\n' "$state"
test "$state" = empty
docker compose run --rm -T app migrate init
docker compose run --rm -T app migrate status
docker compose run --rm -T app doctor
```

检查状态中的迁移数已全部完成，诊断输出 `All checks passed`。将下方的用户名和邮箱换成自己的，在交互式终端输入两次密码。请保留返回的账户数字 ID。

```bash
docker compose run --rm app user create -u operator -e operator@example.test --language zh-CN
docker compose run --rm -T app user list -e operator@example.test
```

初始用户是普通账户。若需要管理能力，编辑 `.env`，将**实际数字 ID** 写入对应行，多个 ID 以英文逗号分隔。保留空值即不授予该项权限。

| 变量 | 授权范围 |
| --- | --- |
| `ASTERING_SUPERADMIN_IDS` | 管理账户状态和凭据 |
| `ASTERING_USAGE_ADMIN_IDS` | 查看用户与空间用量 |
| `ASTERING_SETTINGS_ADMIN_IDS` | 管理站点发信配置 |

## 3 · 启动和查看

```bash
docker compose up -d --wait app
curl -fsS http://127.0.0.1:13458/ready
docker compose ps
```

在主机上访问 [http://127.0.0.1:13458/](http://127.0.0.1:13458/) 并登录。建议创建一个任务、上传一份文件并重新打开，确认写入。新环境只监听本机回环，数据库无对外端口。应用以 UID 10001 运行，持久文件位于 `/srv/astering/files`。

- **域名和手机**　将 `.env` 中的 `PUBLIC_URL` 改成带末尾斜杠的真实 HTTPS 地址。按[反代指南](https://github.com/KanameMadoka520/Astering/blob/v3.3.0/docs/rewrite/REVERSE-PROXY.zh-CN.md)配置证书、可信代理、流式响应和上传。保留容器内部的 `0.0.0.0:3456`，反代连接宿主机的回环端口。修改后执行 `docker compose up -d --wait app`。Android 安装后需手动填写这个 HTTPS 地址。
- **外发和计划任务**　默认关闭注册、邮件、Webhook、自动化、提醒投递和 Bark。需要时按[运维手册](https://github.com/KanameMadoka520/Astering/blob/v3.3.0/docs/rewrite/PRIVATE-INSTALL.md)核对配置、接收者和外部服务后单独启用。数据库和应用均启用重启策略。AI 服务需由用户另行配置。
- **排查**　先查看 `docker compose ps` 和 `docker compose logs --tail=80 db app`。若新库初始化未完成，先确认 `01-astering.sql` 能被数据库容器读取。保留失败卷检查原因，避免误删已有数据。报告问题前请去除日志中的用户资料和连接信息。
- **备份**　停止新写入，排空后台工作，正常停止应用。让数据库备份、卷 `files`、`.env`、额外的密钥和反代配置对应同一时点，并在隔离环境验证还原。日常停止使用 `docker compose stop`。请勿执行会删除卷的 `down -v`。升级后如已产生新写入，先保全并对账新数据。

## English quick start

For a fresh Linux amd64 site, follow the three command blocks above in order. Verify both archives, load the application image and generate a private `.env`. Proceed with `migrate init` only when the status is exactly `empty`. Replace the sample email before creating an account and enter the password interactively. To grant account, usage or mail administration, explicitly set the corresponding ID lists in `.env`. Start the app and check `/ready`. The default installation is loopback-only, with registration and outbound jobs disabled. Set `PUBLIC_URL` and follow the [HTTPS guide](https://github.com/KanameMadoka520/Astering/blob/v3.3.0/docs/rewrite/REVERSE-PROXY.en.md) for remote access. Preserve both volumes, secrets and configuration together. Existing sites should start with the [operator guide](https://github.com/KanameMadoka520/Astering/blob/v3.3.0/docs/rewrite/OPERATOR-GUIDE.en.md).
