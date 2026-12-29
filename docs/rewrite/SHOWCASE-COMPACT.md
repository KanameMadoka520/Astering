# 公开日程的窄屏大字号操作

执行书 §06 和 §12 的匿名访问复验。使用独立 checkout 的冻结提交 `96bb981b334f2896a221df11cbdd3012bacc4bd8` 与 `opt297`，候选只叠加公开日程两个组件。隔离 Rust 实际发布、读取和撤下合成日程，匿名浏览器使用纽约时区，页面仍显示发布方的北京时间。320×768 中文和 390×844 英文使用 200% 根字号，另测 390×844 中文和 1366×900 英文普通字号。

## 问题与修正

320 放大场景中，旧页的标题、时区、日期范围和作者说明可逐项阅读。Chrome 和 WebKit 的第一个日期格始于第 875 CSS 像素，Firefox 始于第 871 像素，均在 768 像素首屏之外。390 英文放大后，日期格的下部也超出首屏。原日期格把月日拆到两行，320 中文还会把「全部」按字符折行。Firefox 在滚动后的日期区能够实际选择日期、翻周和切换时段。

窄版芯在时间范围与作者说明之间加入原生「查看日程」页内链接。键盘激活后焦点落到带名称的日期区，继续 Tab 可选择具体日期。链接最低 44 CSS 像素，作者标题、北京时间、日期范围和说明保留完整文字。日期格依可用宽度调整列数，窄版使用等宽数字特性，整个月日和「全部」保持单行。日期、星期、事件与可联系刻线仍各有独立可读位置。390 普通字号和桌面沿用原版布局。自定义版式与作者嵌入预览沿用自身入口。

| 视口与字号 | 基线首屏内的日期格 | 候选首屏操作 |
| --- | --- | --- |
| 320×768 中文 200% | 第一格顶部为 y871–875，需向下滚动 | 链接顶部 y400，高 50–52 CSS 像素。激活即移到日期控件，两次激活可从首屏选定具体日期。 |
| 390×844 英文 200% | 第一格 y739–883，部分在首屏外 | 链接顶部 y323，高 47–48 CSS 像素。四列日期可在定位后完整读到。 |
| 390×844 中文 100% | 第一格 y335–397 | 直接使用日期区，未增加链接，第一格起止位置与基线相同。 |
| 1366×900 英文 100% | 第一格 y417–480 | 直接使用日期区，未增加链接，第一格起止位置与基线相同。 |

大字号用户仍可顺序读完说明后滚到日期区，新增链接占据的一行会使这条手动滚动路径略长。

## 浏览器动作与视觉核对

- Firefox 使用实际 Tab、Shift+Tab 与 Enter，检查首次定位到日期区后的文档焦点。Chromium 与 WebKit 的窄屏用浏览器触屏输入，用真实事件的 `isTrusted` 和 `pointerType=touch` 核对；桌面用鼠标。这三种都是独立浏览器测试，实体手机与系统级字号设置未覆盖。
- 访客由首屏定位日期区，选择实际发布的第二天，核对 10:00–11:00 的预约别名，实际翻到第八天并返回，再切换可联系时段并读到隐私说明。公开 JSON 只含允许公开的实际标题、忙闲和别名。每个访问保留同一个文档，浏览器只读一次同源匿名投影，零业务写入。作者撤下后独立匿名读返回 404。
- 既有 [匿名阅读专项](SHOWCASE-READING.md)同时验证图像必须单独同意才读取、失败后重试、先前允许的外图在离线恢复后需重新同意、撤下后清空旧内容。此组仍由原脚本运行。

## 复跑和证据

目录 `$L/showcase-compact/` 内保存源码提交、构建摘要、原始失败和每批退出码。基线 Chromium、WebKit 为 `before-a`，Firefox 首轮 `before-a` 的测试仅向前 Tab，无法回到位于日格之前的翻周按钮。改用 Shift+Tab 后的 `before-b-firefox` 在相同基线通过，并保留最初的画面位置数据。最终候选的 `build-release`、`tested-{firefox,chromium,webkit}`、`regression-release-{chromium,webkit}` 与 `static-release` 均以 0 退出。静态验证覆盖 14 项模型和日期测试，Svelte 检查为 0 错误、0 警告。

候选 `index.html` SHA-256 为 `9a017beaa3ed4e10b4a18c904b7a9ecd603ce203789b8ee17a29bf9f36c47780`，Vite 清单 SHA-256 为 `6b1f2a8b25279861cb25b45e0aa39bb30d0c21475f9b09e8f4d2ef1b5bc09d40`。`opt297` SHA-256 为 `01410da3a2cb118fcd0e6710c2838157a84daba414c1825b4f392f07e693ddae`。

| 复核画面 | 本地证据 |
| --- | --- |
| Chromium 基线，320 中文 200% 首屏 | [$L/showcase-compact-before-a-chromium/320-200-zh-CN-first.png](/opt/astering/worklogs/a3/showcase-compact-before-a-chromium/320-200-zh-CN-first.png) |
| Chromium 候选，320 中文 200% 首屏入口 | [$L/showcase-compact-tested-chromium/320-200-zh-CN-first.png](/opt/astering/worklogs/a3/showcase-compact-tested-chromium/320-200-zh-CN-first.png) |
| Firefox 候选，320 中文 200% 键盘激活并显示日期区焦环 | [$L/showcase-compact-tested-firefox/320-200-zh-CN-jump.png](/opt/astering/worklogs/a3/showcase-compact-tested-firefox/320-200-zh-CN-jump.png) |
| WebKit 候选，320 中文 200% 触屏已选择日期 | [$L/showcase-compact-tested-webkit/320-200-zh-CN-first-day.png](/opt/astering/worklogs/a3/showcase-compact-tested-webkit/320-200-zh-CN-first-day.png) |
| WebKit 候选，390 英文 200% 首屏入口 | [$L/showcase-compact-tested-webkit/390-200-en-US-first.png](/opt/astering/worklogs/a3/showcase-compact-tested-webkit/390-200-en-US-first.png) |

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=opt297
source "$L/pw-env"
for engine in firefox chromium webkit; do
  flock "$L/interactive.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
    tools/rewrite/showcase_compact.py "$L/showcase-compact/web-release" \
    "showcase-compact-check-$engine" "$engine"
done
for engine in chromium webkit; do
  flock "$L/interactive.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
    tools/rewrite/showcase_compact.py "$L/showcase-compact/web-release" \
    "showcase-compact-reading-check-$engine" "$engine" --reading-regression
done
```
