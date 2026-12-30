# 外部图库与项目背景检查

2026-12-28。独立入口 [backdrop_contract.py](../../tools/rewrite/backdrop_contract.py) 将普通服务和模拟提供方的证据分开。使用本机隔离网络中的一次性 .81 数据库、临时目录、合成身份及无效配置样本。测试没有向 Unsplash、第三方图床或真实用户发出请求。真实应用凭据、现行配额及外部服务可用性不在范围内。

## 证据边界

| SDK | 普通 .81 与 Rust 进程 | Rust 测试路由及模拟提供方 |
| --- | --- | --- |
| 065 原图 | 登出状态返回 401，关闭提供商后为 404。Rust 另验分享身份被拒、非法图片编号 422 | JPEG 200、条件读取 304、无此记录 404、原图请求未完成时会话失效 401 |
| 066 缩略图 | 两端同样核对启用、匿名及关闭状态。Rust 拒绝共享身份和非法编号 | 真实 JPEG 响应 200，超过 2 MiB 为 413，仅含合法开头和结束标记的残缺 JPEG 为 502 |
| 067 搜索 | 启用、匿名、关闭及 v1 非数字页码 400。Rust 校验页码、过长关键词及控制符 | 关键词、空页码、v1 的 `s` 和 `p`、分页、旧统计和下一页响应头、元数据错误 502、请求期间注销会话 401 |
| 167 设为背景 | 只读身份的字段与权限错误分别为 422 和 403。Rust 另验失效版本 412、访客拒绝和零副作用 | v1 POST、v2 PUT 成功，服务器核实作者。下载前后撤权、竞争覆盖、坏图片和回执失败均检查原背景及磁盘 |
| 相邻背景、项目历史 | 旧库原件和署名、项目权限撤销、历史文件、恢复、替换、最后引用释放及旧版重启 | 模拟下载、回执和本地持久化，上传者网盘不产生私有副本 |

[旧版请求实现](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/modules/background/unsplash/unsplash.go)和 [Rust 网关](../../server/crates/app/src/drive/unsplash/source.rs)都固定使用服务商域名。普通进程不改解析器、代理、TLS 或地址映射，没有执行四个接口针对真实上游的成功调用。Rust 的成功路径由测试程序在构造 HTTP 路由前注入 [Source 模拟实现](../../server/crates/app/src/drive/unsplash/tests.rs)，使用实际会话、权限、数据库和临时文件，生产程序没有提供方地址替换入口。原有 [provider_http.py](../../tools/rewrite/provider_http.py)、[background_access.py](../../tools/rewrite/background_access.py) 和 [photo_browser.py](../../tools/rewrite/photo_browser.py) 均保持原样。

## 普通进程

1. 用 [restore.py](../../tools/rewrite/restore.py) 的 `background_probe` 开启选项，验证 `/info` 列出 `upload` 与 `unsplash`。匿名请求四条路由均返回 401。旧版持有效会话的搜索和图片路径可能直接调用上游，故只在 .81 测无法解析的 v1 页码、只读项目设置及认证失败。Rust 还用非法图片编号和无效页码核对写分享不能访问图库。确认项目行、原件表、署名表和临时目录未改变。
2. 关闭外部图库，确认本地上传仍在，四条外部路由均为 404。在合成项目上用正常 HTTP 上传一张本地图片。验证 JPEG 和实际文件后，仅在隔离库将该新原件改成 .81 外部图片的结构，移除该原件的个人网盘行，加入一条本地模拟的 `unsplash_photos` 署名。这个准备步骤只模拟**既有数据**，不会产生真实下载回执。
3. 两代读取项目详情，核实 `unsplash_id`、登录名和显示名。以只读成员身份在关闭图库的 Rust 实例读取背景及 304，失效版本删除为 412。旧版 [LoadProjectBackgroundForDownload](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/modules/background/handler/background.go) 对有署名的文件会调用 `Pingback`，即使关闭提供方也可能向外发送浏览回执。因此 .81 只读项目详情和不可变历史原件，不直接读取有署名的活动背景。
4. 一端创建保存点后，双方读取历史文件，撤销项目权限再读为 403。移除活动背景时还存在历史引用，文件和署名均保留。由另一端完成预览与恢复，核验恢复结果、双方署名和 Rust 当前图片。分别进行 .81 写入、Rust 恢复，以及 Rust 写入、.81 恢复。最后重启 .81，读回历史文件原字节和当前署名。另一独立项目验证替换为本地上传后，删除最后历史引用才回收原件和署名。

## 模拟提供方与修正

- [图库路由](../../server/crates/app/src/drive/unsplash.rs)继续只用用户提交的照片编号查找来源。回写 SDK 搜索项允许 `url`、`thumb`、`blur_hash`、`info` 和 `$schema`。校验前三项的字符串类型和 v2 未知字段，忽略提交的来源与署名。v2 非数字项目编号、错误页码改为 422。v1 沿用[兼容层](../../server/crates/app/src/legacy.rs)过滤多余字段，搜索按旧参数 `s`、`p` 读取关键词和页码。原实现只转换关键词。
- 搜索、图片元数据和下载回执走固定 API 来源。仅 API 请求携带应用鉴权，图片及浏览回执不带该请求头。测试覆盖来源不匹配、不同照片的下载路径、控制符、预算溢出、无效元数据和已缓存的公共条目。单项选择不接受任意外部地址。合成环境不会解析或访问这些地址。
- 代理此前只检查 JPEG 文件头与结束标记。现在在返回原图、缩略图或 304 前，使用[既有图片处理队列](../../server/crates/app/src/drive/images.rs)完整解码，沿用像素、内存、排队和并发限制。字节由共享载荷持有，解码期间保留网关限额。无法解码的提供方 JPEG 返回 502。代理和选择都不把坏图片当成成功结果。
- [中途故障测试](../../server/crates/app/src/drive/unsplash/tests/faults.rs)在模拟请求尚未返回时用另一条数据库连接撤销授权或更改背景。没有数据库锁跨越提供方请求。初始权限与版本不符时不请求上游。图片拉取期间权限消失或版本变更，返回 403 或 412，不发送下载回执。回执已经发出时权限才消失，最终写入仍返回 403，先前发出的回执无法收回。回执本身失败返回 502。各次失败均核对原有背景编号、原件和署名条数、私有文件目录及实际内容。
- 查看回执采用异步发送。模拟回执失败不影响已授权图片读取。传图时令会话失效，请求带有合法旧标签仍返回 401，未产生额外查看回执。搜索等待期间撤销会话也返回 401。

## 复现及证据

只在实验室配置已经加载且普通构建、测试程序均已完成时运行。第二条命令在单独的临时 PostgreSQL 18 上创建 .81 结构，测试采用独立 schema 和序列。它记录内存 HTTP 路由与模拟服务，不能计入普通进程的成功响应。

```sh
ASTERING_TEST_PROFILE=gate108 tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/backdrop_contract.py
ASTERING_TEST_PROFILE=gate106 tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/backdrop_contract.py --fixture "$ASTERING_LAB_DIR/gate106-test-bin"
```

- 实验室 `gate106-backdrop-1.log` 记录了关闭图库时两代路由均不存在、旧项目署名与历史文件互读。`gate106-backdrop-2.log` 记录修正前 .81 对附加字段和错误字段类型返回 422，而 Rust 忽略字段并给只读成员返回 403，非数字项目分别为 422 和 400。`gate106-backdrop-4.log` 记录两代恢复与最后引用回收。
- `gate106-backdrop-fixture-1.log` 的 4 项 Rust 测试通过，退出码 0。该库测试程序的编译时刻晚于同编号的普通构建，已通过 `--list` 核对包含新增的 `drive::unsplash::tests::faults::provider_changes_and_rechecks`。
- `gate108-backdrop-1.log` 的普通进程 6 组检查通过，退出码 0。覆盖开关与拒绝、两种方向的恢复、替换、最后历史引用回收和 .81 重启后回读。两种模式使用的 `backdrop_contract.py` SHA-256 为 `9908b38ce1ea0d2558c5bd1ee60985eb39585bbf9aaa89c49e12c4568f663c15`。
