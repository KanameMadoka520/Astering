# 星图和思想档案工作流复核

对照 .81 和候选前端。每个流程使用从隔离实验室 `reference` 复制的独立数据库，包含合成账号、旧版自带前端、候选 Rust 与全新网盘目录。来自两代的图像都以相同的合成素材生成。主索引和接口字段见[星图与写作工作区](COMPASS.md)，星图仪帧调度、资源回收和图册另见[星图仪专项](COMPASS-CHECKS.md)。

## 操作和画面

- 在编辑页保存条目时，已经打开的写作台会保留。首篇保存后进入它的编辑地址。操作区提供阅读入口。键盘保存当前条目后可在原正文位置继续输入。保存状态带上已提交的修订号。手机上，状态单独占一行，详情折叠在正文下面。标签接受回车和中英文逗号，输入法组合期间保持原键盘行为。
- 背景保存后停留在设置页，可以继续调焦或立即清除。焦点可以通过触摸取样，也可用方向键每次调整 5%，Shift 加方向键调整 10%，Home 回中。光标位置按画框尺寸计算，按钮名称报出实际坐标。重新打开时回读服务端设置。使用最新设置结束冲突后，保存按钮恢复到无待提交改动状态。
- 目录跳转到正文标题后把键盘焦点交给该标题，阅读地址保持原样。减少动态偏好使用即时跳转。正文保留按空间鉴权的图像加载，导出的 ZIP 由浏览器下载，图片可以与授权接口返回的字节逐一核对。

## 分项实测

证据文件和 `.exit` 都保存在 `/opt/astering/worklogs/a3`。`legacy/` 和 `candidate/` 使用相同文件名保存对应画面。

| 范围 | 检查和证据 |
| --- | --- |
| E017、E019、E020 | `compass-flow-media-fix-c.log/.exit` 记录 .81 和候选在 390 像素一次选择格式、上传两张不同 WebP、逐项匹配 ZIP 中的内容和授权接口字节。选取网盘背景后核对焦点、保存、刷新、清除、空间修订冲突及原文件。`compass-flow-contrast-fix-c/` 保存 390 和 1366 的历史图片以及原始 PNG 字节对照。 |
| E018、E022、E024 | `compass-flow-editing-final-d.log/.exit` 的 .81 和候选都通过 320 像素本机草稿复原、真实 409、以已读远端修订重新保存、Ctrl+S 留在写作台、历史恢复和离线重试。附加的候选断言核对写作台和正文选区保持原位，并测试折叠详情、逗号提交、中文标签及去重。`compass-flow-editing-fix-c/candidate/failure.png` 保留早一轮焦点丢失实图，服务端新修订到达时短暂触发的冲突面板曾替换写作台。 |
| E021、E023 | `compass-flow-contrast-fix-c.log/.exit` 及截图覆盖两代 390 与 1366 的背景、正文、编辑、历史、搜索后刷新、清除后主题、暗色、目录键盘落点及实际 A4 打印。`compass-flow-contrast-fix-a/candidate/390-writer.png` 留下首轮状态栏被挤窄的画面。C 轮同名图显示移动版保存状态单独占一行。 |
| E025 | `compass-flow-permissions-fix-c.log/.exit` 记录对私人空间、条目、历史及原图请求的拒绝。具备资格的团队成员读图与写入，直接写设置被拒绝。移除会员后原图请求失败。候选保持阅读页打开，通过前台重新验证访问权并移除标题、正文和图片。 |

.81 在 Docker 内部地址上首次运行时缺少安全上下文的 `crypto.randomUUID`。最终对照通过只监听随机回环端口的 TCP 转发访问临时容器，保留原始 HTTP 请求与响应。Docker 网络变更曾导致资源请求收到 `ERR_NETWORK_CHANGED`，见 `compass-flow-contrast-fix-b.log`。启动器保留该轮记录。新测试遇到这个错误仅重做读导航并记录次数。

Firefox 和 WebKit 的候选对照同样在 390、1366 像素通过正文、背景、历史图像、目录落点、搜索刷新、暗色和 ZIP 下载，见 `compass-flow-contrast-final-firefox.log/.exit` 与 `compass-flow-contrast-final-webkit.log/.exit`。最终写作构建的清单 SHA-256 为 `d2a5079a00bc885fcb7c03ff6a72ef9c571ce9b54cfdf9c4266e94b943c7ef62`。

## 复跑

在已准备好的隔离实验室执行，构建名和取证目录使用新名字。复跑脚本为[隔离启动器](../../tools/rewrite/compass_flow.py)和[Playwright 流程](../../web/tests/compass-flow.mjs)。候选旧版的专项脚本仍可复验图册和星图仪。

```sh
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate116
source "$L/pw-env"
cd web
flock "$L/heavy.lock" nice -n15 pnpm build --outDir "$L/board/bundles/compass-flow-local"
cd ..
for suite in contrast media editing permissions; do
  flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run \
    python3 -Bu tools/rewrite/compass_flow.py compass-flow-local "compass-flow-local-$suite" chromium "$suite"
done
```

浏览器使用合成内容和固定回环服务。测试覆盖列出的操作，旧版规格表中的全部组合仍以原测试为准。触摸输入、离线和减少动态通过浏览器环境验证。物理手机、Android WebView、屏幕阅读器及打印机没有参加本轮实测。

| 旧版矩阵 | 可复验证据 | 本轮边界 |
| --- | --- | --- |
| E017 | `compass-flow-media-fix-c` 验证网盘背景选择、焦点、保存、重开与清除 | 旧根路径样式组合未逐项复演 |
| E018 | `compass-flow-editing-final-d` 验证草稿、409 后继续写作、Ctrl+S、历史恢复和离线保存 | 离线场景为浏览器网络中断 |
| E019 | `compass-flow-media-fix-c` 验证一次格式选择、两张 WebP 及 ZIP 条目字节 | 合成图未覆盖所有输入格式 |
| E020 | `compass-flow-media-fix-c` 与 `compass-flow-contrast-fix-c` 验证授权图像读写、正文和保留原件 | 采样为 PNG 和 WebP |
| E021 | `compass-flow-contrast-fix-c` 对照两个宽度的章页、暗色、背景和打印，另有候选 Firefox 与 WebKit 证据 | A4 经浏览器打印预览，物理打印机未测 |
| E022 | `compass-flow-editing-final-d` 验证新建、编辑和保存后连写；候选增测折叠详情、中文标签和去重 | 旧版编辑器全部输入法组合未测 |
| E023 | `compass-flow-contrast-fix-c` 验证搜索刷新、目录和主题 | 原规格中的 18 组路径未逐项重跑 |
| E024 | `compass-flow-editing-final-d` 与 `compass-flow-contrast-fix-c` 验证阅读入口、目录键盘落点及图片和历史 | 原规格中的 22 个阅读边界未逐项重跑 |
| E025 | `compass-flow-permissions-fix-c` 验证私人空间拒绝、团队编辑与撤权；背景设置见 `compass-flow-media-fix-c` | 团队角色按读、写、管理设置的实测关系覆盖 |
