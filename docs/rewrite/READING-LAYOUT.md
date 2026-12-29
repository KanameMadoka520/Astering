# 阅读、目录与低屏验收

执行书第 06、12 章要求用户在不同画质、缩放和输入方式下仍能打开、操作、退出真实业务面板。本轮使用隔离 Chromium、临时数据库和合成账户、项目、任务、笔记、文件、文章。桌面 1366×820 使用英文原字号，平板 768×900 使用英文 200% 根字号，短横屏 667×320 使用中文 200% 根字号。触屏使用浏览器仿真。项目任务来自服务端，星图偏好回读来自同账号浏览器本地存储。

200% 指将页面根字号设为 32px。它会放大 `rem` 排版，CSS 视口仍保持所列宽高。这一轮没有实机、系统辅助功能字体缩放、浏览器整页缩放及真显卡帧时数据。此前 320/390/1366 和基础主题证据在 [笔记](NOTEBOOK-UX.md)、[网盘](DRIVE-FLOWS.md)、[星图](COMPASS-FLOWS.md)、[工作台](DASHBOARD-CHECKS.md) 和 [画质](SCENE-CHECKS.md)。

## pw262 对照

| 复现 | 可回读证据 |
| --- | --- |
| 667×320 200% 工作台可开地图设置、触按进入真实下一待办。首次打开时下一项在首屏外，日期数字只能看到上半部。 | `reading-layout-b.log`、`reading-layout-b/landscape-workspace.png` |
| 667×320 和 768×900 普通导航打开搜索后按 Escape，搜索关闭，焦点落回页面而未回导航按钮。独立打开并关闭导航本身可回焦。 | `reading-layout-b.log`、`reading-layout-c.log`、`reading-layout-b/landscape-navigation.png`、`reading-layout-b/landscape-quick-switch.png` |
| 笔记切到转录后，667 短屏的录音仪被挤成窄条。桌面把容器宽度依次设为 859.5、860、860.5、861、861.5px，暴露的同名标题数为 1、1、2、1、1。 | `reading-layout-b/landscape-note-reader-failure.png`、`reading-layout-d.log` |
| 667 短屏的网盘目录遇合成 503，重试按钮存在但触按超时。768 和桌面可用。 | `reading-layout-b.log`、`reading-layout-b/landscape-drive-retry.png`、`reading-layout-c.log`、`reading-layout-d.log` |
| 星图阅读偏好保存后丢失焦点，768 和 1366 直接复现。 | `reading-layout-c.log`、`reading-layout-d.log`、`reading-layout-c/tablet-reading-preferences.png` |
| 1366 工作台通过真实界面切精细、静态和节能。静态移除画布，键盘能选项目并保留实际下一待办。节能设置可在冷刷新回读。 | `reading-layout-d.log`、`reading-layout-d/desktop-map-{fine,static,eco}.png` |

## 候选版复验

`reading-layout-g-landscape-r.log`、`.exit=0` 对应 `gate261` 和 `reading-layout-g-web` 下的 667×320 中文。截图及尺寸数据位于 `reading-layout-g-landscape-r/`。

| 操作 | 结果与截图 |
| --- | --- |
| 打开工作台、地图设置和下一待办 | 200% 下日期与下一项并排，实际待办链接可见面积至少 85%。键盘打开地图设置，关闭回焦，触按待办打开同一任务，Escape 关闭。`landscape-workspace.png`、`landscape-map-settings.png` |
| 普通导航和快速切换 | 键盘依次分别打开、关闭导航和搜索，均回到导航按钮。随后触按导航里的笔记，进入已写入的笔记目录。`landscape-navigation.png`、`landscape-quick-switch.png` |
| 目录及编辑、预览、转录 | 新建对话框初始焦点是标题，Escape 返回新建按钮。无匹配筛选清楚显示。方向键切换正文和预览，实际渲染 Markdown 标题。转录支持滚动，展开钮可见面积至少 90%，可以触按展开和收起。`landscape-note-directory.png`、`landscape-note-editor.png`、`landscape-note-recorder.png` |
| 文件与失败恢复 | 触按长文件名打开正确文件编号和详情，Escape 回到文件卡，列表模式可切换。人为令目录首次 GET 返回 503，触按重试只发出一次真实 GET，同一文件恢复显示。`landscape-drive-detail.png`、`landscape-drive-list.png`、`landscape-drive-retry.png` |
| 星图库与长文 | 从目录触按打开长文。Escape 丢弃阅读偏好未保存改动并回焦，保存后冷刷新保持大字号。目录 Escape 回目录按钮，选择章节则转移焦点并滚入可见区。`landscape-compass-library.png`、`landscape-compass-reader.png`、`landscape-reading-preferences.png` |

768×900 英文 200% 七个分支通过，包含地图设置及真实任务详情、导航、笔记新建和正文/转录、网盘详情及失败重试、星图偏好及目录。`reading-layout-g-tablet-r.log`、`.exit=0`，可对照 `reading-layout-g-tablet-r/tablet-note-recorder.png`、`tablet-drive-list.png` 和 `tablet-reading-preferences.png`。首轮平板检查的普通文字定位同时匹配了正文标题和笔记标题，使用精确的章节名称复验。

1366×820 英文桌面通过同组操作及画质往返。五个笔记容器依序只暴露 H1、H1、H1、H2、H2。`reading-layout-g-desktop.log`、`.exit=0` 和 `reading-layout-g-desktop/desktop-map-{fine,static,eco}.png`。前一次桌面脚本等锁达到 100 秒即退出，该次没有运行浏览器。三档视口抽查的页面根节点、星图库搜索与结果容器、阅读文章布局均无横向溢出。

空账户的 667×320 中文 200% 从四个入口各自走真实空态。工作台显示没有待办，笔记空态说明至少 90% 位于首屏且新建弹窗可退出，网盘触按首次选择打开实际文件选择器，星图触按自定义选项进入建空间表单。`reading-layout-g-empty.log`、`.exit=0` 和 `reading-layout-g-empty/empty-{workspace,notes,drive,compass}.png`。调整前的空笔记截图为 `reading-layout-f-empty/empty-notes.png`。

## 复跑

在既有隔离实验目录加载 lab 环境后，以 `gate261` 或兼容候选二进制跑下列命令。每次使用未存在的证据目录。桌面画质分支使用 `heavy.lock`，单一触屏分支可使用 `interactive.lock`。

```bash
flock -w 100 "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/reading_layout.py BUNDLE reading-layout-check --profile desktop
flock -w 100 "$L/interactive.lock" nice -n15 python3 -Bu tools/rewrite/reading_layout.py BUNDLE reading-layout-short --profile landscape
```

可选 profile 为 `tablet`、`landscape`、`desktop` 和 `empty`。省略会依次执行全部分支。`--observe` 用于对照基线，保留单项失败并继续记录。严格验收应省略此参数。每次运行创建并迁移临时库，结束时释放；Playwright 拒绝其他来源请求，禁用 Service Worker，测试未开启麦克风、模型或真实第三方。证据只有合成内容截图、布局边界和断言结果。
