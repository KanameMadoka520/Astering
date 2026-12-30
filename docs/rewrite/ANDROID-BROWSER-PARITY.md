# E037 与 E146 浏览器对照及设备边界

旧 E037、E146 使用 Playwright 在浏览器中注入 `window.AsteringNative`。HTTPS 请求转给合成站点和 API。两套断言都从网站已经打开开始，无需 Android 启动器、Activity 或系统软键盘。3.0 对照继续用同样的浏览器边界，HTTPS、认证和已授权业务数据使用真实隔离实例。[E037 旧用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/android-shell-layout.spec.ts) · [E146 旧用例](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/user/native-client-settings.spec.ts) · [旧桥替身](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/support/androidWebsite.ts)

## 浏览器能验收的断言

| 原用例 | 3.0 对照与补测 |
| --- | --- |
| E037 逐个进入常规、邮箱、会话、模型和存储设置。顶栏和正文可见，横向无溢出，正文距顶栏底部 0–24px，无安装提示。 | 继续用五个真实页面检查相同的几何与入口。另测顶栏起点与浏览器可用矩形的上边界对齐。 |
| E037 新建笔记，正文字段可见、能获得及离开焦点。三个视口各自运行。 | 验证真实笔记输入。另在同一 390 宽页面切到 844 横屏再切回，检查原正文节点、URL、顶部和输入焦点。 |
| E037 打开看板真实任务，窄屏详情上沿不超过 20px；浏览器返回重新对齐。复制对话框横向容得下，标题和正文相距最多 2px，可以取消。 | 继续针对实际对话框和已加载的任务正文比较，并确认回原地址、移除对话框、顶部恢复。 |
| E146 从手机会话或桌面账户菜单打开客户端设置。消息只含 `action`、`id`，地址、同一个正文输入和未发文字保留，能力探测一次。 | 保留请求形状、URL、原输入及文档断言。新增 `.78` 的 `foreground_required` 回执，确认中文或英文提示出现在仍然可用的菜单，恢复后重试，草稿没有发送。 |
| E146 普通浏览器及拒绝 `clientInfo` 的桥，重新打开菜单仍无失效入口。 | 两种降级再开一次菜单，恢复旧用例的能力查询计数和零打开指令断言。 |
| E146 错账号、SID、来源的事件不打开任务；正确事件读取任务，收件箱事件保留挂载的任务，只加载一次顶层文档。 | 保留实际 HTTP 读回和页面断言，逐个记录顶层文档请求。新增两名真实合成用户的记住、切换和回到原 SID，核对主题偏好和旧登录的通知在新身份下不生效。 |

移动会话的账户弹窗现在叠在导航抽屉上。旧 3.0 专项只按一次 Escape 就要求焦点到最初的导航按钮。gate270 的未改脚本在此停止，.81 及布局用例通过。更新后的测试分别检查第一次回到抽屉内的账户按钮，第二次回到会话导航按钮。[候选页面结构](../../web/src/shell/Shell.svelte#L1342) · [布局对照](../../web/tests/android-layout.mjs) · [设置、通知与账户对照](../../web/tests/account-flow-native.mjs) · [模拟桥](../../web/tests/android-website.mjs)

## 原生 Java 与设备证据

| 入口与边界 | `.78` 的实现及既有证据 |
| --- | --- |
| 首次选站及切站。 | 空地址由 `showServerForm` 初始化，`confirmServer` 规范化 HTTPS 并二次确认，`ServerSettings` 仅恢复显式选择。切站先清理原持久选择、会话、WebView 和浏览数据，回调仍属本次切换才保存新选择。已有 DEX、偏好存储和两回环站点 JVM 证据，软件仿真里也实际看到了空地址与确认。 [原生入口与清理](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java#L151) · [选站偏好](../../android/app/src/main/java/space/tcymc/astering/ServerSettings.java#L6) · [原生验收](ANDROID-ACCEPTANCE.md) |
| 网页失效与设置备用入口。 | 主框架连接错误、TLS 失败、渲染进程退出走原生 `showLoadError`。错误区提供重试、客户端设置。长按图标另有原生设置入口。已有仿真记录实际设置与渲染失败后返回。代码中没有单独的 `onReceivedHttpError` 回调，HTTP 网关错误页和上述原生错误区的交互需单独核对。 [失败面板](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java#L290) · [WebView 错误回调](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java#L485) · [启动器入口](../../android/app/src/main/java/space/tcymc/astering/ClientSettingsShortcutActivity.java#L7) |
| 设置与通知协议。 | 消息入口核对选中来源、当前 WebView、主框架及文档代次。`openClientSettings` 只请求弹出原生设置，在后台或已有互斥对话框时可返回 `foreground_required`。通知系统意图还需要可见 Activity、已验证会话及可用目标，之后才发带账号、SID 和站点的类型化消息。浏览器测试了网页收发和结果，现有 JVM 验证了会话存储与双站点隔离。 [桥绑定](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java#L435) · [命令](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java#L582) · [通知回调](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java#L1042) · [JVM 证据](ANDROID-DEVICE.md) |
| 顶部空白、旋转、系统栏和键盘。 | 宿主为系统栏、缺口和键盘预留空间后清除传给 WebView 的相应 Insets。配置变化重新请求 Insets 并保留 WebView。应用原生样式单独指定状态栏配置。无缺口的桌面模拟视口只测网页顶栏、正文、横竖尺寸变化以及输入焦点。 [Insets](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java#L113) · [Activity 配置](../../android/app/src/main/AndroidManifest.xml#L38) · [样式](../../android/app/src/main/res/values/styles.xml#L2) |

原生渲染仍是独立门槛。既有 Android 15／WebView 124 软件仿真甚至在无脚本页触发 SIGTRAP，Android 14 ATD／WebView 113 在收到 TLS 首页后退出渲染器。两份日志未确定崩溃原因。须在可用设备上验证应用内登录和通知回跳、错误页重试、切站后 CookieManager 和 WebStorage 的真实清理、系统栏与手势/三键导航、缺口、旋转与折叠、真实输入法打开和收起。网页 `AbortSignal.any` 兼容复验是独立的 API 缺失模拟，无法替代旧 WebView 渲染验收。[既有仿真记录](ANDROID.md) · [网页兼容](WEBVIEW-COMPAT.md)

已有仿真截图位于 `$L/device-lab`。`landing2.png` 是首启仅有示例占位的地址栏，`landing5.png` 是明确显示目标 HTTPS 来源的确认，`landing7.png` 是原生错误区，`landing15.png` 是其上打开的 `.78` 客户端设置，`landing18.png` 是切换至另一个合成回环入口时的确认。选站时的键盘可见于 `landing10.png`，该画面属于原生表单。

## 复跑和退出状态

本轮使用 gate270、pw272 和现有隔离跑具。每组分别启动 .81 与 3.0 的私有合成站点，在 Chromium 中测试。布局跑 320×740、390×844 和 844×390，设置、通知和同文档走查跑 390×844 与 1440×1000。切账号用例在 390×844 的候选侧执行。先载入隔离实验室及 Playwright 环境，再使用未存在的输出目录名。

| `$L` 下的运行名 | 双版结果与截图 |
| --- | --- |
| `account-flow-native-g270-parity-a-layout-320`、`account-flow-native-g270-parity-a-layout-844` | `.exit` 均为 0。候选正文距顶栏底部 0px，.81 在 320 宽为 16px、844 宽为 24px。各输出有设置、笔记输入、看板任务、复制和返回截图。 |
| `account-flow-native-g270-parity-b-layout-390` | `.exit` 为 0。相同笔记的 `article-after-resize-844.png` 与 `article-after-resize-390.png` 展示横竖切换。候选两次间距均为 0px，.81 为 24px、16px。 |
| `account-flow-native-g270-parity-a-native-390`、`account-flow-native-g270-parity-a-native-1440` | `.exit` 均为 0。`candidate/05-settings-foreground-required.png` 留档错误文案。手机另有 `candidate/06-second-account-light-display.png` 和 `candidate/07-remembered-account-dark-display.png`。 |

按运行名保存同名 `.log` 与 `.exit`。`account-flow-native-g270-baseline-native` 留档 3.0 原脚本仅按一次 Escape 的断言失败。`account-flow-native-g270-parity-a-layout-390` 留档 .81 回竖屏时还处于编辑器自动滚动位置的读数，B 轮在页面归顶后重新验证。

```bash
export ASTERING_TEST_PROFILE=gate270
run=account-flow-native-g270-repeat-layout-390
result=0
flock "$L/interactive.lock" nice -n15 python3 -Bu tools/rewrite/account_flow_devices.py \
  pw272 "$run" 390 --native --layout --isolated > "$L/$run.log" 2>&1 || result=$?
printf '%s\n' "$result" > "$L/$run.exit"
```

设置与通知去掉 `--layout`，输出名另取。布局在 390 宽继续测同页横竖切换，几何读数在每次旋转后从页面顶端测，以免把聚焦编辑器产生的滚动误作为排版偏移。本轮仅使用已运行的隔离数据库和已有构建及浏览器，未加载 Android 调试工具或新仿真环境。[共用跑具](../../tools/rewrite/account_flow_devices.py)

## 2026 年 12 月 29 日　c9d337c58 的真实 HTTPS 与模拟宿主

前端为 `pw342aqa`，清单 SHA-256 `41dddc6ae1c5777dbc99664f0871dbdba9de6fea892e94008db6c2cf7302a4f8`。后端为 opt324。以下复验在封闭测试网进行，使用浏览器、实际 Rust 服务和合成账户。登录、服务端会话、任务、笔记和撤权请求均走真实协议。WebMessage 由测试桥实现，系统 WebView、实际输入法、系统通知和后台录音保留真机待验。

1. `mobile-342qa-chain.log` 的 320、390、844 三组布局与 1440 桌面设置均通过。窄屏同一份文章在 390 → 844 → 390 后仍可继续编辑。390 换号原测试在新增「显示语言」选择器后同时匹配了两个下拉框。按控件名称区分主题与语言并确认两个控件都可见，`mobile-342qb-chain.log` 通过。两账号分别采用浅色、深色，切回第一账号的主题、会话和通知归属均正确，页面未重载。
2. `webview-compat-342qa.log` 仍在拦截原版整段历史请求，当前客户端已使用分段端点。现在根据实际 `/api/v2/info` 的能力声明，等待且只等待相应请求。`compat-342qb-chain.log` 的 Chromium、Firefox、WebKit 在原生支持与模拟缺少 `AbortSignal.any` 两种情形下均通过。离开笔记时中止未返回的正文请求，另一页退出时取消正在读取的对话，只通知宿主清理一次。第二个账号仍在同一文档登录，未看到旧内容。
3. `webview_compat.py` 新增 `--mode note-retry`。只在选用该模式的临时回环代理内，收到特定的实验标记时让笔记正文 GET 发生一次 503。浏览器记录响应是网关实际返回的 HTML。用户点击重试后由应用返回 200，另一标签页未提交的新笔记标题保持不变。换号后旧草稿不再可见，新身份访问原深链得到 404。除认证和记住账号外没有业务写入。`compat-342qc-chain.log` 的 Chromium、Firefox 和 WebKit 均退出 0。HTTP 错误恢复与系统级主文档网络故障各自验收。

```bash
# 在已载入 lab 环境和 Playwright 依赖的工作区执行。每次使用未占用的证据目录。
export ASTERING_TEST_PROFILE=opt324
run=webview-compat-local-$(date +%Y%m%d%H%M%S)
tools/rewrite/lab run python3 -Bu tools/rewrite/webview_compat.py pw342aqa "$run" --mode note-retry --engine chromium
```

[真机准备与操作](ANDROID-DEVICE.md) · [浏览器脚本](../../web/tests/webview-compat.mjs)

## 2026 年 12 月 30 日　横屏编辑和另一设备退出

归档提交 `81f68bdb73dd`，私有构建清单 `4693d4dd388134321df26fbee208b137c84f08b2b5a25dc4de91585543d2e0d1`。解出的 `pw353arelease` 配合 `opt351` 在一次性 HTTPS 站点完成 `mobile-353r-check`。13 组命令均退出 0。下列原生消息由测试桥发出，账号、会话和笔记操作经真实 Rust 服务和临时 PostgreSQL 库。E037 与 E146 保留[安卓真机](ANDROID-DEVICE.md)待验状态。

### 短屏与旋转

`mobile-352p-check` 原本也全部通过。目视发现 844 × 390 编辑区点按后，提示「点按顶部的保存」，按钮却在屏外。原检查只关注输入框焦点和横向溢出。补测 `account-flow-native-352pre-layout390`、`account-flow-native-352pre-layout844` 均复现。旧布局在低高度时把正文和转录操作区的起始高度都设成了 260 像素。现允许正文随视口缩短，并保留转录操作需要的高度。

- [重新检查布局](../../web/tests/android-layout.mjs)时，分别取控件上缘、中心、下缘的命中元素，检测祖先滚动或固定栏遮挡。该检查不会先调用会把控件自动滚进视口的点击方法。
- `account-flow-native-353r-layout390` 先输入中英文，选择一段英文，再保持焦点转到 844 × 390。确认同一选区后用中文和字母替换，点击保存，再从 API 核对正文。转回竖屏仍是同一个编辑元素。重新加载文档并在 568 × 320、667 × 375 和 390 × 844 下点按检查正文及保存按钮。直接横屏和 320 像素宽入口分别见 `layout844` 与 `layout320`。主栏与内容区 32 次测量的间隔均为 0。
- 横屏个人设置检查显示名称和新邮箱输入框。项目复制对话框打开时即可见默认权限和额外空间提示。勾选共享后实际加载用户、团队和链接统计，确认位置下拉框高度无变化。滚动查看共享说明，再撤销勾选并关闭对话框，本项未创建副本。

### 登录状态和重试

- [从本人的另一设备退出](../../web/tests/android-device-signout.mjs)使用两个独立浏览器环境和同一个合成账号。`353a-own-signout` 初次检查把会话标签和设备名称写错，未到撤销步骤。修正后分别在 `account-flow-native-353r-signout390` 与 `signout1440` 通过。管理端正常选择设备并确认，收到 204，自己的登录继续可用。被撤销端在下次刷新列表时收到 401，模拟桥转交的真实续期请求也返回 401，登录表单替换旧内容，桥仅收到一次清理指令。此时再递送之前的通知，旧收件箱不会打开。没有测量未发请求时的主动失效延迟。
- `account-flow-native-353r-settings390` 和 `settings1440` 复查客户端设置、返回、前台要求与通知。在 390 宽还核对换号、不同主题、未发送的草稿和焦点恢复。
- 三个引擎各执行 `webview-compat-353r-note-retry-*` 和 `webview-compat-353r-both-*`，分别覆盖真实 HTTP 503 后的手动重试，以及原生支持与模拟缺少 `AbortSignal.any` 两种条件。保留另一页未发送草稿，换号后不提供给新账号。核对跨标签退出中断在途读取，旧深链在新账号下返回 404。

在已设置实验室和 Playwright 依赖的独立工作区执行。每次使用新的证据名，示例仅列两个入口。

```bash
export ASTERING_TEST_PROFILE=opt351
run=account-flow-native-$(date +%Y%m%d%H%M%S)
flock "$L/interactive.lock" tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_devices.py pw353arelease "$run-layout" 390 --version candidate --native --layout --isolated
flock "$L/interactive.lock" tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_devices.py pw353arelease "$run-signout" 390 --version candidate --native --race --isolated
```

## 2026 年 12 月 30 日　fbfa0d57b233 的通知与重试

`mobile-355s-check` 有 12 组通过、1 组失败。1440 像素的设置流程在收到任务通知后，用 Chromium 的 Network.getResponseBody 再读正文时出现资源已释放错误。旧记录不计通过。更新用例后，`notice355-check` 在 390 和 1440 重新执行了两组设置和通知流程。现在要求目标源真实任务 GET 完成且返回 200、页面出现预期任务标题，并用独立请求核对任务编号和标题。原文档没有变化，重复通知未打开第二层收件箱，退出后旧通知也不能再打开页面。

本包最终证据使用 11 个独立成功记录和 `account-flow-native-355t-settings1440`、`account-flow-native-355t-settings390`，共 13 组。三种浏览器保留模拟 .78 宿主的会话切换、失效、转写 503 重试和未发送草稿检查。320、390、844 三组布局核对返回、复制和取消，390 另核对旋转后的编辑与服务端读回。Android 实机 E037、E146 保持待验证。
