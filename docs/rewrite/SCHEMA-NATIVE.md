# Astering 3.0 API 规范发布

[规范入口](../../server/crates/app/src/specification.rs) 从仓库内的 .81 兼容输入建立 Astering 规范。请求文档时才生成，按进程缓存。没有运行时 Go 生成器或远程规范依赖。[变换规则](../../server/crates/app/src/specification/native.rs)、[管理字段](../../server/crates/app/src/specification/admin.rs) 和 [工时字段](../../server/crates/app/src/specification/time.rs) 同时用于完整 SDK 数据源和站点文档。

## 选择数据源

| 用途 | 使用的入口 | 覆盖范围 |
| --- | --- | --- |
| 生成包含可选模块的客户端 | 下方离线导出的 OpenAPI 3.1 JSON | 保留 369 个兼容操作和既有 operationId，另含原生 SMTP 测试，使用相对服务器地址 `/api/v2`。 |
| 查看单一部署的可用接口 | `/api/v2/docs`，`/api/v2/openapi.json` 和 `/api/v2/openapi.yaml` | 按站点模块与服务配置筛选。缺省未配置 OpenID、Unsplash、三个外部迁移提供方时有 356 个操作。 |
| 兼容只支持 OpenAPI 3.0 的工具 | `/api/v2/openapi-3.0.json` 和 `/api/v2/openapi-3.0.yaml` | 从同一站点文档生成 3.0.3，转换空值类型、示例、边界及二进制信息。 |
| 校验单个响应 | `/api/v2/schemas/{name}.json` | 兼容省略后缀和 `/schemas/{name}.json`。内部引用改写为同站地址。 |
| 维护 v1 集成 | `/api/v1/docs` 和 `/api/v1/docs.json` | Swagger 2.0，保留旧请求方法和模型名。新集成优先使用 v2。 |

[旧快照](../../server/contracts/sdk-v81.json) 由 [基准生成脚本](../../tools/rewrite/specification.py) 核对。它保留 .81 当时的字段，供差分测试和兼容客户端使用。不要将站点过滤后的文档或新发布文件写回该路径。规范发布不会重新生成旧 SDK，也不要求更改 Go、Vue 或 Svelte 客户端。

## 字段及权限变化

- `VikunjaInfos.astering_modules` 和 `Overview.astering_modules` 是服务端返回的只读数组。部署可启用 `administration`、`invitations`、`time_tracking`。邀请依赖站点管理。另有 `activity_log` 表示独立启用的活动日志。模块存在仍须逐项鉴权。旧字段 `enabled_pro_features` 返回空数组，旧概览的 `license` 和 `Info` 仅保留为已弃用的历史形状，当前概览省略该字段。
- `AdminUser.is_protected` 表示部署运营账号受保护。自己也不能对自己执行这些管理操作。普通 `User` 不增加该标志。站点管理和部署管理接口使用用户会话，不接受普通 API Key。部署管理员和站点管理员对应独立权限。
- `Project.owner_default` 表示该项目是所有者的默认项目。`owner_protected` 表示所有者受保护，管理列表会返回它。两项为可选只读字段，普通项目响应无须披露。项目移交要求 `owner_id`，可另传 `expected_owner_id` 防止覆盖刚发生的变更。原所有者受保护返回 403，所有者已改变或项目仍为原所有者的默认项目返回 409。
- 管理修改角色、状态、密码分别要求对应字段。创建本地账户要求用户名、邮箱和密码。项目搜索支持名称、标识和编号，不通过管理列表暴露说明正文。只读的运营角色不能借站点管理读取私人项目。
- 工时接口使用 `x-astering-token-scope` 记录 API Key 范围。单条读取和条件写入公开 `If-Match`、`If-None-Match`、304 和 412。开启或停止计时的条件针对本人当前可见的活动计时。只有作者可更改工时，移交必须同时可读原目标及新目标。详情见 [工时验收](TIME-CHECKS.md)。
- 个人文件预览的可选 `size` 为 `sm`、`md`、`lg` 或 `xl`，缺省 `sm`。不透明图像的缩略图为 JPEG，含透明像素的缩略图为 PNG。请求可带 `If-None-Match`，命中返回 304。
- 管理、邀请、工时操作用 `x-astering-module` 标记对应模块。关闭模块时相关操作不在站点规范中，客户端仍可使用完整 SDK 判断站点能力。

## 原生示例

管理员调用 `GET /api/v2/admin/overview` 可以得到以下响应。v1 和 v2 的文档都显式使用这组示例值。这样查看器就不会自动构造已弃用的历史字段。计数仅供演示。

```json
{
  "users": 4,
  "projects": 3,
  "tasks": 12,
  "teams": 1,
  "shares": { "user_shares": 2, "team_shares": 1, "link_shares": 0 },
  "astering_modules": ["administration", "invitations", "time_tracking"]
}
```

移交项目时，从管理列表读取所有者编号及两个保护标记。假设项目 17 的所有者是 4，`owner_default` 和 `owner_protected` 均为 `false`，则下列请求尝试移交给活动用户 9。若先前已有其他人移交，应在 409 后重新读取并核对，避免覆盖他人的操作。请求示例均省略会话凭据。

```http
PATCH /api/v2/admin/projects/17/owner HTTP/1.1
Content-Type: application/json

{"owner_id":9,"expected_owner_id":4}
```

为任务 31 开启计时且不希望替换当前可见的计时器时，可以发送下列请求。在 API 中省略 `end_time` 表示开始计时。界面上若未勾选持续计时，留空结束时间会由客户端填入提交时刻。

```http
POST /api/v2/time-entries HTTP/1.1
Content-Type: application/json
If-None-Match: *

{"task_id":31,"comment":"核对项目资料"}
```

停止时，先读取 `GET /api/v2/time-entries/{id}`，把响应头 `ETag` 的值连同引号原样写到 `POST /api/v2/time-entries/timer/stop` 的 `If-Match`。计时被另一会话修改或替换时会返回 412。重新加载当前计时后由用户确认是否继续。若原记录已因撤权隐藏，直接停止会返回 404，启动合法的新计时才会在同一事务内结束旧记录。

## 兼容与出处

保留原始操作标识、历史 Schema 名称、`X-Vikunja-Format`、`X-Vikunja-Image-Mode`、`vikunja-file` 导入路径和兼容 OAuth 重定向协议。用户可见说明采用 Astering 产品名。规范保留 [AGPL-3.0-or-later](../../LICENSE) 许可证和源码链接。v1 以 [Swagger 输入](../../compat/v81/pkg/swagger/swagger.json) 为基准，文档查看器沿用仓库中的 [ReDoc](../../compat/v81/pkg/routes/api/v1/redoc) 和 [Scalar](../../compat/v81/pkg/routes/api/v2/scalar) 独立资源，未修改第三方脚本或授权声明。

两个查看器使用本地脚本和同站规范，在 HTML 头部设置 `img-src 'self' data:`。浏览器可以呈现站内图像和内嵌图像，查看器内置的远程徽标不会离开浏览器。查看器的文字署名仍然保留。

## 自动核对与离线导出

在安装了项目依赖的仓库根执行。下列示例使用本轮保留的 Rust 应用及其库测试可执行文件。换构建时请同步替换两处编号。浏览器测试另需可用的本地 Chromium，采用实验室的重任务锁串行运行。

```bash
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate116
test "$(cat "$L/$ASTERING_TEST_PROFILE-build.exit")" = 0 && test -x "server/target/$ASTERING_TEST_PROFILE/astering" || exit 1
umask 077
tools/rewrite/lab run python3 -Bu tools/rewrite/specification_native.py
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/specification_native.py --browser
sdk_file="$(mktemp "$L/openapi-3.XXXXXXXX")"
flock "$L/heavy.lock" nice -n15 python3 -B tools/rewrite/specification_native.py --sdk "$L/$ASTERING_TEST_PROFILE-test-bin" --check-client >"$sdk_file"
```

[校验脚本](../../tools/rewrite/specification_native.py) 不接收任意服务器 URL。HTTP 模式先核对隔离网络和合成基线，再还原一次性库。浏览器模式阻断站外请求。离线模式仅执行实验室中指定的本地 Rust 测试程序，不连接数据库。它指定 `specification::tests::sdk_catalog`，仅该测试在 `ASTERING_TEST_PRINT_OPENAPI=1` 时输出完整文档。脚本先核对每个方法、路径、操作标识、引用和模型，再把排序后的 JSON 写向标准输出。测试结果写入标准错误。可将命令成功生成的文件作为新客户端生成器输入。

可选参数 `--check-client` 采用[SDK 目录](../../sdk/)单独安装的 `@hey-api/openapi-ts` 和[原有插件组合](../../sdk/generate.mjs)。它在实验室临时目录内生成 TypeScript，并核对操作数、新增属性、受保护只读字段、预览尺寸参数和六项条件请求的头部类型。子进程阻断网络连接，不会读取生成器的原输出路径。该参数也可单独配合本机 HTTP 模式，核对按站点配置裁剪的文档。仅导出 JSON 时可以省略它。

当前 [Svelte 类型映射](../../web/tsconfig.json) 与 [打包映射](../../web/vite.config.ts) 指向 [`sdk/generated`](../../sdk/generated/)。离线导出不会自动替换浏览器客户端。编译期的 .81 类型不能用于推断站点是否启用了新模块。

## 本机实测

2026-12-28 在独立实验室使用合成账户和一次性数据库验证。除 Rust 单测外，以下日志均位于 `$L/board/specification/`。

| 记录 | 核验结果 |
| --- | --- |
| `$L/gate116-test.log` | `specification::tests` 的三个测试通过，覆盖完整 SDK、兼容名称、旧字段说明、查看器资源、条件请求和引用转换。 |
| `gate116-1.log` | 7 组 HTTP 通过。检查默认 355 个操作、两种 OpenAPI 版本各自的 JSON 与 YAML、Swagger、9 个独立模型及别名、模块切换。真实请求校对概览、受保护账户、移交成功及 403 和 409、9 个工时操作、预览两种图像类型与 304。 |
| `gate116-browser-1.log` | 本地 Chromium 分别打开两个文档页，读取站内规范、呈现标题、无脚本异常和站外网络请求。 |
| `gate115-sdk.log`、`gate116-catalog.log` 和 `gate116-sdk.log` | 旧快照的 369 个方法、路径和操作标识完整保留。gate115 和 gate116 均离线生成 369 个 TypeScript 方法。gate116 重新导出的规范与 gate115 逐字节相同，覆盖 365 个 Schema。 |

完整发布输入保留在 `gate116-sdk.json`，大小 1,390,155 字节，SHA-256 为 `9b4e99480617031b7f29d0eb3c6aadb1aaad8c9659253ab496c6f7b7568ba121`。这是本轮构建的校验值，后续版本变更会改变导出内容。

浏览器回归保留了两次校准证据。`gate114-browser-2.log` 中 ReDoc 为可选历史字段合成了 `licensed: true`，gate115 改为明确的原生示例。`gate115-browser-2.log` 记录浏览器拦截 ReDoc 内置的站外图像请求，gate116 加入页面图片来源限制后复跑通过。测试未连接该图像服务。

## 2026-12-28　条件打卡与可撤销的回执

`GET /info` 的 `routine_check_in_guards` 为只读布尔值。值为真时，支持[提交打卡前的实际进度](../../tools/rewrite/routine_guard.py)。客户端一起发送期间日期、配置修订号、`expected_current_amount` 和原样的 `expected_completed_at`。未完成时沿用接口返回的零时间，保留小数秒精度。缺少任一保护字段或修订号时拒绝不完整的条件请求。未发送两项预期值的旧调用仍按旧版语义处理。

看板只对可核对的单次日常打卡提供撤销。操作使用刚刚收到的完成时间和数量，后端在事务锁内重查。后一次补打或数量变化使旧撤销返回 409。浏览器未看到保护标志时不发扩展字段，也不生成撤销入口。

`gate123` 的 `sdk123` 和 `spec123` 离线复测均返回 0。原有 369 个方法、各路径与操作编号均保留。核对了新增打卡字段类型与边界、共享只撤销标志及旧客户端入参，站点的 v1、v2 文档在无外部请求的 Chromium 中成功渲染。此次 `astering-123.json` 为 1,391,198 字节，SHA-256 为 `630f1e90b9d564ba0a72c84675fb29dd6e1e802b1f3734e4c28efc702d2ed5d1`。文件仅留在隔离实验室。

## 新增的有条件提交

- `routine_progress_guards` 是发现信息中的只读标志。为真时，提交周期累计量可同时带上曾看到的进度和完成时间。配置修订及日期仍必填，既有的三个必填字段未变。具体冲突和跨设备核对见 [周期进度](TASK-FOLLOW.md)。
- 试发个人通知现在允许携带单一带引号的配置修订 If-Match。错误返回 412，不产生投递记录。见 [推送复验](PUSH-CHECKS.md)。
- gate194 在独立 PostgreSQL、独立文件区运行 `tools/rewrite/lab run python3 -Bu tools/rewrite/specification_native.py --check-client`，`schema194b` 退出 0。用两个 OpenAPI 版本和两种序列化格式核对站点声明，按本机配置投影为 355 个操作。临时离线生成的 TypeScript 客户端含两个进度预期字段、可选 If-Match 请求头，且没有可写的能力声明。保留 .81 原始 SDK 不变。
