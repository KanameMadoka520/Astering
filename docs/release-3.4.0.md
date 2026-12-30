# Astering 3.4.0 · 一起写笔记，知道谁改了什么

[English](#english) · [使用指南](shared-writing.md) · [下载与校验](https://github.com/KanameMadoka520/Astering/releases/tag/v3.4.0)

## 这次更新

- **星图有了清晰的署名。** 在列表和条目详情查看作者与最后编辑人。详情直接提供可见范围和版本历史。新修订会标明谁编辑、归档或调整了可见范围，也会记录来自账号、API 令牌或阿罗娜的操作以及恢复来源。
- **在笔记标题下点「共享」。** 用本站完整用户名添加查看者或编辑者，授权可以随时调整。目录可切换全部、我创建的、协作中或共享给我。原有笔记维持私有，复制链接不会自动授权。
- **多人可以同时写。** 可看到在线状态和协作者光标，持续输入时定期提交。自动合并不同位置的修改，遇到冲突保留草稿，提供两版对照。协作记录按时间展示人员、变更片段和成员权限变化。
- **每个人用自己的语音与阿罗娜。** 「转录 · 听写」直接显示当前连接和录音选项。分段标注录入账号。个人模型配置和整理预览仍属于发起者，加入正文才会共享。撤权或改为查看者后停止录音写入。
- **手机上保留足够的操作空间。** 在窄屏上调整署名、共享操作和活动列表。断线字幕草稿可以独立滚动，已保存分段仍可选择。

## 共享前请确认

共享笔记包含当前及以后新增的正文和全部已保存的原始转录。只需要共享整理结果时，请把整理后的文字放入新笔记。协作记录从本次授权开始可见，仅保留短摘要和有限的同步变更。请在关闭页面前确认草稿已同步。旧星图版本只展示能从已有记录确认的信息。

## 安装包

| 文件 | 用途 |
| --- | --- |
| `astering-v3.4.0-linux-amd64.docker.tar.gz` | 可用 `docker load` 导入的公开镜像 |
| `astering-v3.4.0-compose.tar.gz` | [Docker Compose 首次部署](../deploy/standalone/README.md) |
| `astering-v3.4.0-linux-amd64.tar.gz` | 原生程序、网页及组件清单 |
| `astering-v3.4.0-source.tar.gz` | 对应提交的源码，参见[构建说明](build-3.md) |
| `astering-v3.1.0-aster.83-android.apk` | 已签名 Android 83，客户端版本保持不变，使用已有安装即可加载新网页 |
| `SHA256SUMS` | 以上文件的 SHA-256 校验值 |

## 已有站点升级

1. 请按[升级与恢复](upgrade-3.md)先在隔离副本还原数据库、文件和密钥。3.2.x 和 3.3.x 的结构为 15/15，本次包含迁移 `0016_shared_writing`。
2. 正式维护时先停止写入和后台任务，完成一致性备份并验证能恢复。运行新程序的 `migrate status`、`migrate activity`、`migrate audit`，确认来源与审计后执行 `migrate up`。已有数据库不能使用 `migrate init`。
3. 验证 16/16、`migrate audit` 与 `doctor`，核对原有笔记和分段、星图修订以及文件总量。已有笔记初始无共享成员。旧版的原始分段归属原笔记账号，历史来源不作推测。
4. 新版服务与网页一起部署。检查登录、普通成员可见范围、深链接和 WebSocket。切换期间仅运行一个写入版本。开放写入后请保留所有新增数据。已有协作或署名数据时不能直接降级，切勿用升级前的备份覆盖新的操作。

## English

**Shared notes and Compass attribution.** Share individual notes by exact username with a viewer or editor role. See active collaborators and cursors, compare conflicting drafts and review changes with their contributors. Each editor can dictate with their own speech connection. Personal model settings and organization drafts remain private. All saved transcript segments are included when sharing. Granting access does not reveal prior activity excerpts.

Compass entries surface their author, last editor, audience and revision history. New revisions record actions, sources and restore origins. Historical entries use the attribution available in the original records.

**Upgrade requires migration 0016.** Rehearse on an isolated copy. Stop all writers, verify a consistent backup and restore, run the preflight checks and `migrate up`, then verify 16/16, audit, doctor and service readiness. Existing notes remain private. Preserve all new writes if recovering. The signed Android build 83 is unchanged.
