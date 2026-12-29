# 核心页面画面与录像验收证据

2026-12-29 按《Astering 3.0 重写执行书》§04、§06、§12 审阅已存在的合成材料。下文 `U/` 为 `/mnt/data/astering-3-lab/`，`L/` 为 `/opt/astering/worklogs/a3/`。尺寸来自 PNG 头或 WebM 视频轨道，可能不同于测试设置的 CSS 视口。退出码从对应 `.exit` 原文件读取。浏览器未重跑，未读取运行日志正文、备份、密钥或真实资料。

图片证明指定时点有可复核画面，交互结果依据专项断言。录像时长含演示停留。三引擎成功按具体场景列出，离线画册可以打开也单独计。证据横跨冻结批次，发布判断还需要约定候选上的同场景复验。

## 按页面核查

| 区域 | 已核到的实际画面 | 仍需同场景验证 |
| --- | --- | --- |
| 登录、引导、账户切换 | `U/access-login-1366.png`（1366×840）；`U/access-register-320.png`、`U/access-authorize-320.png`（320×680）。`L/account-flow-openid-denied-f/candidate/00-access-declined.png` 和 `L/account-flow-openid-fallback-f/candidate/02-authenticated-local-calendar.png`（320×720）为授权拒绝和恢复。对应 `account-openid-focus-f-{denied,fallback}.exit` 为 0。 | 同一窄屏轮次串联表单首屏、验证失败、恢复／取消、键盘与静态低带宽。 |
| 工作台 | `L/dash113/journey/chromium/1440-home.png`（1440×900）、`320-unavailable.png`（320×640）。`L/reading-layout-g-desktop/desktop-map-static.png`（1366×820）有静态图。`dash113/visual-{chromium,firefox,webkit}.exit` 和 `failure2-chromium.exit` 均为 0。详见[工作台](DASHBOARD-CHECKS.md)。 | 同包 390 和 320 静态触屏选站、进看板、拖动、开详情及重载已补，见下表。移动端实体 GPU 待验。 |
| 普通导航、全局搜索、转盘 | `U/workspace-dial-1440-projects.png`（1440×900）、`U/workspace-dial-390-projects.png`（390×844）、`U/workspace-dial-320-projects.png`（320×568）；`U/navigation-retry-320.png`（320×900）；`L/reading-layout-g-landscape-r/landscape-navigation.png`（667×320）。`L/dial-266f.exit`、`dial-268c.exit`、`dial-268w.exit` 均为 0。[手势对照](VISUAL-COMPARISON.md)含中途、放手与减少动态。 | 同一候选下带焦点回归的三引擎短手势，实际 WebView 手势单列。 |
| 项目、看板与任务详情 | `U/167-1440-en-night-board.png`（1440×1000）及 `U/167-390-zh-night-board.png`（390×844）；`U/verified-sample-board-320.png`（320×805）为脱敏示例。`L/board-detail-layout-verified-firefox/320-200-en-reading.png`（320×720）、对应 WebKit 的 `390-100-zh-CN-reader.png`（390×844）为放大读正文和只读角色。详情三个 `.exit` 皆为 0。详见[手机详情](BOARD-DETAIL-LAYOUT.md)。 | 真实移动回执遗失、鼠标手动重拖与触屏拖动已复验。编辑和空态的前后图分属不同批次。 |
| 日历与近期 | `U/calendar-week-1366.png`（1366×844），`U/agenda-accessible-390-200-zh-CN-portrait.png`（390×800），`U/agenda-accessible-667-320-en-scrolled-last.png`（667×320）。`L/calendar129/calendar/webkit/390-week.png`（390×844）、`L/calendar129/calendar/firefox/320-restored.png`（320×640）。`calendar129/{visual,recovery}-{chromium,webkit,firefox}.exit` 均为 0。[近期专项](CALENDAR-UX.md)另有真实写入。 | 低高度和全部尺寸的场景覆盖并不一致。667 大字末条标题、时间和入口清楚，前一条只露一部分。 |
| 时间线与版本 | `U/history-2048-100-comparison.png`（2048×1070）、`U/history-320-200-restore-review.png`（320×640）及 `U/history-receipt-390.png`（390×844）。三宽连续录像含取消、实际恢复、保护点和保留评论回读。 | 录像只在 Chromium，其他引擎、实体设备和断线恢复同片未建立。 |
| 星图库、编辑、阅读 | `U/compass-editor-320.png`（320×690）、`U/compass-reader-390.png`（390×844）。`L/atlas122/journey/chromium/390-poster.png`（390×844）及 `StarLens-failed.png`（320×640）。`atlas122/fallback-chromium.exit`、`mobile-webkit.exit` 为 0。详见[星图验收](COMPASS-CHECKS.md)。 | 窄屏三维与静态切换、长文、返回定位已有连续录像。三引擎已补版本历史，三维触屏录屏未在 Firefox 同场复现。 |
| 笔记与录音 | `U/notebook-1366.png`（1366×820）、`L/reading-layout-g-tablet-r/tablet-note-recorder.png`（768×900）。`L/notebook-instrument-d-phone/04-live-reduced-motion.png`、`05-stopped-awaiting-final.png`（390×844）为减少动态和停表等待尾句。`notebook-instrument-d-{phone,desktop}.exit` 为 0。详见[录音仪](NOTES-INSTRUMENT.md)。 | 三宽视频是短录音、整理后入文。长静默、断线续接与末句已有专项截图／结果，仍待同一成片和三引擎核对。 |
| 阿罗娜 | `U/167-390-zh-night-chat.png`（390×844）；[审批录像](ARONA-BOARD-VIDEO.md)有审批中、局部更新及撤权拒绝三宽。近期[实断线复验](VIEW-RETRY-AUDIT.md)通过 WebKit、Chromium，Firefox 补有草稿保护。 | 近版三引擎输入、运行、恢复与低高度一起审阅。画面能否区分部分结果、恢复动作和未发稿需由实际动作核对。 |
| 语音控制 | `U/voice-control-ready-320.png`（320×730）、`U/voice-320-failure.png`（320×820）、`U/voice-restored-390.png` 和 `U/voice-time-390.png`（390×844）。`vvid1.exit` 为 0，成片只有浏览器画面，用合成输入。详见[语音](VOICE.md)。 | 旧片能证明选择与执行。最新语音定位中地址与目标标线、跨页收音释放、物理麦克风和移动 WebView 独立检查。 |
| 网盘与空间 | `U/176-1440-en-drive-empty.png`（1440×740）、`U/176-320-en-drive-selected.png`（320×740）、`U/drive-reference-390-usage.png`（390×844）。`L/drive-review-verified-webkit/05-list-failure-after-confirmed-server-write.png`、`06-list-recovered-reference-and-bytes.png`（320×640）显示清单失败后恢复。`drive-review-verified-webkit.exit` 为 0。 | 引用成片三宽；Firefox 与其他引擎一致的回收/撤权画面以及减少动态下的批量处理中尚未统一。 |
| 自动化与通知 | `U/automation-390-edit.png`（390×740）；`L/notice-journey270-final-automation-webkit/{automation-reminders,automation-receipt}.png`（390×780）。`notice-journey270-final-{automation,access}-{chromium,webkit}.exit` 均为 0，核对实际提醒、回执重试和撤权。 | 同场景运行中和失败到恢复的图不全，尤其 320 放大及 Firefox。实体系统通知单列。 |
| 设置与管理 | `U/management-overview.png`（1366×890）、`U/173-devices-320.png`（320×700）。`L/account-views-b-general.exit` 为 0，[设置及账户](ACCOUNT-FLOWS.md)有双宽读写和回滚专项。 | 普通个人设置和管理端的空态／撤权／错误恢复需各自记录，尤其高对比和窄高。 |
| 公开主页与导出 | `L/showcase-reading-g-webkit/02-schedule-320-200pct.png`、`05-image-unavailable-320.png`、`06-withdrawn-320.png`（均 320×768）；`U/transfer-390-preview.png`（390×844）。`showcase-reading-g-{chromium,webkit}.exit` 为 0。详见[匿名访问](SHOWCASE-READING.md)。 | [三引擎小屏阅读](SHOWCASE-READING.md)已含 320 双倍字号、坏图恢复、撤权和下线。导出预览不能代替最终分页成品。 |

## §12 专题录像

`U/action-review.html` 是全内嵌离线版，`U/action-review.zip` 解压后可单独打开 `index.html` 或播放 `media/`。两份包含 8 章共 25 段无声录像，其中 13 段可按字幕定位。内嵌版的媒体使用本地 Blob。Chromium、Firefox 和 WebKit 用实际解码、播放、字幕跳转、禁止外部请求的断言分别检查 25 段录像，并复查 320、390、768 和 667 横屏布局，另在解压后逐段复验。最终日志 `L/reel-315{h,i,j}.log`。初次 Linux WebKit 因缺少 GStreamer 音频输出和 WebM 解码模块退出。在隔离目录按软件包摘要解开插件，不修改主机安装。首版快速连续切片偶现媒体解码错误或超时，调整离线查看器切换影片时的视频节点生命周期、保留短暂的上一段 Blob，三引擎重测全部通过，使用软件解码。

下表为用户目录实际可打开的归档名称和封装尺寸。对照文件逐字节相同。复跑前仍应沿用来源文档绑定的二进制、前端和临时种子。

| 重点路径 | `U/` 中的成片与时长 | 原验收与片段边界 |
| --- | --- | --- |
| 工作台进入看板 | `dashboard.webm` 1440×900 / 14.80 s；`board-390.webm` 390×844 / 17.56 s | `L/dash113/video-chromium.exit`、`L/walk2.exit` 都为 0。桌面录到选站、三维／静态、详情和返回。390 旧片也从工作台进入看板。 |
| 看板拖动与打开详情 | `board-receipt-1366.webm` 1366×850 / 26.32 s，`board-recovery-{390,320}.webm` 390×844 / 21.88 s、320×640 / 23.80 s，`board-choice-390.webm` 26.36 s | [触屏与鼠标](FIELD-BOARD-TOUCH.md)的 314c、314d、314i、314j 均为 0。真实移动、丢回执核对、后续选栏、直达详情及刷新。另留 `board-track-1366.webm` 的未送达与重拖对照。旧 `board-1366.webm` 走菜单。 |
| 语音定位 | `voice-{1366,390,320}.webm`，依次 1366×820 / 15.24 s、390×844 / 13.80 s、320×640 / 13.64 s | `L/vvid1.exit` 为 0，和 `voice-browser-1cicl9aw/` 一致。展示设置、核对和进入笔记。旧冻结包、无声音。 |
| 阿罗娜局部修改 | `arona-board-review-{1366,390,320}.webm`，1366×850 / 30.76 s、390×844 / 29.44 s、320×720 / 30.56 s | `L/arona-board-video-review-b.exit` 及子目录 `checks.exit` 为 0，三份有中文字幕。审批、原位更新、未发草稿及撤权均有 API 断言。 |
| 录音入文 | `notes-{1366,390,320}.webm`，1366×820 / 10.88 s、390×844 / 10.48 s、320×640 / 10.64 s | 与 `L/notes-browser2/` 三份一致；`notes-browser2.exit`、`notes-browser2-media.exit` 为 0。[录音流程](NOTES.md)有实际 PCM 与入文。 |
| 星图阅读 | `compass3d-compass.webm` 1440×900 / 22.84 s，`compass-touch-{390,320}.webm` 390×844 / 19.80 s、320×640 / 19.36 s | [星图阅读](COMPASS-CHECKS.md)，桌面 `atlas122/video-chromium`、手机 `compass-touch-307c` 与 `307d` 均为 0。进入阅读、原位返回及静态降级。 |
| 网盘引用 | `drive-reference-{1366,390,320}.webm`，1366×844 / 17.48 s、390×844 / 16.72 s、320×640 / 16.72 s | `L/drive-preview-session-film293b.exit` 和子目录 `checks.exit` 为 0，真实选文件后设置任务并反向定位引用。 |
| 版本恢复 | `{1366,390,320}-version-restore.webm`，1366×850 / 34.72 s、390×844 / 37.32 s、320×700 / 37.00 s | `L/history-video-review-c.exit` 和子目录 `checks.exit` 为 0，三份有字幕。含取消、真实确认、恢复前保存点、回执和重新打开任务。 |

## 三引擎、构图与后续优先级

- 已核到有独立三引擎退出码的代表组为工作台版面、日历版面与恢复、看板详情。星图高阶降级代表组只有 Chromium、WebKit；匿名公开页图像失败、撤下在 `showcase-reading-310g-{firefox,chromium,webkit}` 均通过。各模块另有功能测试，不能把其他场景的通过当作截图组合完成。用户目录 `android-original-start.png`、`android14-start.png` 各为 720×1440；启动图和浏览器模拟均不足以验证实体 WebView 的键盘、触摸与 GPU。
- 既有工作台视口系列列明 320、360、390、430、768、844 横屏、1024、1280、1366、1440、1920、2560。`reading-layout-g-{landscape-r,tablet-r,desktop}.exit` 均为 0，保留 667×320、768×900、1366×820 的跨模块证据。星图另有 `L/atlas122/journey/chromium/layout-2560-1440-100-aurora.png`（2560×1440）。这些尺寸没有在每个页面和三引擎做完全组合。已抽看 320 大字详情、667 大字议程、390 暂停录音和 320 公开页，分别能判断读区、最晚任务、断线提示和首项安排位置。没有逐主题量测正文 4.5:1、关键图形和大字 3:1，保留独立对比度验收项。
- [YHMX 同手势对照](VISUAL-COMPARISON.md)两份退出码 `L/visual-comparison-{reference-a,candidate-c}.exit` 均为 0，参考冻结 `bf356537acc4a16eaa1f3c57a5946316db4f0755`。两边均为 1366×900、390×844 的本机 Chromium 软件渲染；`1366-map-drag.png`、`390-map-rest.png`、`390-dial-centre-drag.png` 在各自目录。同尺寸手机图中，参考让山系、长线和三个有地名标牌占据几乎全屏；候选把日期及黄色项目入口置顶，用短编号和引线把图撑在正文与待办之间。前者的地形更易完整阅读，后者给任务留出空间且在视觉上还原当前站。小屏候选的数字能分辨，站名需要对照项目或目录。按实际交互范围比较的拖动反向、静置、放手吸附和减少动态已有断言。看板、阅读页及录音仪目前主要是参考造型、候选图和专项交互三类材料，尚无同构图同手势的对应试验。
- 已交付的性能材料包含 `U/board-network.html`、`U/board-performance.html`、`U/board-detail-cpu.html`、`U/board-touch.html`、`U/calendar-timing.svg`、`U/calendar-flame.html`、`U/compass3d-timing.png`。软件 GL 的帧时间与真实设备显卡功耗、帧率仍分开。单帧快照、演示片长或旧批次测速不能代表当前版 P95。

后续优先做同一候选、同数据的三引擎跨模块截图。小屏取首屏、操作中、恢复、静态四图，大屏选同数据作对照。补亮、暗、星辰主题的正文、表单、状态与焦点对比度，并将真机单列。

## 静态复查

[元数据检查工具](../../tools/rewrite/screen_evidence.py)接受明确指定的 PNG、WebM 和 `.exit` 相对路径，读取 PNG 文件头、WebM 前 1 MiB 中的元数据和短退出文本。示例在仓库根执行。

```bash
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3
python3 -B tools/rewrite/screen_evidence.py \
  user:board-390.webm user:compass3d-compass.webm user:agenda-accessible-667-320-en-scrolled-last.png \
  lab:walk2.exit lab:atlas122/video-chromium.exit lab:visual-comparison-candidate-c.exit \
  lab:board-detail-layout-verified-firefox/320-200-en-reading.png lab:board-detail-layout-verified-firefox.exit
```
