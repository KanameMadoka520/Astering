# 头像上传、来源与缓存复验

2026-12-27。对应 [SDK 迁移清单](PARITY.csv) 的 330–333，附带 064 的鉴权、尺寸与缓存。先以 .81 和 gate70 校准，再通过 [avatar_contract.py](../../tools/rewrite/avatar_contract.py) 在同一合成临时库中交替写入、交叉读取。测试使用有标记的合成 PNG，不读取真实头像。

| SDK | v2 路由 | v1 路由 | 复验位置 |
| --- | --- | --- | --- |
| 330 | PUT `/user/settings/avatar` | PUT `/user/settings/avatar/upload` | `lifecycle`、`malformed`、`rollback`、`race` |
| 331 | GET `/user/settings/avatar/provider` | GET `/user/settings/avatar` | `provider`、`settings`、`access` |
| 332 | PATCH `/user/settings/avatar/provider` | 无对应 PATCH | `settings`、`access` |
| 333 | PUT `/user/settings/avatar/provider` | POST `/user/settings/avatar` | `settings`、`lifecycle`、`access` |
| 064 | GET `/avatar/{username}` | GET `/avatar/{username}` | `public`、`revalidate`、`sizes`、`access` |

## 头像来源

[设置处理函数](../../server/crates/identity/src/profile/preferences.rs)仅修改当前会话账号的 `avatar_provider` 和更新时间。测试通过两个版本轮流写入 `initials`、`default`、`marble`、`upload`、`ldap`、`openid` 和 `gravatar`。另一端的 v1、v2 均能读回选择。独立访客账号的设置以及所有账号的头像文件编号不变。

- v2 PUT、v1 POST 的 `{}`、`{"avatar_provider":null}` 和 `{"avatar_provider":""}` 均清空来源。v2 PATCH 将该键改为 null 或空串同样清空，空对象保持原值并返回 304。切换为本地绘图或清空来源后，原图仍归原账号。重新选择 `upload` 可以继续使用。
- 未注册的来源字符串返回 412 / 1018。字段值为数字或顶层为错误数组时，v2 返回 422，v1 返回 400。v1 忽略扩展字段，不能借 `avatar_file_id` 改选别人的原件。v2 校验未知字段。旧版 PATCH 忽略额外的 null 键，Rust 在合并前拒绝这类请求，避免其他字段意外生效。
- 旧端在没有头像文件编号时选择 `upload`、`ldap` 或 `openid`，获取头像返回 500。Rust 返回与未知用户名相同的本地占位图。这里的样本是尚未上传原件的账号，未模拟磁盘损坏。
- 测试 Gravatar 时仅让旧端写入或读取设置，不让旧端渲染该来源。Rust 实验进程没有开启头像外网访问。验证响应为本地 SVG、`X-Astering-Gravatar` 为 `off`、没有邮箱及外部资源引用，且可用 ETag 复验。地址校验和浏览器行为另见 [Gravatar 专项](../../tools/rewrite/gravatar_http.py)。没有向第三方查询头像。

## 权限、尺寸和缓存

匿名访问头像、读取或改写设置、上传均返回 401。仅有 `other/avatar` 权限的 API 密钥能读头像，不能查询或修改来源、上传图片。共享链接读取头像时 .81 返回 200，Rust 保持 401。链接访问来源设置和写入在 .81 v2 返回 403、v1 返回 401，Rust 均返回 401。拒绝后检查账号、文件、云盘记录的版本以及私有库文件摘要。

[头像读取函数](../../server/crates/app/src/drive/avatar.rs)将尺寸解析为有符号 64 位整数，按 16、32、48、64、128、256、512、1024 向上取档，再应用配置上限。空参数按默认尺寸处理，重复参数取第一个。v1 的 0 和负数按默认尺寸处理，非数字及超出 64 位范围返回 400 / 2004。v2 的非正数、非数字及溢出均返回 422。`4294967296` 仍在 64 位范围内，接受后按上限显示。[v1 内部分派](../../server/crates/app/src/legacy.rs)仅对读取旧头像路由的请求设置内部标记，外部同名头部不能启用旧行为。

头像响应要求 `private, no-cache` 与 ETag。读取新头像后，所有者带其他登录者拿到的同一 ETag 复验得到 304 空体。匿名携带该标签仍返回 401。替换头像或切换来源后，使用旧标签得到 200 与新图。缩略图不包含原文件名或 PNG 文本标记。

该路由与 [用户目录](DIRECTORY-CHECKS.md) 的查找范围不同。gate70 校准时，知道用户名的登录者仍能读取停用或已安排注销账号的历史头像，.81 也如此。本次修改没有改变这一读取权限。

## 上传、所有权与失败回滚

`lifecycle` 连续写入八张不同颜色的 160×80 合成图片。每次检查上传回执、账号当前文件编号、`files.created_by_id`、`drive_files.owner_id`、规范文件名、实际 MIME 类型、字节数和磁盘内容。两端都能下载自己的原件，其他用户下载返回 404。每次替换后，旧文件仍归原用户，只有当前文件具有头像用途。两端读取 33 像素档位，核对实际图片尺寸。

| 输入 | 云盘原件 | 头像结果 |
| --- | --- | --- |
| v2 默认上传 | 居中裁剪为 80×80 PNG，去除原图文本 | 48×48 PNG |
| v2 `X-Vikunja-Image-Mode: original` | 保留 160×80 原件的每个字节 | 48×24 PNG |
| v2 `X-Vikunja-Image-Mode: webp` | 此处故意传可解码的 PNG，验证该模式保留已有格式。原件仍为 PNG | 48×24 PNG |
| v1 普通上传或携带图片模式头 | 始终使用默认裁剪。旧路由不会因为额外请求头而保留未经裁剪的原件 | 48×48 PNG |

`malformed` 复验空文件、伪装成 PNG 的文本、SVG、缺少正确 multipart 字段和 v2 不支持的模式。前三种拒绝为 400，错误字段为 422，唯有旧端 v1 错误字段返回 500。v2 错误模式为 422。拒绝后原头像和缓存、数据库记录及磁盘文件均不变。

`rollback` 在本次临时库为目标用户添加一个头像编号更新前抛错的触发器。两端上传均为 500，原有引用、已有文件和缓存未变。Rust 回滚后没有额外文件。.81 留下一份没有 `files` 行的文件，其摘要与本次失败的原图相同，两个服务都不能通过云盘下载。私有目录在复验结束后销毁，未触碰其他环境的磁盘数据。

`race` 由同一账号向 Rust 同时发起两次保留原件的上传，确认两份图片的摘要集合无遗漏，新旧两个版本只显示一个当前头像引用。其他账号的头像编号不变，也不能下载这两份原件。该测试只覆盖同一 Rust 进程的并发请求。

## 复验环境

仅在预先配置好的隔离实验环境运行。使用 [团队专项](../../tools/rewrite/teams_contract.py) 的 `pair` 启动两端、恢复合成库、建立临时文件目录。旧版容器以 UID 1000 运行，Rust 由测试进程运行。脚本确认测试文件没有为组和其他用户开放权限，再仅对共享临时目录内本次生成的文件同步 POSIX 属主，使旧端可读。数据库内原件所有权仍完全由上传接口决定。未修改服务配置、真实账号或生产文件。

```bash
ASTERING_TEST_PROFILE=gate73 tools/rewrite/lab run python3 -Bu tools/rewrite/avatar_contract.py
```

日志位于 `/opt/astering/worklogs/a3`，同名 `.exit` 文件记录退出码。

| 记录 | 用途 |
| --- | --- |
| `gate70-avatar-1.log`、`gate70-avatar-2.log`、`gate70-avatar-4.log` | .81 和旧候选的来源、上传、尺寸、访问边界及账号状态校准 |
| `gate70-avatar-6.log` | .81 读写双方的八次替换、授权和来源复验 |
| `gate70-avatar-9.log` | 两端异常输入、回滚、旧端无引用文件和 Rust 双上传的独立复验 |
| `gate73-build.log`、`gate73-avatar-1.log` | 构建和完整 HTTP 复验退出码均为 0。8 组通过 |

`gate73` 二进制 SHA-256 为 `688e2ec69f167a9d96ed2f68992c5fffe8de9abc8123490445c422e1d32850bf`，脚本 SHA-256 为 `07a199615178679fefc2771b8cb466367dcd3092aaf41e43874c8d4f12298b33`。
