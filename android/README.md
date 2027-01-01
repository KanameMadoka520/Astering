# Astering Android 3.6.0

APK 使用应用 ID `space.tcymc.astering`、内部版本名 `3.6.0-aster.85`、版本号 `85`。网盘和任务附件原件可通过系统选择器保存到设备。文件选择器按系统返回的顺序传递全部选项。读取权限在后台逐个核验，切换账号或站点会取消未完成的选择。首次启动的服务器地址为空。已明确确认的服务器地址保留，旧版预设站点仍需手动填写并确认。客户端加载所选 HTTPS 站点的 Svelte 5 页面，原生设置、会话续期、笔记录音、离线补传和通知使用现有 WebView 桥和 Rust `/api/v2` 协议。更多信息见[客户端使用与权限说明](../docs/android-client.md)和[Svelte 与 Rust 对接记录](../docs/rewrite/ANDROID.md)。

新版启动图标使用与网站一致的黑底黄星。系统启用主题图标时，设备可以改用单色星形。升级保留原应用 ID、服务设置和本地数据。请先保存草稿和录音，并直接覆盖安装。

## 本地构建与签名

使用 JDK 21、Gradle 9.4.1、Android SDK Platform 36 和 Build Tools 36.0.0。首次准备依赖和原生语音运行库时，在仓库根执行 `python3 android/scripts/prepare-offline-asr.py` 并下载 Gradle 依赖。缓存齐全后可从 `android/` 离线运行以下命令。

```sh
./gradlew --offline :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

签名使用此前发布 APK 的同一证书。维护者在私有环境载入 `ASTERING_ANDROID_KEYSTORE`、`ASTERING_ANDROID_STORE_PASSWORD`、`ASTERING_ANDROID_KEY_ALIAS` 和 `ASTERING_ANDROID_KEY_PASSWORD`，然后在 `android/` 运行以下命令。`ANDROID_HOME` 和 `JAVA_HOME` 分别指向 SDK 和 JDK 21。

```sh
./gradlew --offline :app:testDebugUnitTest :app:lintRelease :app:assembleRelease
astering_apk=app/build/outputs/apk/release/astering-v3.6.0-aster.85-android.apk
cp app/build/outputs/apk/release/app-release.apk "$astering_apk"
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs "$astering_apk"
"$ANDROID_HOME/build-tools/36.0.0/aapt" dump badging "$astering_apk"
sha256sum "$astering_apk"
wc -c < "$astering_apk"
```

核对 `.84` 正式包与新包的签名证书 SHA-256 一致，并确认 `aapt` 输出的应用 ID、版本名、版本号和 `arm64-v8a`。发布只使用已签名并核验的这一份 APK。

## 发布和覆盖升级

1. 在主正式 Release `v3.6.0` 上传 `astering-v3.6.0-aster.85-android.apk`，供用户从发布页下载安装。
2. 在同一源码提交创建 `v3.6.0-aster.85` 标签和正式兼容 Release，保留主发布的 latest，兼容 Release 使用 `--latest=false`。上传同名、同字节 APK，两处均核对资产状态、大小及 `digest` 与本机 SHA-256 一致。
3. 已安装 `3.5.0-aster.84`、`3.1.0-aster.83` 或更早兼容版本的用户可在客户端设置中检查更新。更新器会从 `v3.6.0-aster.85` 读取资产，并校验 APK 版本名、递增版本号、应用 ID 和签名。用户也可以从 `v3.6.0` 页面下载安装，由 Android 系统覆盖升级。安装前结束录音并保存草稿，保留旧应用以便原地升级。

后续版本保持 Android 版本号递增。应用内更新继续读取带有 `-aster.N` 后缀的正式发布，`N` 必须与 APK 的 `versionCode` 相同，标签去掉 `v` 必须与 APK 的 `versionName` 相同。资产名为 `astering-<完整标签>-android.apk`。主发布与 Android 兼容发布可以携带同一个 APK。
