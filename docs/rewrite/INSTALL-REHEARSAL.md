# 首次自托管安装演练

按部署手册从发行压缩包安装。使用发行包内原样的 Rust 二进制和前端资源，在全新的 PostgreSQL 实例中手动迁移、创建首个普通用户、登录浏览器并创建任务。停止服务后复用应用配置和数据库目录，在全新的浏览器上下文中重新登录并核对该任务。[部署手册](OPERATOR-GUIDE.zh-CN.md)

## 发行物和隔离条件

| 项目 | 演练值 |
| --- | --- |
| 发行物 | `Astering-v3.0.0-dev-linux-amd64-12e4d2296bfe.tar.gz`，Git 提交 `12e4d2296bfe1dcdd8dbdf24b50ed9028bff9acf` |
| SHA-256 | `dc282896dfd085e7461623d5cdbe9cb323e79382ff563479561088eecb9ba2ac` |
| 数据库 | 本机已有的 `postgres:18.7-alpine`，在私有临时目录初始化空数据目录，仅对隔离网络可达 |
| 应用 | 本机已有的 Debian Trixie Slim 固定摘要镜像，UID/GID `10001`、只读根目录与发行物、无 Linux capability |
| 数据库权限 | 应用只使用自己的数据库所有者，可在该库内迁移。没有超级用户、建库、建角色、复制、`BYPASSRLS` 或继承属性，也没有 `postgres` 数据库的连接权 |
| 网络与凭据 | 新建 Docker 内部网络，无默认出站路由或宿主端口映射。服务仅监听共享网络命名空间的回环地址。随机密码和签名密钥经私有文件、CLI 的不回显终端或浏览器进程标准输入传递 |

## 实测结果

`install-first303c` 于 2026-12-29 完成，外层命令与场内检查均退出 `0`。

| 操作 | 实测 | 证据文件 |
| --- | --- | --- |
| 建立空库与登录角色 | 空业务 schema，应用角色通过其密码连接。回环 TCP 使用 SCRAM，错误口令被拒绝 | `result.json` |
| 诊断和显式迁移 | 空库 `migrate status` 为 `empty`。`healthcheck` 成功，`doctor` 因缺迁移退出 `1`。显式执行 `migrate init` 后 `.81` 基线与 `11/11` 追加迁移就绪，`doctor` 报告 `All checks passed` | `cli.json` |
| 创建首个账户与首次登录 | 空用户表经 `user create` 的不回显提示创建普通账号，SQL 确认账号无站点管理权限。浏览器测试真实登录，公共注册关闭。HTTP 返回的首页和版本文件逐字节匹配包内 SHA-256，Chromium 加载 30 个包内脚本 | `cli.json`、`create.json`、`create-login-empty.png` |
| 创建第一个任务 | 从项目目录创建项目，再从看板新增任务。真实接口依次返回 `201`、`201`，看板与任务详情均显示该任务 | `create.json`、`created-on-board.png`、`create-task-detail.png` |
| 完整重启后回读 | 优雅停止应用和 PostgreSQL。重启同一 PostgreSQL 容器并启动全新应用容器，在全新 Chromium 上下文中登录后读回同一项目和任务。没有二次创建请求，SQL 中仍只存在一条任务。新旧应用均正常停止 | `read.json`、`retained-on-board.png`、`read-task-detail.png`、`result.json` |

本机证据目录为 `$L/install-first303c/`，同级的 `install-first303c.log` 和 `install-first303c.exit` 保存实际命令结果。早期 `303a` 的应用流程通过，最终以 `303c` 的强制 SCRAM 和数据库重启结果为准。`303b` 保留了夹具使用早期临时目录配置时的 PostgreSQL 启动超时。

本次验证范围为 Linux amd64 包、PostgreSQL 18.7 和 Chromium 1366 宽度。公开域名、反向代理 TLS、系统服务安装和外部邮件属于实际部署环境的另行验收项。

## 复跑

在具备 Docker、`nsenter` 和已安装 Chromium 的隔离实验主机上执行。需能进入本次容器的网络命名空间，且能把临时密钥文件属主设为应用用户。镜像和发行物须预先存在。每次使用新的证据编号。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/install_from_archive.py install-first303z
```

脚本退出时删除对应的应用容器、数据库容器、内部网络、临时密钥和解包文件，并在 `$L/install-first303z/` 留下状态、脱敏输出和登录表单、任务页面截图。
