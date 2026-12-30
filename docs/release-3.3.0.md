# Astering 3.3.0 · 偏好云同步与阿罗娜默认全权限

**在电脑上设好阿罗娜，在手机上打开新对话就可以用。** 登录同一站点的同一账号，网页和 Android 客户端会读取同一份已保存的模型、默认模板和显示偏好。已有的项目权限、模型共享和数据归属保持不变。

## 这次更新

- 在 **个人设置 → 常规与偏好 → 偏好云同步** 查看上次检查时间，主动获取更新或重试未确认的保存。
- 阿罗娜提供「全权限」「仅对话」「查询与建议」「计划并逐项审核」「协助执行」「批量处理」。新对话和重开的历史对话在没有明确选择时，都按账号默认模板开始新一轮。快捷提示只填入草稿，保留当前模板。点击 **恢复账号默认模板和模型** 可取消当前对话的单独选择。你可在 **场景与偏好** 把内置或自定义模板 **设为默认**。
- 未设置账号默认时使用「全权限」。它开启项目与任务、星图、个人笔记和休养生息的读写，允许删除，免逐步审批，支持自动搜索和只读子代理。工具仍受实际账号权限约束，MCP 连接在当前对话独立勾选，进行中的任务沿用启动时的配置。
- 同步工作台、侧栏、项目视图、看板显示、表格列、甘特图、日历、网盘布局和星图阅读设置。其他设备可以同时编辑不同字段。编辑中的表单保留草稿，遇到冲突可核对后保存。
- 语音控制、阿罗娜听写和笔记录音各自保留偏好。切换设备或更改连接后会核对模型与请求目标。麦克风和通知授权、自动收音与播报许可、离线模型文件留在当前设备。
- 新设备收到更新提示后，使用自己的登录会话读取设置。普通偏好消息不携带 API 密钥、原文或语音。网络中断时请保留当前页面，等待待同步的更改完成。

[同步范围、旧版导入和冲突处理](preference-sync.md) · [连接共享](ai-connection-sharing.md) · [语音控制](voice-navigation.md)

## 安装包

| 文件 | 用途 |
| --- | --- |
| `astering-v3.3.0-linux-amd64.docker.tar.gz` | 可通过 `docker load` 导入的本机构建镜像 |
| `astering-v3.3.0-compose.tar.gz` | [Docker Compose 首次部署](../deploy/standalone/README.md) |
| `astering-v3.3.0-linux-amd64.tar.gz` | Linux 原生运行包，含服务端、网页和组件清单 |
| `astering-v3.1.0-aster.83-android.apk` | Android 8.0 及以上 ARM64 签名安装包，版本码 83 |
| `astering-v3.3.0-source.tar.gz` | 发布提交的完整源码归档，见[构建指南](build-3.md) |
| `SHA256SUMS` | 五个文件的 SHA-256。放在同一目录后可执行 `sha256sum -c SHA256SUMS` |

[主发布页](https://github.com/KanameMadoka520/Astering/releases/tag/v3.3.0)和[安卓更新渠道](https://github.com/KanameMadoka520/Astering/releases/tag/v3.1.0-aster.83)提供相同的签名 APK。已安装版本码 83 的用户连接更新后的站点即可，无需重复安装。首次启动请手动填写服务器 HTTPS 地址。

## 已有站点升级

1. 按[升级说明](upgrade-3.md)在隔离副本上核对恢复。停止写入，验证数据库、附件、配置、原服务密钥的备份能够一起恢复。
2. 从 3.2.0 升级时，数据库保持 15/15，无需新迁移。较早的兼容版本先在恢复副本验证 `migrate status` 和 `migrate up`。禁止在已有库执行 `migrate init`。
3. 同步更新服务和网页，确认 `astering doctor`、`/ready` 与前后端版本。允许反向代理传递 WebSocket 升级及应用的自定义请求头。用两个独立浏览器确认同一账号的偏好更新。
4. 保留新写入。若从本版回退到 3.2.0，使用兼容的旧运行包连接当前数据卷。旧版不会显示新增的同步功能。请勿用升级前的备份覆盖新数据。

## English

Astering 3.3.0 syncs saved preferences across the web and Android. New and reopened chats use the account default for new turns unless you select another profile for the chat. You can set a built-in or custom profile as the account default. **Full access** is the built-in default. It enables reads, writes and supported deletions in Projects & tasks, Compass, Notes and Wellness with no step-by-step approval. It also enables automatic search where supported and read-only subagents. **Chat only**, **Ask**, **Review each change**, **Assist** and **Batch** are also available.

The current account’s permissions govern every operation. Select MCP connections separately in each chat. Work already in progress keeps its original settings. Other devices receive an account-scoped signal and reload authorized data. Unsaved input, temporary permissions and offline model files stay on the device. See the [sync guide](preference-sync.md#english).

The signed Android build 83 is unchanged. Upgrades from 3.2.0 keep schema 15/15. Rehearse on an isolated copy, verify a consistent backup and update the server and web assets together. Preserve current data on rollback.

Astering 基于 [Vikunja](https://github.com/go-vikunja/vikunja) 改造而来。原有品牌、字体、美术素材及第三方代码的许可继续适用。
