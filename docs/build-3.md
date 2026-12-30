# 从源码构建 Astering 3.0

Astering 基于 Vikunja 改造而来，保留上游版权与许可。本文说明怎样从对应提交编译 Linux 服务和网页、生成运行包，以及怎样本地构建 Android 客户端。直接安装的用户可从 [GitHub Releases](https://github.com/KanameMadoka520/Astering/releases) 下载适合自己设备的正式产物。Linux 安装和首次启动见[独立部署指南](../deploy/standalone/README.md)，各源码目录的职责见[技术架构](architecture-3.md)。

## 选择源码和工具链

Linux 运行包由 Rust 后端和 Svelte 5 网页组成，Android APK 独立构建。要重建某个发行版，请从 Git 仓库检出该 Release 对应的提交或标签。打包器需要 Git 提交和匹配的脚本，因此请使用 Git 检出。GitHub 自动生成的 **Source code** ZIP 或 tar.gz 是源码快照，下载其中的文件可以单独编译和阅读源码。正式 Linux Docker 镜像归档、Compose 部署文件和 Android APK 以发布页 **Assets** 区域列出的文件为准。源码打包命令生成的 Linux 运行包是包含二进制和站点资源的归档，可用于建立 Docker 镜像。

以下命令使用 Bash，在 Linux 的 Git 工作区内执行。已检出相应源码的读者可以跳过克隆。日常开发使用 `main`。如需重建最初发布的 3.0.0，再切换到该标签。标签保留发布当时的目录结构，`main` 已将共享资源、SDK 与[旧版兼容资料](../compat/v81/)独立存放。

~~~bash
git clone https://github.com/KanameMadoka520/Astering.git
cd Astering
# 仅重现已发布的 3.0.0 时执行
# git checkout --detach v3.0.0
~~~

- **Linux** 使用原生 GNU/Linux x86-64 或 AArch64 主机。准备 Git、带 C 编译器和链接器的本机构建工具、GNU Binutils（含 `strip`）、Python 3.13、Rust/Cargo、Node.js 和 pnpm。Docker 单独用于安装镜像的组装或隔离演练。
- **版本** 参考 3.0.0 构建时使用的 Rust/Cargo 1.101.0、Node.js 24.21.0、pnpm 12.15.0。某个已发运行包的精确工具版本见其 `RECORD.json` 的 `tools`。`server/Cargo.lock` 和 `web/pnpm-lock.yaml` 锁定依赖，后端应用和网页各自的包清单同为 3.0.0。编译 3.x 使用仓库中已提交的 [SDK](../sdk/generated/)，无需 Go、Vue 或旧版源码。只有重建 SDK 或重跑[旧版对照](../compat/v81/)时才需要相应的额外工具。
- **Android** 使用 JDK 21、Gradle Wrapper 9.4.1、Android SDK Platform 36 和 Build Tools 36.0.0。设置 `JAVA_HOME` 和 `ANDROID_HOME` 指向本机的 JDK 与 SDK。客户端的版本名为 `3.0.0-aster.82`，版本号为 `82`，目标包为 `arm64-v8a`。

## 预热 Linux 依赖缓存

首次在可联网的构建主机上安装以上工具，再为当前提交和主机架构下载锁定的 Cargo 与 pnpm 依赖。离线打包使用同一个用户和同一套 Cargo、pnpm 缓存。更换工具链、架构或锁文件后，在新环境重做预热。

~~~bash
case "$(uname -m)" in
  x86_64|aarch64) target="$(uname -m)-unknown-linux-gnu" ;;
  *) printf '此打包流程要求 x86-64 或 AArch64 Linux 主机。\n' >&2; exit 1 ;;
esac

(cd server && cargo fetch --locked --target "$target")
(cd web && pnpm install --frozen-lockfile --ignore-scripts)
~~~

以 Rustup 安装工具链时，提前下载匹配的编译器和目标标准库。需要运行格式与 lint 检查时，一并准备 `rustfmt` 和 `clippy`。标准发布打包会从本机 Cargo 缓存提取依赖署名，并在 Rust 工具链提供版权文件时随包附上。预热过程不需要 PostgreSQL、部署配置或 Android 签名。见[组件清单与许可文本生成说明](rewrite/DEPENDENCIES.md)。

## 按源码目录编译

需要迭代后端或网页时，可在同一个 Git 工作区分别编译。后端产物是 `server/target/release/astering`，网页产物在 `web/dist/`。运行服务时，由 `ASTERING_WEB_ROOT` 选择网页资源目录。数据库和启动方式见[独立部署指南](../deploy/standalone/README.md)。

~~~bash
(cd server && cargo build --offline --locked --release -p astering)
(cd web && pnpm install --offline --frozen-lockfile --ignore-scripts)
(cd web && pnpm typecheck && pnpm test && pnpm build)
~~~

后端开发检查可在 `server/` 执行。涉及数据库的集成验证使用独立测试库。

~~~bash
cd server
cargo fmt --all --check
cargo clippy --offline --locked --workspace --all-targets -- -D warnings
cargo test --offline --locked --workspace
~~~

## 打包并核对 Linux 归档

需要完整运行包时，从仓库根执行以下命令。输出目录必须位于源码检出之外，且此前不存在。示例用 `mktemp` 分配私有父目录，并由打包器新建其子目录。打包器从所选提交导出固定输入，在临时目录离线构建，检查后端版本和站点资源，生成组件署名、`RECORD.json` 与 `SHA256SUMS`。

~~~bash
revision="$(git rev-parse --verify HEAD^{commit})"
build_root="$(mktemp -d)"
output="$build_root/runtime"

python3 -B tools/rewrite/distribution/assemble.py "$revision" "$output" --jobs 2
(cd "$output" && sha256sum -c SHA256SUMS)

archive_name="$(awk 'NR == 1 {print $2}' "$output/SHA256SUMS")"
digest="$(awk 'NR == 1 {print $1}' "$output/SHA256SUMS")"
archive="$output/$archive_name"
python3 -B tools/rewrite/distribution/package.py "$archive" --commit "$revision" --sha256 "$digest"
~~~

成功输出类似 `Astering-v3.0.0-linux-amd64-<提交前 12 位>.tar.gz`。AArch64 主机生成 `linux-arm64`。完整归档内含可执行程序、`site/`、`Dockerfile`、`LICENSE` 和 `RECORD.json`。Linux 发行版和工具链版本会影响本机编译的字节。核对正式下载时，请使用 Release 提供的对应附件 SHA-256。校验工具逐件读取归档，不解包或运行其中的程序。见[打包与验证说明](rewrite/DISTRIBUTION.md)。

## 从运行包建立 Docker 镜像

在同一个 shell 中继续，用上一步已校验的 `archive`。Docker 上下文为新建目录中的归档内容，Dockerfile 期望同级存在可执行文件 `astering` 和目录 `site/`。镜像构建复制这两项运行产物。Compose 示例使用本地镜像标签 `astering:v3.0.0`。首次建立镜像可联网预拉 Dockerfile 指定摘要的基础镜像，后续在镜像已缓存的环境可跳过 `docker pull`。

~~~bash
image_context="$(mktemp -d)"
tar -xzf "$archive" -C "$image_context"
while IFS= read -r base_image; do
  docker pull "$base_image"
done < <(awk '$1 == "FROM" {print $2}' "$image_context/Dockerfile")
docker build --network=none --pull=false -t astering:v3.0.0 "$image_context"
docker run --network=none --read-only --rm --cap-drop=ALL astering:v3.0.0 version
~~~

上面的 `version` 只检查镜像中的二进制版本。使用自己构建的镜像时，直接进入源码中的 `deploy/standalone/`，从[独立部署指南](../deploy/standalone/README.md)的首次启动配置步骤继续。发布页下载和 `docker load` 步骤适用于使用预构建镜像的安装。

## 本地构建 Android 客户端

从仓库根准备固定版本的 sherpa-onnx 运行库和 VAD 文件。脚本校验 SHA-256，缓存构建输入。可选语音识别模型权重由用户在应用内选择下载。

~~~bash
python3 android/scripts/prepare-offline-asr.py
cd android
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
~~~

首次联网运行 Gradle Wrapper 会准备 Gradle 分发文件、插件和所需依赖。缓存齐全后，在 `android/` 可离线重复执行。

~~~bash
./gradlew --offline :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
~~~

调试 APK 位于 `android/app/build/outputs/apk/debug/app-debug.apk`。供正式发布或覆盖升级使用的 APK 需要维护者使用与既有发布一致的证书签名。签名、`apksigner` 核对和正式 APK 命名见 [Android 构建说明](../android/README.md#本地构建与签名)。终端用户从 [GitHub Releases](https://github.com/KanameMadoka520/Astering/releases) 获取已签名的 APK，首次启动后填写自己的 Astering HTTPS 地址。
