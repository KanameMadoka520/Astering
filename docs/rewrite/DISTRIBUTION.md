# 离线运行包与容器替换演练

> **3.0.0 公开发行版**使用[项目原创头像](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/assets/arona/README.md)，并随包提供[第三方补充声明和出处](../license-evidence-3.md)。下文的旧图片及开发包摘要仅对应各自的历史演练。正式下载见 [Releases](https://github.com/KanameMadoka520/Astering/releases/tag/v3.0.0)。

仅处理可信本机源码的构建和隔离演练。正式发布需要在最终提交上另做全量验收、冻结写入、最新备份、校验、迁移与回退复验。开发版不自动上线，不创建远端发布或工作流。

## 操作

使用拥有受控 Docker 引擎的本机 Linux 开发环境。工具依赖 Python 3.13、requests、Docker Compose、Rust、pnpm、Node、Git 和 strip，依赖仓库和镜像必须已在本机缓存。在仓库根执行。下列目录须在受控的独立工作区内，并且本次尚未使用。

```sh
umask 077
revision=$(git rev-parse --verify HEAD^{commit})
output="$ASTERING_LAB_DIR/export-$revision"
python3 -B tools/rewrite/distribution/test_package.py
python3 -B tools/rewrite/distribution/assemble.py "$revision" "$output" --jobs 2
```

先把本次成功构建日志末行输出的摘要作为 `expected`，独立记录并核对完整提交。校验工具只读归档。SHA-256 核对字节完整性，无法独立证明发布者身份。未知来源的压缩包不应交给 Docker 执行。容器演练也会检查构建配方与现场受信任的源码一致。

```sh
python3 -B tools/rewrite/distribution/package.py "$output"/*.tar.gz --commit "$revision" --sha256 "$expected"
python3 -B tools/rewrite/distribution/rehearse.py "$output"/*.tar.gz --commit "$revision" --sha256 "$expected"
```

1. 通过本地 Git 归档取固定提交所需文件，在私有临时目录使用锁定的离线依赖编译。后端版本、网页版本、离线清单、入口和静态图标分别验证。编译缓存、工作日志和业务数据不进包。
2. 运行包只含可执行程序、站点、部署配方、许可与清单。逐个验证路径、文件类型、权限、所属用户、时间、长度与摘要。独立校验时不释放归档内容。
3. 演练再复制并校验归档，直接把校验后的同一份文件传给本机 Docker。禁用构建网络，不推送、不拉取，使用临时标签。先在断网、只读、丢弃所有能力的进程里核对版本，再用随机 Compose 项目名、独立数据卷、内部网络及一次性凭据启动。数据库先确认空库，再显式执行初始化和版本核对。现有数据库绝不能用这套空库步骤。
4. 只通过隔离容器地址核对服务健康、注册关闭、未登录拒绝和网页原件。以非管理员写入任务与附件，在两个 API 版本和网盘读取原字节。只重建应用容器，核对应用容器身份变化、数据库容器身份不变、旧记录和原件仍在。清理本次临时容器、卷、网络及标签，核查项目无残留。

## 已完成的一次演练

2026 年 12 月 29 日，`dist171a` 固定提交 `d6fbc93a0c2bf2afe85a8455ef79e0fa68ce3212`。3.0.0-dev，linux-amd64，运行包 31,735,435 字节，清单 266 个文件，SHA-256 为 `80c52d4b390195231ebf112848ed8294bf2f5c863005061e715c15fe24eb058c`。Rust 在两个编译作业下冷构建 15 分 57 秒。应用镜像为 `sha256:1298deeb66ebd50020f8cb58710de606403c352e2d9321de826c7920a725acb1`，大小 162,809,232 字节。

- `package174a` 首次使用空数据库，连接可用而业务表未建立，旧健康检查放行后创建账号失败。补上显式的空库初始化步骤。
- `package174b` 发现探针请求了文件名路径。站点有意拒绝没有注册的文件名，只用 `/` 请求单页入口。更正探针，继续比较返回内容的摘要。
- `package174c` 退出 0。五项静态资源在容器替换前后均与清单一致。首次新建任务，替换后复用同一项，附件与网盘原始字节均匹配。临时项目、独立卷、网络和镜像标签已清理。验证范围为这一提交的本机容器，不含线上代理和后续提交。

## 加入业务就绪检查后的重装

- `dist178a` 从 `b293d96d0d7e9b1edbf482e2f9e1547756fed52e` 归档，未带入工作区修改。2026-12-29 01:53:44 至 02:12:38 在本机完成离线依赖安装、正式界面构建、检查、Rust release、归档和校验，退出 0。Rust 冷构建 17 分 58 秒。运行包为 31,808,379 字节，SHA-256 为 `7f55f9da730dc6f7a48fdd81a59fcba57603f8f256a1b184110f3ad086a61318`。
- `package178a` 只从上述包构建内部镜像 `sha256:3bf956e23a6abb750c781a5674f52369f21077661d6b7364941b84fa50ab88ae`。离线非 root 启动、独立空库初始化、全部迁移状态和 `/ready` 通过。替换应用容器前后再次核对 5 个入口文件和普通用户的已存任务、附件与网盘字节。临时容器、卷、镜像和网络回收成功。日志 `package178a.log` 和 `.exit` 对应退出 0。
- 本次验收不替换正在运行的 24 小时隔离样本。归档是此前冻结的开发版，之后提交需在下一版重新构建、复验。

### 2026-12-29　包含字体补丁与语音传输变更的复测

从 `e5c28b3b7785` 独立构建 `dist209a`，Rust release 编译 16 分 01 秒。压缩包 SHA-256 `626f9d9a22c365b26d4699123090930f793f693f32ae5d7495275a74fe37a16d`。离线非特权运行镜像 `sha256:bfe3d95c783f4a9d2f555375acb4e3f8488d05f53befcf13f0a02d6932f3236b`，181,633,403 字节。独立空库初始化、运行时就绪、五种静态资源、写入任务与附件、替换候选容器、再次核对静态资源和业务原件、清理临时卷和网络均通过。记录在实验区 `dist209a.log` 和 `package209a.log`，两份对应的退出码都是 0。该快照用于隔离演练，尚未对外发布。

### 2026-12-29　包含跨进程项目权限通知的第十一版

`dist272a` 仅归档 `01bf59c10280ad356690091f1e6273fc1546233d`，本地离线 release 编译 16 分 30 秒，产物 `Astering-v3.0.0-dev-linux-amd64-01bf59c10280.tar.gz` 的 SHA-256 为 `9bdcd7ca30230733c3b0d4c34393fdd43ae93393dfbe14dcddc794ea240da38f`。校验产物后，`tools/rewrite/distribution/rehearse.py` 以该提交和包摘要为输入，在私有 Docker 网络从零初始化、替换实例、重新读取。非特权镜像 `sha256:d4fddb0e6b1902f7693409d664f7d26aa6134055b540eec933124a55ba55947d`，入口、版本、Worker、清单、图标两次均匹配。日志 `dist272a.log` 和 `package272a.log` 均退出 0，测试实例已清理。该包仅用于本机验收，不涵盖之后的 UI 提交。

同一版 Rust 的 `witness270` 与 `verify-witness270` 都通过。158 个套件完成，97 套提供 SDK 必要证据，369 个方法共 4154 个必要观测点。362 项直接成功，另 7 项外部服务使用本地对端和另行链接的应用库。离线报告摘要 `fd4f3bd9ffaba66e2da9e0f8b496ee19ad3a5b0f8f0a9ed6411746593a4805d3`，在 1366、390、320 宽度复验。

## 构建后协商传输（gate274）

只为最终落盘的带指纹脚本和样式生成 gzip 9 与 Brotli 8 文本压缩副本。小于 1536 字节、任一压缩版本不省空间的资源沿用原路径。客户端按同一个 URL 协商，缓存区分 Accept-Encoding，包括 304。原文件一直存在，未携带协商头或旧版资源包可以直接用。公开 URL 不包含副本后缀，PWA 的预缓存清单也只列原文件。账号、附件、API、字体和用户文件不进入此流程。

首版 pw274a 在 generateBundle 获取字节，逐件校验发现 193 件中 33 件在 Vite 插入末尾依赖映射后发生变化，已废弃。改用 writeBundle 读取实际磁盘字节，打包前用 Node 有界解压并逐字节比对，归档核对原文件、配对、大小和散列。pw274e 的 193 件原始合计 5,732,798 B，gzip 2,001,042 B，Brotli 1,834,706 B。构建目录多约 3.66 MiB，浏览器只请求所需资源的一种表示。此处是构建目录合计，不能当作单页下载量。

- `encoded274b` 和 `encoded274e` 运行 `ASTERING_TEST_PROFILE=gate274 tools/rewrite/lab run python3 -B tools/rewrite/asset_transport.py pw274e` 对应版本，逐件核对两套压缩表示，另取脚本与样式验证 Rust 实际传输的字节、权重选择、HEAD、缓存、304、206 和直接访问副本的 404。离线重装演练对替换前后容器采用同样的请求校验。
- `install274b` 在旧版 PWA 更新后复核已打开页签草稿及限定范围的缓存回收。Rust gate274 编译、单测、Clippy 与分发模块 6 项测试通过。以上仅为隔离结果，未更改站点代理和生产服务。

## 第十一版迁移的压缩资源交付检查

以 `43268384d6ef` 冻结源码离线构建 `$L/dist275a`。运行包 47,575,852 B，SHA-256 `c35677c5024c76482e0e13a2cf1291d5a592c5f0be823410923f040302bba821`，私有演练镜像 `sha256:43feef307ae9c3d7e700267e86b5fa79033a6045cb31b25c1fc20c855b9fbafd`。构建和 `package275a` 演练均为 0。非 root 容器替换前后分别核对原文件与两种编码、权重、条件请求、字节范围、入口和 PWA。临时网络、卷及容器清理完毕。该包早于后续停机和会话修复，仅证明本次封包流程。

## 运行时清单与 API 文档

[组件追溯](DEPENDENCIES.md)按实际目标和 Vite 输出生成。标准发行构建在站点内生成 `credits/COMPONENTS.json`、`credits/THIRD-PARTY-NOTICES.txt` 和 `credits/RUST-STD-COPYRIGHT.html.txt`，归档验证检查三份文件与构建记录的对应关系。旧包的原始验证路径保持兼容。用户确认此部署仅供自用，保留原阿罗娜 PNG 及来源说明，接收者仍须独立核对第三方图像的再分发范围。图片基准 SHA-256 为 `fc0dca84089b69d6b84d0f87332ac58c03d11a37ecb5464d62d0fbe8e18034cf`。

两份文档阅读器按 npm 原包的 SHA-512 完整性字段验包，再与仓库现有脚本逐字节比较。运行时构建不下载这些文件。

| 依赖 | 已核对的独立脚本 SHA-256 | 随包保留的文本 |
| --- | --- | --- |
| [ReDoc 2.5.2](https://registry.npmjs.org/redoc/2.5.2) | `6beb5aea23b71d09122ee35de8f326e38aec050e774f3bfba1f34e5c36608986` | `redoc-LICENSE.txt` 和 `redoc.standalone.js.LICENSE.txt`。按脚本头的相对地址增设纯文本路由。 |
| [Scalar API Reference 1.44.20](https://registry.npmjs.org/@scalar/api-reference/1.44.20) | `f349c815d31be09d11e386726da989e3af50c2f1885910764b51f5b0fae9e28e` | 独立脚本引用的[上游许可](https://github.com/scalar/scalar/blob/main/LICENSE)保存在 `scalar-LICENSE.txt`，原文 SHA-256 为 `380cd0a6ad700e1f821f2a509f0dd9ff835041cee2d43daf5dedc1adb2bcc620`。 |

独立脚本原包匹配可以确认版本。缺少原始打包输入的内嵌依赖在清单中继续标记，不能从站点前端的锁文件推断。

## 打包程序与提交对应

`assemble.py` 在启动时记录正在使用的打包、组件、上游归属和归档四份脚本摘要。用 Git 导出所选提交后，逐个核对这些文件的内容，再安装离线依赖和编译。若文件缺失或不一致，从该提交配套的干净工作区运行。运行包只在 `RECORD.json` 的 `inputs` 中附带脚本相对路径与摘要，未附源脚本。此核对用于避免工作区混搭，发布时仍需单独审阅源码与交付文件。

`pkg304unit` 运行 `cd tools/rewrite/distribution && python3 -B -m unittest discover`，32 项通过。新增测试逐份改变或移除脚本，在组装前拒绝不一致的版本。历史包仍按原有记录校验。
