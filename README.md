<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/public/images/brand/wordmark-dark.svg">
    <img alt="Astering" src="assets/public/images/brand/wordmark.svg" width="300">
  </picture>
</p>

<h1 align="center">Astering 3.6.1</h1>
<p align="center"><b>Aster的AI集成工业系统</b><br>记录行动，让一路走来的点滴渐成星群。</p>
<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="https://github.com/KanameMadoka520/Astering/releases/tag/v3.6.1">下载 3.6.1</a> ·
  <a href="deploy/standalone/README.md">安装</a> ·
  <a href="docs/upgrade-3.md">升级</a> ·
  <a href="docs/architecture-3.md">技术架构</a> ·
  <a href="docs/build-3.md">源码构建</a> ·
  <a href="https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81">旧版 2.7.1-aster.81</a>
</p>

Astering 是面向个人和小团队的自托管项目管理与记录系统，基于 [Vikunja](https://github.com/go-vikunja/vikunja) 改造而来。你可以从一段口述开始，把想法整理成笔记，交给阿罗娜拆分任务，再从看板、日历和项目历史追踪进展。项目、附件和记录保存在自己的服务器上。是否使用模型、让助手读取哪些内容、允许它执行哪些操作，都由你决定。

![工作台将今日待办和项目索引放在可交互的海岸地形旁](docs/screenshots/3.0/workbench.png)

## 一份文件，用在多个任务里

把会议文档和设计压缩包拖进阿罗娜，告诉她「把这两个附件放到交付验收任务，指派给小林」。普通附件默认只传递名称、类型、大小和本次会话可用的编号。收到回执后，团队可以从任务或「网盘 → 项目文件」下载同一份原件。

需要稍后处理的文件可以先放进「暂存」。点开文件就能看到首次来源和现有用途。到「未引用」按类型筛选可整理的文件。仍在使用的原件受到保护，解除所有引用后才能回收。

保存餐食打卡后，从「休养生息 → 网盘里的餐食照片」查看全部图片。点开文件的使用位置可以回到那一餐。取消分享会停止好友从打卡读取照片。移除照片后，自己的网盘仍保留已保存的版本。

[网盘与项目文件指南](docs/drive-library.md) · [语音控制](docs/voice-navigation.md) · [3.6.1 发布与升级](docs/release-3.6.1.md)

## 用一组照片记一餐

在「休养生息」选中几张餐食照片，或继续拍照追加。保存后点击「阿罗娜分析」。当餐食可以辨认却没有称重时，阿罗娜会尝试用常见份量估算。照片过多时分批看，最后只发布一条整餐点评。也可以直接在聊天里让她把几张照片记到同一餐。

共享的模型换了型号，好友的默认助手和场景模板会跟着更新。共享方保留撤销权，接收人无需重新填写密钥。

[多图打卡指南](docs/wellness.md) · [共享模型](docs/ai-connection-sharing.md)

## 一起写笔记，随时看清谁改了什么

在「笔记」里打开一篇文档，点击标题下的「共享」，输入完整用户名并选择「查看者」或「编辑者」。新旧笔记默认都归个人所有。共享前请确认你愿意让对方看到已有和后续的正文、原始转录。

- **一起写**　输入时可看到协作者和光标。不同位置的修改会自动合并。若两人同时改写同一段，页面保留本地草稿并让你比较两版。
- **各自听写**　在「转录 · 听写」里选择自己的连接。已保存的分段标有录入人。阿罗娜整理的草稿仅自己可见，加入正文后大家才能看到。
- **回看贡献**　点击「协作记录」查看谁在何时改了什么。在团队星图，打开条目即可看到作者、最后编辑人、可见范围和版本历史。

[共享与共同编辑指南](docs/shared-writing.md)

## 换设备，沿用同一套偏好

在阿罗娜点击「新建对话」，或打开历史对话继续提问。没有明确选择模板时，新一轮使用账号默认模板。未设置账号默认时使用「全权限」。点击输入框旁的模板和模型按钮可以切换模板，进入「场景、权限与偏好…」可以保存自定义模板或设为默认。同账号的其他设备会同步已保存的模板、看板紧凑度、表格列、日历和星图阅读设置。

在「个人设置 → 常规与偏好 → 偏好云同步」查看同步状态。服务器只在同一账号的设备之间同步已保存的偏好。麦克风和通知需分别授权，未提交的草稿留在当前设备。[同步范围和冲突处理](docs/preference-sync.md)

## 饮食、饮水和睡眠，随手记下就能回顾

在 [休养生息](docs/wellness.md) 手动记餐、喝水或睡眠，也可以选「让阿罗娜帮我记」，发一张手机照片，加一句「午饭，另喝水 350 毫升」。核对后，一次确认分别记下这顿饭和这杯水。照片支持 HEIC 和 HEIF 静图，单张可达 30 MiB。

一键点评会用发起人的默认模型和偏好。日、周、月、季度、年和自选时段复盘支持比较两段时间的记录。你可以单独向好友分享饮食和饮水。睡眠和复盘始终只对本人开放。

| 饮水、饮食和睡眠对照 | 夜间休息和小睡 |
| --- | --- |
| [![逐日查看记录，选择参与复盘的指标](docs/screenshots/3.2/review.png)](docs/screenshots/3.2/review.png) | [![按醒来日期查看睡眠时间和趋势](docs/screenshots/3.2/sleep.png)](docs/screenshots/3.2/sleep.png) |

截图使用模拟记录。可使用下方发行包或[从源码构建](docs/build-3.md)。已有站点请按[升级说明](docs/release-3.6.1.md)核验备份和数据库状态。

## 获取 3.6.1

| 我要做什么 | 入口 |
| --- | --- |
| 在新服务器部署 | [Linux amd64 Docker 镜像](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/astering-v3.6.1-linux-amd64.docker.tar.gz) · [Compose 新装包](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/astering-v3.6.1-compose.tar.gz) · [逐步安装](deploy/standalone/README.md) |
| 在 Linux 直接运行 | [Rust 可执行文件与完整网页](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/astering-v3.6.1-linux-amd64.tar.gz) · [安装与 systemd](docs/rewrite/PRIVATE-INSTALL.md) |
| 从 2.7.1-aster.81 迁移 | [升级、备份和回退](docs/upgrade-3.md) · [存储转换](docs/rewrite/SOURCE-TRANSFER.md) |
| 在 Android 上使用 | [下载签名 APK](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.0/astering-v3.6.0-aster.85-android.apk) · [连接站点、录音和通知](docs/android-client.md) |
| 阅读和复现这一版 | [源码快照](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/astering-v3.6.1-source.tar.gz) · [文件校验值](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/SHA256SUMS) · [版本说明](docs/release-3.6.1.md) |

**首次安装**使用 PostgreSQL 和独立文件卷。按[安装指南](deploy/standalone/README.md)校验并载入镜像，初始化空库，创建第一个账户。默认只在本机 `127.0.0.1:13458` 提供服务，注册和外发任务关闭。正式访问请配置自己的 [HTTPS 域名](docs/rewrite/REVERSE-PROXY.zh-CN.md)。

**已有数据**请先在隔离副本演练。保留数据库、文件树、加密配置、原服务密钥和权限映射。旧站升级走 `migrate up`，`migrate init` 只适用于确认为空的新库。恢复写入后回退必须包含新写入。

**Android 8.0+ · ARM64**　客户端版本为 `3.6.0-aster.85`。从网盘、任务或聊天下载文件时，使用系统文件选择器指定保存位置。第一次打开时手动填写服务器 HTTPS 地址。旧版可用头像菜单中的客户端设置检查更新，也可以安装上面的同签名 APK。正在录音时先保存再升级。可选本地识别模型在应用内另行下载。

## 从一段现场记录到一份完成的项目

下面用一组虚构的「沿海步道导览」资料展示真实页面。可以点击图片查看原尺寸。

### 01　把工作拆到可以执行

先把北段导览牌定稿设为父任务，在下面列出地名校对、间距调整和岔路核对。分组看板显示每一组的完成情况，聚焦一个任务组时仍能看到各项工作处在哪一列。需要快速扫过整个项目时，可以切回紧凑卡片。任务支持附件、评论、标签、时间安排、工时和关联关系。

[![带有四个栏目、父子任务和分组进度的项目看板](docs/screenshots/3.0/board.png)](docs/screenshots/3.0/board.png)

### 02　让计划和原始记录相互对应

| 跨项目日历 | 现场笔记 |
| --- | --- |
| [![整月安排及当天日程](docs/screenshots/3.0/calendar.png)](docs/screenshots/3.0/calendar.png) | [![笔记目录和现场记录正文](docs/screenshots/3.0/note.png)](docs/screenshots/3.0/note.png) |
| 查看某一天的安排，再切换到时间刻度核对现场工作的起止时间。可通过 CalDAV 连接日历客户端。 | 连续听写、保留带时间的原始转录，选择部分内容交给阿罗娜整理，或直接编辑正文。 |

### 03　交给阿罗娜时，说明范围

> 读一下我选中的现场记录。按路段列出还没核实的事项，对照「沿海步道导览」里已有的任务，只把缺项整理成建议。

阿罗娜提供「全权限」「仅对话」「查询与建议」「计划并逐项审核」「协助执行」「批量处理」六个内置模板。「全权限」开启项目与任务、星图、个人笔记和休养生息的读写，允许删除，免逐步审批，支持自动搜索和只读子代理。只想聊天时可选「仅对话」。**工具仍受当前账号权限约束**，MCP 连接须在当前对话独立勾选。聊天内容和必要的工具结果可能发送给所选模型，MCP 调用参数会发给所选服务。

- [阿罗娜与工具执行](docs/architecture-3.md) · [能力范围](docs/agent-tool-modules.md) · [共享连接](docs/ai-connection-sharing.md) · [MCP 与插图](docs/external-mcp-and-chat-images.md)
- [语音控制](docs/voice-navigation.md) · [笔记听写](docs/voice-notes.md) · [整理长文](docs/note-organization.md) · [定时自动化](docs/automations.md)

### 04　留下可追溯的过程

记录实际日期、打卡和归档轨迹。用项目保存点比较内容和看板布局，恢复之前先预览差异。恢复保留后续评论、真实打卡和当前成员权限。需要反复使用的原始文件可以从网盘附加到多个任务。删除聊天记录后，已经作为任务附件保存的图片仍由任务引用。

| 场景 | 深入了解 |
| --- | --- |
| 安排和回顾 | [日历](docs/calendar-v45.md) · [项目时间线](docs/project-timeline.md) · [完成与归档](docs/project-history.md) · [历史保存点](docs/project-versions.md) |
| 长期积累 | [星图](docs/compass.md) · [公告与打卡](docs/project-announcements-routines.md) · [附件归属](docs/attachment-retention.md) · [网盘管理](docs/drive-batch-management.md) |
| 协作与维护 | [多账户隔离](docs/multi-user-isolation.md) · [项目协作](docs/project-collaboration-tools.md) · [管理员手册](docs/rewrite/OPERATOR-GUIDE.zh-CN.md) · [安全报告](.github/SECURITY.md) |

## 3.x 的技术架构

| 目录 | 用途 |
| --- | --- |
| [`server/`](server/) | Rust 工作区。Axum 和 Tokio 处理 HTTP、实时会话与后台工作，SQLx 访问 PostgreSQL。服务端同时提供网页、REST API 和 CalDAV。 |
| [`web/`](web/) | Svelte 5、TypeScript、Vite。Three.js 提供按需加载的地形场景，静态和低动态模式仍能访问业务界面。 |
| [`server/crates/agent-runtime/`](server/crates/agent-runtime/) | 模型、语音和 MCP 协议适配。会话、身份和业务授权各有独立模块。 |
| [`android/`](android/) | WebView、同源桥接、录音、可选本地 ASR、通知与客户端更新。 |
| [`tools/rewrite/`](tools/rewrite/) | 旧接口对照、隔离迁移、离线封包、安装与恢复验证。 |

旧版 **[2.7.1-aster.81](https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81)** 的 Go 服务、Vue 网页和桌面端已独立归档。`main` 用于 3.x 开发，包含[生成的 SDK](sdk/)、[公共资源和翻译](assets/)及[兼容性资料](compat/v81/)。[Veans](veans/) 是独立的命令行客户端。

仓库根 Dockerfile 的构建上下文是**解压后的 Linux 运行包**。从源码开始请按[构建指南](docs/build-3.md)准备锁定的依赖和 Git 提交。

[架构图及源码索引](docs/architecture-3.md) · [贡献指南](CONTRIBUTING.md) · [问题反馈](https://github.com/KanameMadoka520/Astering/issues) · [旧版发布记录](https://github.com/KanameMadoka520/Astering/releases/tag/v2.7.1-aster.81)

## 致谢与许可

感谢 [Vikunja 与贡献者](README.upstream.md)提供项目管理基础，感谢 [YHMX](https://github.com/KanameMadoka520/YHMX) 提供工业平面设计、地形与交互参考。保留既有版权和来源记录。

项目代码按 [AGPL-3.0-or-later](LICENSE) 分发。YHMX 的代码、视觉素材与字体各有适用条款，其中部分视觉资源采用 CC BY-NC 4.0。公开版阿罗娜采用[原创轨道头像](assets/arona/README.md)。复用时请查阅[素材清单](docs/rewrite/ARTWORK.md)、[组件与署名](docs/rewrite/DEPENDENCIES.md)及[第三方补充说明](docs/license-evidence-3.md)。Linux 运行包在 `site/credits/` 提供对应清单和文本。
