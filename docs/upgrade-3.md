# 升级到 Astering 3.2.0

本页用于选择升级路径。请先阅读[完整操作步骤](rewrite/PRIVATE-INSTALL.md)、[切换和还原演练](rewrite/HANDOVER.md)及[回退说明](rewrite/ROLLBACK.md)。具体命令取决于原站点配置、存储和启动方式。

| 当前情况 | 应走的路径 |
| --- | --- |
| 空白服务器、没有旧数据 | [Compose 首次安装](../deploy/standalone/README.md)或[Linux 单机](rewrite/PRIVATE-INSTALL.md)。只有 `migrate status` 返回 `empty` 才能执行 `migrate init`。 |
| 3.0.x 或 3.1.x、PostgreSQL | 保留原数据卷与服务密钥，在恢复副本验证 3.2.0 的 `migrate up` 与 15/15 状态。[本次升级注意事项](release-3.2.0.md#已有站点升级) |
| .81、PostgreSQL `public`、本地文件 | 在独立恢复副本上完成下方演练，确认通过后再安排停写迁移。 |
| SQLite、MySQL、远端对象存储 | 先做[源数据转移](rewrite/SOURCE-TRANSFER.md)，核对数据库对象、文件清单、摘要和权限，保留原始介质。 |
| 更早版本或其他分支 | 先确认对应版本的升级路径与结构，建立可核验的 .81 基线。遇到未知结构时保留副本并停止写入迁移。 |

## 先证明数据可以还原

1. 记录原镜像、配置、数据库版本、运行身份、文件路径、服务密钥及额外加密材料。使用独立网络、新数据库和新文件目录。演练环境禁用外发、计划触发和真实模型调用。
2. 核对[正式发布页](https://github.com/KanameMadoka520/Astering/releases/tag/v3.2.0)的 SHA-256。原生包可用[归档验证工具](../tools/rewrite/distribution/package.py)检查对应提交和文件清单。Docker 部署用 `docker load` 导入镜像，先运行 `docker run --rm --network none astering:v3.2.0 version`。
3. 安排[停写和排空](rewrite/SHUTDOWN.md)。核对在途录音、模型、导出、附件和投递。停止全部写入方之后，取得同一时点的数据库备份和完整文件树，另存密钥、权限、反代与配置。保留数据库序列的位置和隐藏文件。先将备份还原到独立位置。
4. 将 3.2.0 程序的配置明确指向副本。依次运行 `migrate status`、`migrate activity`、`migrate audit`。确认来源结构、无其他业务连接、无预备事务且审计通过。再执行 `migrate up`，复查 `migrate status`、`migrate audit` 和 `doctor`。操作细节见[数据库迁移](rewrite/MIGRATION.md)。

## 切换前后分别验证

- 旧用户能登录。选择本人、共享和无权限三种访问情况，分别验证项目、任务、附件和撤权。抽查笔记、星图、历史、网盘文件和阿罗娜配置引用，检查文件内容和读写权限。
- 在副本上验证一轮恢复。确认可回退后再进行真实维护窗口。演练与正式切换有时间差时，需要重新停写、排空、备份、校验和恢复最新版本。禁止用过时副本代替正式数据。
- 旧部署的文件 UID、容器路径和代理端口可能不同。参考[旧站 Compose 扩展](../deploy/compose.astering3.yml)逐项核对。`deploy/standalone` 会另建数据库、密钥和文件卷，只供新安装。
- 一起切换服务和对应静态资源。检查 `/ready`、`/api/v2/info`、真实 HTTPS 入口、刷新后的深链接与已有设备登录。验证核心读写后，逐项核对自动化、提醒、邮件等后台任务，防止两个版本同时投递。

## 如需回退

已有受限的星图条目或休养生息数据时，相关向下迁移会拒绝删除表。回退到无法识别这些权限与内容的服务会带来数据风险。保留完整 3.2 数据库，优先使用兼容版本修复。

**开放写入是分界线。** 在尚无新写入且原库和原文件保持完整的情况下，可以按演练记录恢复原服务。新版本产生写入后，应重新停写，保全最新状态，在独立副本上验证向下迁移、数据兼容、文件和外发对账。只有确认新增内容完整保留，才可恢复旧服务。无法确认时保持维护，优先保全数据并修复。详见[备份与回退](rewrite/PRIVATE-INSTALL.md)和[回退期间的写入归属](rewrite/ROLLBACK-OWNERSHIP.md)。

Android 由用户在系统安装界面单独升级。服务器更新不要求卸载客户端，升级前请先保存未提交的录音和草稿。
