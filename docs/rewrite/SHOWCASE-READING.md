# 公开主页匿名阅读

执行书 §06 和 §12 的本轮范围为匿名页面、公开 JSON、窄屏阅读、隔离正文和外图失败恢复。已有 .81 对照覆盖作者预览、投影一致、账号切换、授权撤回、断网和发布状态。较早的 WebKit 用例只核对账户设置、保存和草稿回读。本轮使用独立 Rust 服务和有布置内容的匿名页面。见 [原验收](SHOWCASE-FLOWS.md) 和 [发布协议](SHOWCASE.md)。

## 浏览器实测

隔离库保存合成项目和日程，真实执行设置、预览、发布、修改草稿后重新发布和撤下 API。访客浏览器只请求公开 JSON，时区设置为纽约。浏览器测试拦截固定测试域名并返回本地合成 PNG。隔离网络无外部路由，未知请求直接拒绝。

| 操作                               | 基线 `pw268`                                                                               | 候选                                                                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 320 CSS 像素、200% 字号浏览        | 无横向溢出。页眉重复显示网址，标题从第 236 像素开始，时间范围底端在第 808 像素             | 两浏览器标题从第 84 像素开始，时间范围底端在第 404 像素。保留栏目与仪表标识，320 下实测触按日期和键盘翻周                                                    |
| 默认不加载外图                     | 无外图请求。可见的坏图图标和长备用文字有裁切。沙箱根字号放大到 200% 后正文仍为 16 CSS 像素 | 无外图请求。隔离正文用普通文本保留完整说明，根字号放大后正文随之从 16 到 32 CSS 像素，无横向溢出。图片说明在浅色实测对比度 21:1                              |
| 首次加载一张正常图与一张截断 PNG   | 正常图可见。截断文件有 PNG 签名但不能解码，页面没有报错或重试入口                          | 正常图显示，坏图保留文字并报告失败，说明重试将访问哪些域名。重试只请求失败的图，保留键盘位置，全部成功后回到正文                                             |
| 发布规则的日期范围及隐私           | 原证已有忙闲和别名。联系时段从读取时刻算起                                                 | 真实确认八天的右端不含在公开期，前一日以及第九天零点任务不出现，选日期和翻到下一周使用同一匿名响应。草稿不改公开内容，撤下后当前页重读时清空标题、正文和日程 |
| WebKit 报告离线但真实同源 API 可达 | 隔离网络无默认路由。浏览器声明离线，应用未读取公开接口，停留在离线页                       | 首次和手动重试以真实同源读为准，HTTP 404/503 显示不可用。明确的离线事件立即清空当前正文与标题，恢复时重新读取并询问外图权限                                  |

公开期是从北京时间当天起算的滚动窗口。发布规则保持有效，发布者可以主动撤下。预览和匿名响应按各自实际生成时刻裁剪当前的可联系时段，后续时段和日程一致。`until` 是日程窗口边界。

Chromium 实际断网时先擦除显示内容。作者在访客离线期间撤下，访客恢复网络后真实收到 404，旧标题、正文和图片保持清空。两引擎另外独立派发离线事件，键盘重试可重新读取，已允许的图片不会自动重载。WebKit 在真实回环请求期间始终报告 `navigator.onLine=false`。公开响应和图片替身请求均未携带 Cookie、Authorization 或 Referer。

旧 `showcase-flow` 候选专项在当天联系时段内精确比对两次响应的当前起点，因服务器按时刻分别截取而在第 434 行提前退出。此轮新增验收只将各自等于 `generated_at` 的起点视作当时，未来时段仍逐个比对。原项目成员撤权证据见 [公开主页与日程脱敏验收](SHOWCASE-FLOWS.md)。

## Firefox 图片恢复与匿名权限

Firefox 155.0 使用与既有公开日程验收同源的 `pw310field` 和优化后端 `opt304`。320×768 触屏视口在 200% 根字号下没有横向溢出，日期格和翻周可操作。正文在隔离框内独立测试，字号为 16→32 CSS 像素，零横向溢出。等待同意时有两份完整文字说明、零外图请求。访客允许后，正常 PNG 解码为 480 像素宽，截断 PNG 显示失败说明并把焦点交给「重试图片」。说明的实测对比度为 21:1。Enter 重试只请求失败的图，重新解码成功后焦点回正文。[既有 Firefox 键盘与日期网格专项](SHOWCASE-COMPACT.md)

测试账户将另一个合成账户所有的项目加入真实公开日程，两项目的可公开别名在访客页面可见。项目所有者撤掉发布者的成员权限，发布者直接读项目被拒。原匿名标签页重新读取时收到 HTTP 503，旧标题、日程、自定义正文和图片框均清空。恢复成员权限后，访客用键盘主动重试收到 200，外图仍需再次同意。访客浏览器进入离线状态后，作者撤下公开页。Firefox 和 Chromium 恢复联网触发真实新读并收到 404，WebKit 经同一文档的可见性事件触发同源读取。两种错误响应均带 `Cache-Control: no-store`，响应正文、访客 DOM、`localStorage` 和 `sessionStorage` 均无旧公开文字和内部夹具标记。每个引擎发起 6 次公开 JSON 请求，以及 3 次获准的外图请求，其中一张图重试一次。请求均无 Cookie、Authorization 或 Referer。

Firefox 155.0、Chromium 153.0.8010.12、WebKit 26.6 使用相同断言均退出 0。结果、逐项检查和截图在 `$L/showcase-reading-310g-{firefox,chromium,webkit}`，外层日志及退出码使用同名 `.log`、`.exit`。Firefox 画面包含 `05b-image-description-320.png` 的失败说明、`06a-revoked-320.png` 的项目撤权、`06b-restored-320.png` 的恢复后重新征求同意，以及 `06-withdrawn-320.png` 的发布撤下。

## 单独复验

使用本机 Playwright、`opt304` 与 `pw310field`，每次创建空的临时数据库并运行迁移。浏览器只接测试的回环站点，外图为拦截后提供的合成字节。运行器记录后端 SHA-256 `1480bd37adc66f68d9e84e96f04132cec1d342b1423de98dedc9726076cfd648`，Vite 清单 SHA-256 `5d116ba9815c529cde7ac444f7ff8b22f3f089fb732174b161c0c4c52a617087`。证据目录名称每次唯一。

```bash
cd /opt/astering/feat-astering-3
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=opt304
. "$L/pw-env"
umask 077
for engine in firefox chromium webkit; do
  run="showcase-reading-check-$engine"
  status=0
  flock "$L/interactive.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
    tools/rewrite/showcase_reading.py pw310field "$run" "$engine" > "$L/$run.log" 2>&1 || status=$?
  printf '%s\n' "$status" > "$L/$run.exit"
done
```

早期 Chromium 和 WebKit 证据为 `$L/showcase-reading-g-{chromium,webkit}.log`，构建和类型日志为 `$L/showcase-reading-f-{build,type}.log`。基线为 `$L/showcase-reading-baseline-d-chromium.log`、`$L/showcase-reading-baseline-e-webkit.log`，使用 `gate263` 和 `pw268 --observe`。早期与本次截图中的 `02-schedule-320-200pct.png` 对照首屏，`03-schedule-desktop.png` 为 1366 CSS 像素的同一公开投影。本次字号通过各文档根字号模拟，实体手机、Android WebView、系统字体设置和实际外图站点未复验。[独立启动器](../../tools/rewrite/showcase_reading.py) · [浏览器脚本](../../web/tests/showcase-reading.mjs)
