# Astering 3.2.0

发给阿罗娜一张午餐照片，补一句「米饭半碗，另外喝了 350 毫升水」。在「休养生息」点「让阿罗娜帮我记」，核对照片、时间和水量，一次确认就能留下两条记录。手动打卡照常可用。

## 这次更新

- **对话打卡**　新增 12 个按需加载的工具，支持记录和更正餐食、饮水和睡眠，按日期查询汇总，比较时段并查看保存过的复盘。已有场景默认关闭。专用入口只开启新对话的休养生息读写，需要确认，不会修改全局设置。助手只能操作自己的日记。
- **睡眠**　记录夜间睡眠、小睡和其他休息，支持跨日、质量自评和备注。按起床日期归档，检查时段重叠。可查看近 7 天和 30 天的趋势。
- **阿罗娜复盘**　选择日、周、月、季度、年或自选时段。先看本站统计和上期对照，再决定是否纳入睡眠及生成建议。复盘保存当时的数字、模型、日期和下一步建议。饮食好友看不到睡眠和复盘。
- **手机拍照**　支持 HEIC 和 HEIF 静态照片，单张上限 30 MiB。普通聊天和餐食分析使用兼容 JPEG，网盘和任务附件可保留原件。处理旋转和 10 位照片，保留动图播放。相机视频和多帧 HEIF 序列不在本次支持范围。
- **重试与隐私**　新界面在模型接收方或偏好变化时要求重新核对。已提交的写入按请求编号去重，删除后迟到的相同请求不能重建原记录。

[图文使用说明](wellness.md) · [技术架构](architecture-3.md) · [源码](https://github.com/KanameMadoka520/Astering/tree/v3.2.0)

## 下载安装

| 文件 | 用途 |
| --- | --- |
| `astering-v3.2.0-linux-amd64.docker.tar.gz` | 镜像 `astering:v3.2.0`，使用 `docker load -i` 导入 |
| `astering-v3.2.0-compose.tar.gz` | [首次安装](../deploy/standalone/README.md)配置，需同时下载镜像 |
| `astering-v3.2.0-linux-amd64.tar.gz` | 原生 Linux 运行包，含服务端、网页和组件清单 |
| `astering-v3.1.0-aster.83-android.apk` | Android 8.0 及以上 ARM64 签名安装包，版本码 83 |
| `astering-v3.2.0-source.tar.gz` | 发布提交的源码归档，复现构建可按[构建指南](build-3.md)检出对应标签 |
| `SHA256SUMS` | 五个文件的 SHA-256，全部下载到同一目录后可执行 `sha256sum -c SHA256SUMS` |

[主发布页](https://github.com/KanameMadoka520/Astering/releases/tag/v3.2.0)和[安卓更新渠道](https://github.com/KanameMadoka520/Astering/releases/tag/v3.1.0-aster.83)提供相同的签名 APK。已安装的用户请先保存草稿和正在录制的笔记，然后使用「客户端设置 → 检查更新」或直接下载安装包覆盖安装，无需卸载。首次连接请自行填写 HTTPS 地址。应用加载所选站点的网页，休养生息和动图预览需要相应的服务器版本。

本次沿用刚发布的黑底黄星客户端 `3.1.0-aster.83`。已安装版本码 83 的用户连接更新后的站点即可使用新功能，无需重复安装。

## 已有站点升级

1. 按[升级说明](upgrade-3.md)在隔离副本上完成迁移演练。正式升级前停止写入，验证数据库、附件、配置、原服务密钥的备份能够一起恢复。
2. 使用新程序在现有数据库上先执行 `astering migrate status`，再执行 `astering migrate up`。3.1.0 只需新增 `0015_wellness_rest`。保留现有饮食好友授权，不预设账号。请勿对已有数据库运行 `migrate init`。
3. 核对 15/15、`astering doctor`、`/ready` 和前后端版本。反向代理给 multipart 留出头部空间。若兼容旧版 Base64 上传，建议将该站点请求体上限设为 42 MiB。单张文件仍按实际字节数校验。
4. 保留新写入。检测到睡眠、复盘、操作编号或超出旧上限的照片时，0015 会拒绝向下迁移。请使用兼容版本修复，不能用升级前的备份覆盖新数据。[迁移说明](../server/migrations/README.md)

## English

Astering 3.2.0 brings photo-based chat logging, sleep tracking and private reviews. Compare periods, inspect the figures and decide whether to include sleep before using your default model. Sharing meals never grants access to sleep or reviews. HEIC and HEIF stills up to 30 MiB work in chat and the journal. Keep the original in Drive or task attachments. The included signed Android build 83 is unchanged.

Verify a consistent backup and rehearse the upgrade on a copy. Pause writes, run `astering migrate up` on the existing database and confirm all 15 migrations. Check health and access before admitting traffic. Preserve every new write.

Astering 基于 [Vikunja](https://github.com/go-vikunja/vikunja) 改造而来。原有品牌、字体、美术素材及第三方代码的许可继续适用。
