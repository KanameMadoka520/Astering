# Astering 3.0.0 · 2026 年 12 月 30 日

[正式发布页](https://github.com/KanameMadoka520/Astering/releases/tag/v3.0.0) · [新站安装](../deploy/standalone/README.md) · [旧站升级](upgrade-3.md) · [技术架构](architecture-3.md) · [English](../README.en.md)

## 这一版的变化

- 原有项目、任务和知识记录进入独立的 Rust 服务。单个 Linux 运行包同时包含可执行程序、网页、数据库迁移入口、许可证和组件清单。原生数据库使用 PostgreSQL。
- 网页由 Svelte 5 与 TypeScript 实现。工作台提供地形和列表入口，看板切换卡片和父子分组，日历按时间展开日程。笔记、星图、网盘、项目时间线与历史保存点沿用已有业务边界。
- 阿罗娜的会话、模型传输、工具授权和后台执行在服务端分层处理。保留语音听写、站内语音控制、共享连接、MCP 和自动化。在线服务需另行配置。
- Android 客户端使用 `3.0.0-aster.82`。录音连接续期会核对原先选择的语音配置，保留手动连接服务器、可选离线识别和原生通知。旧版更新器通过[兼容发布](https://github.com/KanameMadoka520/Astering/releases/tag/v3.0.0-aster.82)发现同一签名 APK。
- 公开发行版采用[原创助手头像](../frontend/src/assets/arona/README.md)，保留上游版权、字体、图形与组件来源。在 `site/credits/COMPONENTS.json` 可核对打包依赖、对应文件和待核实的来源。详见[补充声明](license-evidence-3.md)。

## 下载内容

| 附件 | 使用方法 |
| --- | --- |
| `astering-v3.0.0-linux-amd64.docker.tar.gz` | `docker load -i` 导入 `astering:v3.0.0`。镜像含 Rust 程序和网页。 |
| `astering-v3.0.0-compose.tar.gz` | 首次部署配置与说明。另需上述镜像和 PostgreSQL 镜像。 |
| `astering-v3.0.0-linux-amd64.tar.gz` | 解压到独立目录，可原生运行或作为 Docker 构建上下文。 |
| `astering-v3.0.0-aster.82-android.apk` | Android 8.0 以上 ARM64 手机。应用 ID 为 `space.tcymc.astering`，版本码 82。 |
| `astering-v3.0.0-source.tar.gz` | 正式标签的源码快照。需复现提交级构建时请用 [Git 检出](build-3.md)。 |
| `SHA256SUMS` | 完整下载时运行 `sha256sum -c SHA256SUMS`，只下载部分附件时按文件名核对。 |

## 兼容和验证范围

旧版 SDK 的 369 项调用是[接口兼容基线](../server/contracts/sdk-v81.json)。此前的历史结果见[重写记录](rewrite/STATUS.md)。它们对应各自的环境与版本，升级时还需验证自己的权限、数据库、文件和外部服务。公开包的网页测试和 Android 本地单测、升级策略及签名检查均在本机执行。Android 真机 E037、E146 保留为[设备验收项](rewrite/ANDROID-DEVICE.md)，包括实际 WebView 和系统行为。不同手机的厂商后台策略和通知送达仍需实机确认。

新装示例默认关闭注册和外发作业。请用真实部署配置核对提醒、通知、邮件、Webhook 和自动化。网站升级后已有写入时，切勿直接用升级前的备份覆盖。
