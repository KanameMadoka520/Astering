# Android WebView 与候选 Web 的接线

基准为 [Android 2.7.1-aster.78](../../android/app/build.gradle) 与 .81 网站的配套协议。原生应用继续负责服务器选择、离线权重、通知、前台录音、语音合成和更新校验。此次仅更新 Svelte 客户端，未改动 Android 源码、服务器默认地址、签名或分发。手机上的入口仍在头像菜单 → 客户端设置 → 离线模型管理。普通浏览器保留原有网页录音与手动输入。

## 权限、会话和操作

- [桥接](../../web/src/native/bridge.ts) 只在同站 HTTPS 顶层、固定 `/api/v2` 和原生 `AsteringNative` 通道可用时注册。公开主页不初始化私人会话，分享身份不领取设备会话。初始登录接入账户 ID 与当前 SID。更新令牌先核对身份、SID、签发与过期顺序，仍由后端校验真实性。令牌只在会话闭包、SDK 与原生同步调用间传递。不会写入网页持久存储、链接或诊断。
- 原生与网页共用轮换凭据。登录接线后会话续期使用 `refresh`，一次只允许一个刷新请求。切换账户和退出时解除监听、中止待处理调用并发送 `clearSession`。原生 [NativeSession](../../android/app/src/main/java/space/tcymc/astering/NativeSession.java) 按 HTTPS 站点要求读取同名、同值、限路径、HttpOnly、Secure 的两个刷新 Cookie。候选 [Rust 写入位置](../../server/crates/identity/src/token.rs) 和 [HTTPS 专项断言](../../server/crates/identity/tests/identity.rs) 应一同保留。
- `clientInfo` 返回能力后才显示客户端设置。通知点击及录音通知点击只接受当前用户和会话。跳转限于收件箱、任务、项目、自动化、笔记转录的类型化 ID，不接受任意 URL。页面再按当前账户权限加载。相关缓存更新合并发送无内容的 `notificationsReadChanged`，最短间隔 30 秒。
- [录音状态](../../web/src/native/capture.svelte.ts) 对齐当前用户、服务器、笔记、SID、单调序号和显示阶段。进入笔记只探测已有状态，必须由用户明确开始听写。Android 走原生前台录音，不同时申请浏览器麦克风。后台选项仅允许原生在切页后继续，操作系统仍可能中断。在线录音按所选连接传送音频，设备本地识别只同步文字。打开录音设置可以切换识别方式、查看模型及待同步条目、复制文字、重试，永久清理需另一次显式确认。待同步清理范围为当前服务器和账户的全部笔记。临时字幕与导入回执分开，重复回执不会使计数累加。
- [语音播放](../../web/src/native/playback.ts) 默认不自动朗读，偏好随站点和账户隔离。手动点已完成回复可朗读。自动朗读仅适用于前台可见、已观察到执行中的最新回复。关闭对话、隐藏页面、切换账户、录音或选择停止都会中断语音。网页只选本地语音，Android 要求原生 `speechPlayback` 能力和同一 SID。朗读会跳过代码块、链接目标和图片地址。

## 实际端点

| 客户端用途 | 后端端点 | 验证边界 |
|---|---|---|
| 续期 | POST `/api/v2/user/token/refresh` | 受控 401 后从同一会话成功刷新 |
| 在线笔记听写 | WS `/api/v2/notes/live` | Android 同源首帧通过校验，无配置账户返回 connection。未访问云端模型 |
| 离线文字同步 | POST `/api/v2/notes/{id}/segments/import` | 重发相同 client_id 得到同一分段 |
| 授予后台通知访问 | POST `/api/v2/user/client/notifications/token` | 仅 client:notifications_snapshot |
| 读取通知 | GET `/api/v2/client/notifications/snapshot` | 账户快照含任务、提醒及通知列表，专用令牌读笔记返回 401 |
| 撤销后台访问 | DELETE `/api/v2/tokens/{id}` | 撤销后原通知令牌立即无法读取 |

## 复现

运行前应已建立 [隔离实验室](../../tools/rewrite/lab)，并在当前工作区编译 Rust 候选程序和 `web/dist`。以下命令使用本地 Playwright、Node 24、OpenSSL 和 Python。执行证据仅写实验室目录，禁止线上地址或真实身份。

```bash
cd web
L="$ASTERING_LAB_DIR"
export NATIVE_EVIDENCE="$L/board/native-check" NOTES_EVIDENCE="$L/board/notes-check"
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py node --input-type=module < ../tools/rewrite/native/test.mjs
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py node --input-type=module < ../tools/rewrite/notes/test.mjs
```

[回环浏览器脚本](../../tools/rewrite/native/test.mjs) 使用临时自签证书模拟 WebView 的 HTTPS 页面，仅将请求转给 127.0.0.1 的候选进程。WebMessage、设备模型、对话执行帧及声音回调由测试提供。网页登录、刷新 Cookie、通知授权、正文读写与文字同步使用真实 Rust HTTP。模拟 HTTPS 反代的上游公开地址是 HTTP，Secure 属性另由 Rust 配置测试和 Java 解析测试覆盖。

本机按 [Android 构建说明](../android-client.md) 校验离线缓存后，使用 Gradle 9.4.1 `--offline --no-daemon --max-workers=1 :app:compileDebugJavaWithJavac :app:testDebugUnitTest :app:lintDebug`。共执行 33 项任务，12 个套件 78 项单元测试，零跳过和失败。日志保存在 `$L/board/android-gradle1.log`，Gradle 报告了升级至 10 前需处理的弃用提醒。网页录音的独立回归覆盖 320、390、768、900、1366、2048 六种宽度，64 张截图和模拟音频断线重试见 `$L/board/notes20`。

本节记录最初的桥接检查。当时没有连接 Android 实机或模拟器，仍需在受支持设备核对系统麦克风权限、前台服务、锁屏、切换服务器与账号、系统通知和角标、离线模型下载及推理、音频中断、设备语音、WebView 文件选择及更新安装。这一阶段只验证编译、单测和静态检查。后文另记调试 APK 和软件模拟器实测。仍未发布新的正式 APK。

候选 `board/native22` 记录 30 张截图。TLS 回环中 390、320、768 横向、1366 四种布局均完成原生握手、录音及文字预览、主动清理、自动刷新、通知跳转、语音控制播报和越权事件忽略。320 宽另以合成 SSE 验证自动朗读只读新结果，重进不自动播旧消息，手动播放仍可用。1366 宽退出主动清理设备会话。普通 390 宽未见客户端专用入口。脚本未测真实 TTS 音色或设备音频。开发过程中曾观察到退出后多发停止朗读和 TLS 测试代理偶发加载失败，分别通过及时移除取消监听和避免提前销毁复用中的上游请求修正。

## E146 手机会话、客户端设置和通知抽屉

`account-flow-native-390-c/candidate/00-site-menu.png` 记录旧候选手机会话导航缺少账户入口。`account-flow-native-390-inbox-before` 与 `account-flow-native-1440-c` 记录通知点击卸载候选任务并转至完整通知页。.81 在同一任务页面打开抽屉。候选在移动会话导航复用账户弹窗，并对已通过账号、SID 和站点校验的原生收件箱事件打开当前页面的通知抽屉。主动打开完整通知中心仍使用原地址。

| 浏览器对照 | 可复验证据 |
| --- | --- |
| 设置与普通浏览器 | `account-flow-native-390-f` 和 `account-flow-native-1440-f` 双版走真实 HTTPS 页面，在已有会话草稿时发出一次只包含 `action` 和 `id` 的设置指令。保持同一文档、同一个正文输入和未发送文字。手机候选额外验证 Esc 回到会话导航按钮。普通浏览器和不支持设置的桥均无该入口。画面为各版 `01-native-settings.png` |
| 原生通知 | 同轮双版拒绝错误账号、SID 和站点的任务通知，正确通知读取真实任务，收件箱事件保持原任务及 URL，重复发出事件只显示一个抽屉。候选另验证手机聊天输入关闭后获焦、握手时收到的通知在界面挂载后出现、退出后旧账号事件无效。画面为各版 `02-notification-task.png`、`03-notification-inbox.png` 及候选 `04-inbox-during-draft.png` |

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_devices.py account-flow-native-f account-flow-native-local 390 --native
```

探针使用 Chromium 注入 WebMessage 门面，实际登录、任务读写和退出均经隔离服务器。模型设置指向未启动的回环端口，草稿无模型提交。1440 的 .81 遇到 `ERR_NETWORK_CHANGED` 后仅重试首次读取。两个版本均未连接实体 Android 或模拟器。`account-flow-native-build-f.exit`、`account-flow-native-type-f.exit` 和 `account-flow-native-unit-f.exit` 均为 0，Svelte 类型检查为 0 错误、0 警告，Session 与原生桥的 21 项单测通过。

## 2026-12-29　应用内子页与横竖屏位置

`account-flow-native-layout-320h`、`390h`、`844h` 使用 gate177 与 pw176，分别为 320 × 740、390 × 844 和 844 × 390。每组都与独立 .81 对照，全部退出 0。真实账号登录后，触摸进入常规、邮箱、会话、模型和空间设置，再新建笔记、聚焦并退出输入，打开看板任务、浏览器返回、打开复制项目对话框并取消。逐页检查目标在水平视口内、页面无横向溢出、无应用安装条、顶部间隔和标题、描述。各次页面主区域距离顶栏底部旧版实测 16px、候选 0px。移动端同时检查任务对话框上沿。另以 pw184 的 `account-flow-native-inbox-390h` 重跑 .81 与候选的设置及通知，均退出 0。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow_devices.py pw176 account-flow-native-layout-local 320 --native --layout --isolated --version both
```

可更换宽度和输出名。Chromium 模拟触屏；浏览器内注入与客户端同形的消息桥。没有模拟实体软键盘占用高度，亦未测真机系统栏或折叠屏。

部分复跑在容器网络接口增减时出现 `ERR_NETWORK_CHANGED`。可选 `--isolated` 给 Chromium 临时分配 Linux 网络命名空间，内部只留回环与同一空间内的一对链路端点，没有外部接口和网关。通过文件描述符把测试用的单个回环监听器交给父进程，仅转发到原来的临时站点端口，端到端 TLS 和应用响应保持原样。初次仅启用回环时浏览器判为离线，加入本地链路后又因地址探测触发接口事件，320h 之前的失败日志保留。该模式只用于 Linux 单源功能对照，计时及弱网性能仍采用常规网络。

## 2026-12-29　合成账号的触屏布局与麦克风

- `native-231b` 在 320 像素新建笔记时中止。测试直接将 .81 数据库副本交给 3.0，缺少创建回执表。修正 `tools/rewrite/account_flow_devices.py` 后，仅候选临时库先由相同 Rust 构建执行 `migrate up`。旧版对照继续用未迁移的独立副本。没有绕过回执保护。
- `native-231c` 320、`native-231d` 390 和 `native-231e` 844 横屏退出 0，gate224、pw231。后两档同时复跑 .81。候选的一般设置、邮箱、会话、模型、存储、笔记列表、新建正文、看板、任务详情和返回页首部测量间距均为 0。检查输入焦点、复制、取消和返回路径。HTTPS 站点、数据库和项目读写均为真实隔离实例。触屏、屏幕和客户端通道由 Chromium 模拟。
- [语音 E055](VOICE.md) 单独验证桥接和麦克风同页工作。真实系统 WebView、权限提示、软键盘和后台录音需独立验收。

## 2026-12-29　原生设备实验与未通过项

本机没有可用的 /dev/kvm。仅对独立回环网络命名空间中的一次性虚拟设备使用软件仿真。设备不接触业务账号，禁用快照，adb 服务也在该命名空间内。未修改客户端正式工程、正式签名、系统信任库或机器上原有 SDK。所有仿真时间均不计入产品性能数据。

- [独立调试包](../../tools/rewrite/android_lab_apk.py)把客户端工程与锁定依赖复制到新目录，离线构建。三天临时 CA 和两天 HTTPS 证书仅供测试。签发后移除 CA 私钥，只在一次性调试变体使用 [debug-overrides](https://developer.android.com/privacy-and-security/security-config#debug-overrides)。校验 APK 签名、没有私钥、仅预期 ABI 的真实 Sherpa JNI 库、根证书字节。原 .78 调试包 28,957,807 字节。带测试证书的 ARM64 包 28,959,435 字节，SHA-256 `ab69fea346128eac9bcb3bd98a32c9190e4031df5c7326066c1cbefb887ca2c8`。ATD 另用同一锁定 AAR 的 x86_64 变体，32,153,912 字节，SHA-256 `fbf211309838d467a8def805ab48361b83290888007e350f1dae97b443225a8f`。两次构建 12 组 78 项 JVM 测试均通过。包未发布。
- [独立站点](../../tools/rewrite/android_lab_site.py)核对命名空间身份及唯一回环接口，临时空库执行 `migrate init`，启用已知增量，创建一个非管理员。只向 127.0.0.1:8443 提供单一候选网站。设备内选此地址，以同一命名空间的 `adb reverse --no-rebind tcp:8443 tcp:8443` 连接。请求只记入口、资源、API 等类别。诊断参数 `A3_ANDROID_DIAGNOSTIC=1` 只发送无脚本小文档。测试站点最多存活四小时，退出后移除临时口令、数据库和文件。
- Android 15 Google APIs 35r9 上，纯软件模式的系统看门狗不断重启。仅此一次性设备延长看门狗，单核启用 [QEMU 虚拟时钟](https://www.qemu.org/docs/master/system/invocation.html)后启动。真实 ARM64 安装、启动空地址、选择并确认服务器、打开客户端设置和渲染失败后返回均有截图。WebView 124 渲染器反复 SIGTRAP。换用回环地址后收到 TLS 入口，独立无脚本首页仍触发同样的异常。API 36 未能稳定启动，标准 API 34 能安装，系统界面持续无响应。若干次结束模拟器后软件仿真进程退出码 139，不能算通过。
- Android 14 Google ATD 34r1 在 Emulator 37.3.10 单核运行，初始 `-icount shift=0,align=off,sleep=on` 完成启动，另试 CPU max 和官方[归档](https://developer.android.com/studio/emulator_archive)的 Emulator 35.6.11.0，归档 SHA-256 `2fe2b56fe93ce75e1d478a40162131381d911c355efeaedb54dd1e0d0897a5cf`。通过 UI Automator 获取原生连接框与信任提示。实际接收 TLS 首页，调试端点出现正确来源，WebView 113 渲染器随后在同一位置退出。禁用 JIT 或改用软件绘图也未解决。换为普通时钟或另一时间尺度时，APEX 未就绪，系统进程重启。证据不足以认定具体崩溃原因。
- `site1` 至 `site9` 均已关闭，最后一次 gate224、pw237。调试包与临时证书、虚拟设备和额外 SDK 已回收，日志与合成截图保留在隔离设备实验目录。应用内登录和 WebView 页面仍需独立验收。真实手机上的输入法、系统栏、通知点击、权限、长录音与离线推理都不能从浏览器桥接或 JVM 成功推断。
