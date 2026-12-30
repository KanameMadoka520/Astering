# Android .78 原生协议与 Svelte 回归

[基础验收](ANDROID.md)覆盖多种视口、语音播放、设置入口和浏览器内的 WebMessage 替身。这里补充原 Android 工程的 Java 类直连 Rust 以及启动、恢复、换号时的状态变化。gate111 用全新的合成数据库、临时文件目录和仅监听 127.0.0.1 的 HTTPS/WSS 反代执行。Java 信任库只加入本轮临时证书，保留主机名校验。Chromium 接受回环自签证书，限制页面请求和 WebSocket 到同一来源。未连接真实账户、推理服务或设备。

## 证据

以下文件在实验室 `$L/board/native-proof/` 下。

| 运行 | 结果与边界 |
|---|---|
| `gradle-1.log` | Gradle 9.4.1 离线执行原 Android Debug Java 编译和单测。读取 `android/app/build/test-results/testDebugUnitTest` 中 12 个套件的 XML，共 78 项，失败、错误、跳过均为 0。原构建有 Gradle 10 弃用提示。 |
| `device-pre.log` | 修改前在已有待机序号时重新发起录音，明确收到前台服务启动回执，8 秒内界面仍显示“等待授权”。 |
| `web-after2.log`、`web-units.log`、`prettier.log` | Vite 独立产物构建完成，保留大分块警告。原生桥 15 项 Vitest 通过，改动的 Svelte 和 TypeScript 文件格式通过。 |
| `device-3.log`、`device-3.exit` | 修改后 5 组 JVM 和 5 组 Chromium 均通过，进程退出码 0。Android 版 OkHttp 在标准 JVM 探测平台时打印一次 `android.util.Log.isLoggable` 未模拟的回退提示，后续 HTTPS 与 WSS 实际完成。 |
| `web-types.log` | 同时进行的整站类型检查遇到 `web/src/editor/Editor.svelte` 的 6 个按钮类型错误。此次原生桥及 Recorder 未报错，整站结果以合入后的统一复验为准。 |

## 原客户端实际执行的路径

[Gradle 附加任务](../../tools/rewrite/native/device.gradle)读取原工程 Debug 单测的运行类路径。[同包 JVM 测试](../../tools/rewrite/native/DeviceClient.java)直接调用以下现有类，没有改 Android 包、依赖或签名。

- 两个合成人类账户通过真实 HTTPS 注册和登录。按 `NativeSession` 的报文刷新，使用原 `refreshCookies` 解析同值、限主机、Secure、HttpOnly 的 v1/v2 路径对。旧 Cookie 再用得到 401。原 `SessionFence` 与 `RecordingLease` 保持同一 SID 续期，拒绝旧代次、旧录音通知、换号与换站后的旧票据。换站只变更内存策略，没有连接第二个地址。
- 由原 `SitePolicy.liveURL` 生成 WSS 地址，OkHttp 按 `RecordingService.openWire` 的首帧结构发送 420 秒断点。本人无可用连接得到 `connection`，另一账户访问同一笔记得到 `note_unavailable`。没有上传音频。
- 离线分段以原 `OutboxCipher` 和本轮临时内存密钥做封装、还原，再使用与 `OfflineTranscripts` 相同的导入字段调用 HTTP。另一账户写入返回 404。同一 `client_id` 重发两次均为 201、同一分段 ID，正文只追加一次。空笔记的录音以服务器已有时长 0 为基准，录音偏移 8,420,000 毫秒，第一段时间为 8,420,000 至 8,421,000 毫秒，采集时间等于录音开始时间加偏移。
- 原 `NotificationApi` 申请、读取、轮换及撤销通知权限。相同安装号在两账户中独立。通知令牌读笔记返回 401，轮换前及已撤销的令牌都被客户端识别为认证失败。真实任务生成开始、到期、显式提醒，显式提醒覆盖该任务的日期推算。
- 原 `NotificationSnapshot`、`NotificationState` 与 `NotificationCipher` 使用上一步的真实快照。模拟单调时钟、启动次数和休眠，验证重新启动后旧时钟失效、关闭预览后缓存无标题、加密还原后不重投、迟到超过一小时的提醒不补发、24 小时后旧快照失效。

## 浏览器复现及修复

[回环页面脚本](../../tools/rewrite/native/lifecycle.mjs)使用 390 × 844 的 Chromium 浏览器、真实 Rust 登录及笔记设置，只模拟原生桥、生命周期和系统回调。脚本禁止网页另开麦克风。

- [原生启动回执](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java)中的 `connecting` 复用上一序号。只允许当前尚未被更新事件取代的启动回执复用，其他录音状态仍需递增。用户取消后迟到的授权回复无效。页面和全局麦克风占用状态共用站点、账号、SID、笔记编号及阶段校验。旧消息可以不含来源，显式空值或其他来源无效，令牌与离线事件也核对来源。
- 页面隐藏时不会发起新录音。模拟前台录音在隐藏期间结束、允许后台时丢失中间帧，再从状态查询恢复。通过合成状态检查 419 秒、420 秒重连、8,420 秒及 19 段进度显示。计时为注入值，不能推断持续录音时长、换线能力或设备稳定性。
- 模拟麦克风拒绝、通知拒绝、需要前台、未验证账户、待同步空间已满、本机保存失败、模型无法载入、推理失败及识别积压。对照 [录音组件](../../web/src/notes/Recorder.svelte) 的中英文提示，浏览器断言中文可操作提示。
- 预览和永久删除确认随当前离线状态失效，即使总数相同也须重新查看。再次确认只发一次清理。该保护覆盖网页已经收到的变化，原客户端没有提供按队列版本条件删除的协议。
- 收件箱跳转与无内容的通知同步指令均验证通过。退出后重新登录另一个账户，先前会话的笔记、通知、录音、离线消息均不能接管新页面。

## 本机复现

使用已有的[隔离实验室](../../tools/rewrite/lab)、已编译候选程序、[Android 缓存及依赖](../android-client.md)、本地 JDK、Gradle、Node、pnpm 与 Playwright Chromium。先设置 `ASTERING_LAB_DIR`、`ASTERING_TEST_PROFILE`、`ANDROID_HOME`，将本机 Gradle 9.4.1 加入当前 shell 的 PATH。

```bash
set -eu
umask 077
L="${ASTERING_LAB_DIR:?}"
B="$L/board/native-proof"
mkdir -p "$B/android"
export NATIVE_TEST_CLASSPATH="$B/classpath"
export A3_WEB="$L/board/bundles/nativeproof"
test -x "server/target/${ASTERING_TEST_PROFILE:?}/astering"
(
  cd android
  flock "$L/heavy.lock" env -i HOME="$HOME" PATH="$PATH" ANDROID_HOME="$ANDROID_HOME" \
    ANDROID_USER_HOME="$B/android" JAVA_TOOL_OPTIONS="-XX:ActiveProcessorCount=2" \
    NATIVE_TEST_CLASSPATH="$NATIVE_TEST_CLASSPATH" nice -n15 gradle --offline --no-daemon \
    --max-workers=1 -I ../tools/rewrite/native/device.gradle \
    :app:compileDebugJavaWithJavac :app:testDebugUnitTest --rerun deviceTestClasspath
)
(
  cd web
  flock "$L/heavy.lock" nice -n15 pnpm exec vitest run src/native --maxWorkers=1
  flock "$L/heavy.lock" env GOMAXPROCS=2 RAYON_NUM_THREADS=2 nice -n15 pnpm exec vite build --outDir "$A3_WEB"
)
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/native/device.py
```

[入口脚本](../../tools/rewrite/native/device.py)加 `--java` 可单独执行 JVM 组，不需要网页构建。加 `--browser` 只运行 Svelte 组，不需要 Gradle。每次恢复新的合成库、生成临时证书、停止进程并删除库和临时文件。

## 仍需真机

首次桌面测试时本机没有 `/dev/kvm`，当时的 SDK 缺少模拟器程序及系统镜像。该轮未启用 ADB、连接设备、创建或发布 APK。后来的[独立调试包与软件模拟器实验](ANDROID.md)记录了渲染失败及环境清理。桌面 JVM 没有实例化 Android Activity、前台服务、Keystore 或系统 CookieManager。桌面 Chromium 没有执行系统权限弹窗、真实 WebView、锁屏录音、音频采集和中断、模型下载或推理、硬件省电与 Doze、后台任务、真实重启、通知栏及角标。上述设备行为仍须按[安卓客户端](../android-client.md)和[安卓通知](../android-notifications.md)在受支持设备上验证。

## 独占设备的登录和返回验收

[设备命令](../../tools/rewrite/android_device.py)沿用[隔离 HTTPS 站点](../../tools/rewrite/android_lab_site.py)和[临时调试 APK 构建](../../tools/rewrite/android_lab_apk.py)。`.78` 的 `BuildConfig.DEBUG` 分支会启用 WebView 调试，但此前仿真即使出现调试端点仍未可靠渲染。这条验收采用 Android 公开的 UI 层级、系统返回和隔离站点响应；若设备的 WebView 没有提供所需的可读节点，结果会停在对应阶段，留待验证。[原生调试开关](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java#L439)

现场运行须已有明确授权的独占 Android 14 或 15 实验设备，单独的 ADB 服务已监听原隔离网络命名空间的 `127.0.0.1:5037`，并仅连接该设备。设备须已完成启动、仅有所有者用户、已开飞行模式且 Wi-Fi 关闭、没有非回环网络地址、没有现成转发或 Astering 安装和保留数据。用本机所有者可读写、其他用户无权限的常规文件保存获准的设备序号。只向命令传递该文件的路径。`space.pid`、`space.id`、临时根证书、匹配原生 ABI 的临时调试 APK、冻结 Web 构建和合成服务 profile 须已备妥。现场按既有隔离锁规独占运行。

```bash
export A3_WEB="$ASTERING_LAB_DIR/board/bundles/$LAB_APPROVED_WEB_BUNDLE"
tools/rewrite/lab run python3 -Bu tools/rewrite/android_device.py \
  --authorized-clean-device --serial-file "$LAB_APPROVED_DEVICE_FILE" \
  --variant arm64 --apk-sha256 "$LAB_APPROVED_APK_SHA256"
```

`--variant x86_64` 对应 `ephemeral-x86_64-debug.apk`，`arm64` 对应 `ephemeral-debug.apk`。命令校验 APK 指纹、签名、调试标记、精确版本和嵌入的实验根证书，确认设备 ABI。安装参数使用 Android 14 和 15 的 `-R` 禁止替换，转发仅添加带 `--no-rebind` 的 `tcp:8443 → tcp:8443` 回环映射。发出 ADB 命令前先核对现存服务协议版本及独占传输。转发和安装状态不明确时需现场审查。成功或已确认的失败清理只删除本轮取证可核对的转发和临时 APK。[ADB 命令](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/docs/user/adb.1.md) · [ADB 服务版本检查](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/client/adb_client.cpp) · [Android 14 安装参数](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android14-release/services/core/java/com/android/server/pm/PackageManagerShellCommand.java) · [Android 15 安装参数](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android15-release/services/core/java/com/android/server/pm/PackageManagerShellCommand.java)

验收先从原生空地址进入回环 HTTPS 站，确认连接并等待无脚本诊断页标记。然后同一地址切换到一次性合成站，由临时身份创建项目和专用任务，核对登录后站点身份及任务项目归属。设备经 UI 登录、从账户菜单打开原生设置并确认版本、回环地址和离线模型入口。随后打开专用任务、确认描述可读，按 Android 系统返回，核对描述消失、项目与任务恢复可见且进程相同。输入坐标由唯一控件当时的边界计算。输出为单行 JSON，包含系统 API、ABI、WebView 包及版本、阶段和清理状态。生成的合成口令仅在运行内读取，通过 ADB 标准输入交给已聚焦的密码栏；主机进程参数、日志及结果均不包含口令。设备序号和原始 UI 层级也不进入结果。

本轮只运行本地夹具，覆盖英文、中文 UI、错误站点、歧义控件、返回时进程重启、传输更换、已有包、清理归属和真实站点请求契约。复跑不需要设备、ADB、模拟器或服务。现场仍须验证设备上 UI 层级、TLS 页面、原生设置和系统返回，以及临时资源实际释放。

```bash
python3 -B tools/rewrite/android_device_test.py -v
```
