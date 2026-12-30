# Astering 3.1.0

本次同时提供服务端和网页 `3.1.0` 及 Android 客户端 `3.1.0-aster.83`。Astering 基于 [Vikunja](https://github.com/go-vikunja/vikunja) 改造而来。原有品牌、字体、美术素材及第三方代码的许可继续适用。

## 这次更新

- [休养生息](wellness.md)支持饮食和饮水打卡、餐食照片、快速饮水与撤销。通过近 7 天、近 30 天、月历和年度热力图查看趋势和估算覆盖率。
- 记录默认私密。在设置中按完整用户名添加好友。单向分享可按人查看，互相开放后在同一个朋友圈一起打卡。允许对方发起模型分析是独立的选项。
- 阿罗娜用发起者的默认模型和偏好点评餐食，显示发起人、模型、日期、热量估算和建议。仅主动发起时调用模型。发起者可以删除评论。自己的统计优先取手填热量，相同餐食的重复分析只计一次，好友的估算不影响个人总量。
- 支持 GIF、动画 WebP 与 APNG。上传时保留动画，头像、任务附件、封面和网盘缩略图展示多帧预览。过大的媒体仍受解码和输出预算限制。旧文件只有静态内容时，需重新上传原动图。
- Android 桌面及启动图标更新为黑底黄星，支持系统单色主题图标。沿用应用 ID、签名和手动选择 HTTPS 服务器的流程。

## 下载安装

| 文件 | 用途 |
| --- | --- |
| `astering-v3.1.0-linux-amd64.docker.tar.gz` | 镜像 `astering:v3.1.0`，使用 `docker load -i` 导入 |
| `astering-v3.1.0-compose.tar.gz` | [首次安装](../deploy/standalone/README.md)配置，需同时下载镜像 |
| `astering-v3.1.0-linux-amd64.tar.gz` | 原生 Linux 运行包，含服务端、网页和组件清单 |
| `astering-v3.1.0-aster.83-android.apk` | Android 8.0 及以上 ARM64 签名安装包，版本码 83 |
| `astering-v3.1.0-source.tar.gz` | 发布提交的源码归档，复现构建可按[构建指南](build-3.md)检出对应标签 |
| `SHA256SUMS` | 五个文件的 SHA-256，全部下载到同一目录后可执行 `sha256sum -c SHA256SUMS` |

[主发布页](https://github.com/KanameMadoka520/Astering/releases/tag/v3.1.0)和[安卓更新渠道](https://github.com/KanameMadoka520/Astering/releases/tag/v3.1.0-aster.83)提供相同的签名 APK。已安装的用户请先保存草稿和正在录制的笔记，然后使用「客户端设置 → 检查更新」或直接下载安装包覆盖安装，无需卸载。首次连接请自行填写 HTTPS 地址。应用加载所选站点的网页，休养生息和动图预览需要相应的服务器版本。

## 已有站点升级

1. 在隔离副本上完成[升级演练](upgrade-3.md)。停写后备份并验证 PostgreSQL、附件目录、配置和原服务密钥能一起恢复。保留权限映射及文件属主。
2. 替换服务前，使用新程序在目标库执行 `astering migrate status` 和 `astering migrate up`。3.0.0 的 12 项迁移之后新增 0013 星图可见范围和 0014 休养生息。3.0.3 的 13 项迁移之后只需补齐 0014。已有数据的库禁止执行 `migrate init`。
3. 核对 14/14、`astering doctor`、`/ready` 和前后端版本。检查账号、文件、项目、星图授权及打卡权限，再重新开放写入。新表没有预置好友或示例记录。
4. 新写入出现后须保全最新状态。存在受限星图条目或休养生息数据时，相关回退脚本会拒绝删除对应表。不得靠恢复切换前的旧快照覆盖新增数据。详见[迁移说明](../server/migrations/README.md)。

## English

Version 3.1.0 adds a private meal and hydration journal, optional friend sharing, Arona analysis with the caller's model, interactive trends and animated previews. Android build 83 adopts the new star icon. Save your work and install over the existing app. Enter your chosen HTTPS server on first use. Both releases provide the same signed APK.

Before upgrading a server, verify a consistent backup and rehearse on an isolated copy. Pause all writers, use the new `migrate up` command on the existing database and confirm all 14 migrations. Check health and access before admitting traffic. Preserve every new write if you need to roll back.
