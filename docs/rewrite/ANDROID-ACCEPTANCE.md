# Android .78 离线打包与跨站验收

本轮保留[原 Android 源码](../../android/app/src/main/java/space/tcymc/astering)、工程配置与包名，使用合成用户在本机回环上验证 gate116。已从原工程离线生成并检查 Debug APK，运行同一次构建中的 Java 类，并单独验证本轮 Svelte 页面。未部署、签发正式版本、连接真实站点或操作设备。

## 证据

实验室目录为 `$L/board/android-acceptance`。原有[基础验收](ANDROID.md)与[Java 及 WebMessage 回归](ANDROID-DEVICE.md)按当时的构建保留。下列 APK 来自本轮临时工程，检查完成后只保留 Debug 包和日志。

| 文件 | 结果 |
| --- | --- |
| `check-3.log`、`check-3.exit` | 退出码 0。原工程 12 套件共 78 项，失败、错误和跳过均为 0。检查 APK、客户端升级策略、首次选择、旧文字、通知存储、双站点账号隔离、模型管理和 5 组原生协议。 |
| `app-debug.apk` | 本次包长 28,957,807 字节，SHA-256 为 `5b5bfabc9307afde78c696b344bfdfeb0910e72069abaa2e7b33c65e892e089d`。每次新建一次性调试密钥，重跑的摘要会变。文件仅保存在本机私有目录，不分发。 |
| `browser-1.log`、`browser-1.exit` | 退出码 0。以同一 gate116 搭配 `pw116-web` 跑完 5 组 Chromium 回归。浏览器中使用模拟原生桥。 |

Gradle 提示部分 API 已弃用且未剥离原生库符号。另以 `cmp` 和 `readelf -d` 核对最终包内唯一的 ARM64 JNI 库，与缓存 AAR 中对应文件字节一致，列出的动态依赖为 Android、日志、数学、动态加载和 C 系统库。记录见 `jni.log`。Android 版 OkHttp 在标准 JVM 探测到 `android.util.Log.isLoggable` 未模拟，会打印异常并回退到 JVM 实现。本次执行后续的双站点 HTTPS 请求、WSS 和持久化读回断言全部通过。

## 首次选择、升级与旧文字

- [APK 检查](../../tools/rewrite/native/apk.py)反汇编实际 DEX。`MainActivity.showServerForm` 传给 `serverInput` 的值为空字符串，点击后校验地址，再通过确认对话框选择站点。没有该选择时不会加载业务网页。[存储检查](../../tools/rewrite/native/desktop/StorageCheck.java)调用原 `ServerSettings`，全新首启、旧版只存地址而没有 `explicit_choice`、显式选择明文 HTTP、清除选择，四种情况都返回空。手动选择的合法 HTTPS 根地址经规范化后可重读。
- **包里存在一个绑定旧格式迁移来源的常量** `SitePolicy.LEGACY_OUTBOX_ORIGIN`。本次 DEX 中引用这个地址的方法只有 `MainActivity.checkLegacy`、`OfflineTranscripts.migrateLegacy`、`TranscriptOutbox.legacyStatus` 和 `TranscriptOutbox.migrateLegacy`，均检查地址相等。它不提供默认、预填或回退站点。原生界面还要求已验证的身份和单独确认。应用在前台可另行检查 GitHub Release 更新，该检查独立于业务站点。本次没有启动 Activity，也没有向旧站点、GitHub 或模型源发请求。
- 以合成密钥和原 `OutboxCipher` 写入一条 .65 格式的待同步文字。其他站点、相似域名、不同端口和不同用户无法领取。模拟在迁移前或新文件写完后会话失效，保留原件，再试后只有一条可恢复的分段。新格式以站点和账号共同区分，其他站点或其他账号不能读、删或清空此文件。这一步只在临时目录操作，旧来源仅用于内存中的相等判断。
- 从本次 Debug 包计算真实大小和摘要，构造本机 Release 元数据。原 `AndroidUpdatePolicy` 对已装版本 77 返回候选 78，对 78 和 79 都不提示，换成其他下载来源后拒绝。原工程单测覆盖草稿、预发布、错误命名、缺少或不合法的摘要及下载跳转域名。实际 DEX 中有包名、递增版本、签名一致性和系统安装权限检查。没有通过线上渠道下载、覆盖安装或验证正式签名。

## 两个独立 Rust 站点

[回环实验](../../tools/rewrite/native/session.py)从同一合成样本还原两个独立临时 PostgreSQL 库，分别启动原 gate116 二进制和仅监听 `127.0.0.1` 的临时 HTTPS 服务。两站的用户和笔记编号相同，账号、会话、正文、文件及端口各自独立。Java 进程的临时信任库只含两个本轮回环服务的公开证书，保留主机名校验。合成令牌通过标准输入传给进程，日志中不记录令牌或正文。

[SessionCheck](../../tools/rewrite/native/desktop/SessionCheck.java)实际调用原工程的 `NativeSession` 和 `OfflineTranscripts`。其 HTTPS 刷新、后台同步、重试调度和分段回执解析均来自本次 Debug 类。测试以桌面对象模拟 Android 的偏好、Cookie 保存和回调、主循环、私有文件及临时内存密钥库。异步存储和 HTTP 仍由原客户端工作线程执行。此处模拟的是 Android 系统回调，不包含实际 WebView 和系统 CookieManager。

1. 甲站登录后原生刷新成功，两个路径的 Cookie 都被相同新值替换。切换为甲站另一用户，再让首个账号的末尾分段迟到写入，第二个账号看不到该分段，清空自己的队列也不影响原件。
2. 将首个账号先前的令牌与当前账号 Cookie 混合，原生刷新后身份不一致，会话被清除，读取队列得到 `authentication`。保留原分段。
3. 切换到乙站的同编号账号。乙站不能迁移遗留数据或列出甲站队列。保存乙站分段后，等它实际取得匹配的服务端回执并移除本地文件，甲站文件仍保留。
4. 重新登录甲站本人，待同步文字自动上传。独立 HTTP 回读两库，两个笔记各有且仅有一条本端分段，`client_id` 与文字一致，正文各追加一次，没有对方或 .65 的文字。两个新来源都不能消费同编号的旧格式样本，密文逐字节不变。
5. 再次切换时模拟清理失败，随后补到的旧成功回调不会重选站点。当前站点、持久选择及会话都为空。

## 包内容与其他能力

| 项目 | 本轮实际证据 |
| --- | --- |
| 版本与完整性 | `space.tcymc.astering`，`2.7.1-aster.78`，版本号 78，最低 API 26，目标 API 36。`apksigner` 核对单个临时 Android Debug 签名与 v2 签名有效性。`zipalign` 和 ARM64 JNI 的 ELF 加载段通过 16 KiB 对齐检查。 |
| 包权限 | 编译后清单列出 11 个系统权限及 1 个应用内部权限，禁明文流量和备份。麦克风前台服务、提醒接收器和更新文件提供者未导出。服务随移除任务停止。更新共享范围仅限私有缓存 `updates/`。DEX 中发起录音前有麦克风与通知权限检查，网页麦克风有授权和拒绝路径。 |
| 离线识别 | 原构建校验 AAR 与小型 VAD 的固定摘要。包内 ARM64 运行库、VAD、说明及许可与本机缓存相符，未打包完整识别权重。[模型切换测试](../../tools/rewrite/native/tiny/SwitchCheck.java)单开 JVM，仅将模型目录数据换成微型合成样本。原 `OfflineModels` 与 `OfflineModelDownload.verified` 拒绝同长度错误内容，清除无效选择，录音占用中禁止切换或删除。释放后能切换、重新打开及删除。删除后不会自动启用其他模型，支持手动重选。 |
| 通知与会话 | 原 `NotificationStore` 加密保存合成授权。换号后旧代次迟到写入被拒绝，重新放回旧文件也无法读取，清除后旧文件不能复活。[原有 Java 客户端](../../tools/rewrite/native/DeviceClient.java)验证同安装号双账号、授权轮换与撤销、刷新重放、提醒时间、关闭预览、模拟重启和迟到边界。 |
| 录音与界面 | 原 Java 客户端经 WSS 发 420 秒断点首帧，实测无可用模型及他人私密笔记拒绝。按 8,420 秒偏移导入分段，重发只保留一个回执和一次正文追加。[Chromium 回归](../../tools/rewrite/native/lifecycle.mjs)覆盖取消后迟到的授权回复、模拟隐藏与恢复、录音和存储错误提示、旧确认失效、退出后的通知与错账号回调。 |

源码复核[主界面](../../android/app/src/main/java/space/tcymc/astering/MainActivity.java)的 `showSelectedServer` 和 `applyContentInsets`。正常加载后没有常驻服务器栏，缺少桥能力时会显示兼容提示。原生容器为状态栏、刘海与键盘预留空间，再清除向下传递的相应 Insets。真机上的显示和键盘切换仍待验证。

## 本机复跑

需要已初始化的[隔离实验室](../../tools/rewrite/lab)、已编译候选程序及成功状态文件、JDK 21、Gradle 9.4.1、本机 Gradle 依赖缓存、Android SDK 36 与 Build Tools 36.0.0、已准备的 `android/.offline`、本机 Nginx、OpenSSL 和 Python requests。浏览器组另需现有的隔离 Vite 产物、Node 和 Playwright Chromium。

```bash
set -eu
umask 077
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate116
export ANDROID_HOME=/opt/astering/tools/android-sdk
export PATH="/opt/astering/tools/gradle-9.4.1/bin:$PATH"
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/android_acceptance.py

export A3_WEB="$L/pw116-web"
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/native/device.py --browser
```

[入口脚本](../../tools/rewrite/android_acceptance.py)复制原工程源码、必要构建文件、已缓存依赖和 SDK 构建目录到独立临时目录，限制 Gradle 为一个 worker，使用 `--offline`，关闭 SDK 及 JDK 自动下载。独立用户目录中生成一次性 Debug 密钥，不读取既有签名配置或用户初始化脚本。完成后销毁临时工程、密钥、测试证书、文件和数据库。仅在所有客户端和包检查完成后替换实验室内的 `app-debug.apk`。

## 仍需真机

本机没有 `/dev/kvm`，现有 SDK 未配模拟器和可启动系统镜像。没有安装镜像、启动 ADB、连接手机或安装 APK。桌面存储替身不验证系统 Keystore、真实 CookieManager、UI 消息循环或断电持久性。还需按[安卓客户端](../android-client.md)、[安卓通知](../android-notifications.md)与[离线识别](../offline-asr.md)在受支持设备核对以下行为。

- 正式签名升级和旧应用数据保留、系统安装器、首次输入与确认界面、切站清除真实网页数据、WebView 旋转及键盘高度。
- 权限弹窗、系统录音指示、锁屏及长时麦克风采集、通话打断、进程回收、模型下载、真实离线识别和本地朗读。测试里的录音时长是合成时间。
- 真机通知栏、角标、精确闹钟、重启恢复、工作调度、Doze 及厂商省电限制。
