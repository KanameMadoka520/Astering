# 账号偏好与时区兼容检查

2026-12-27 在独立合成数据库中用 .81 与 gate68 交叉读写。两个服务使用同一个临时副本。每端各注册一名写入者和一名观察者，分别验证自己的设置和对方可见的变化。并发阶段另启动一个 Rust 进程。[检查脚本](../../tools/rewrite/settings_contract.py)不依赖已有用户、项目或会话。

## 覆盖范围

| SDK | v2 接口 | 检查结果 |
| --- | --- | --- |
| 337 | `GET /user/settings/general` | 两端设置与各自 v1、v2 的 `GET /user` 中的 `settings` 一致。另一个账号的偏好保持原值。 |
| 338 | `PATCH /user/settings/general` | Merge Patch 递归合并、删除子键、替换数组。JSON Patch 测试、替换、追加和后续操作失败时回滚。空改动返回 304 和空响应体。两个 Rust 进程通过屏障同时提交 6 对不同子键，每轮都从两进程和 .81 读回双方的更新。 |
| 339 | `PUT /user/settings/general` | 全量替换以及 v1 POST 互读。验证周首日 0 和 6、提醒时间 `00:00`、`9:00`、`23:59`、50 个多字节字符的语言字段、22,000 字符的草稿。前端设置可存标量、数组、对象及空值，逐项核对数据库 JSON 与两端回读。 |
| 362 | `GET /user/timezones` | 两端各自 v1 与 v2 的集合相等且无重复。.81 返回 597 项，Rust 返回 598 项并按名称排序。数据库对全部 598 项均能转换 2026 年 1 月和 7 月的指定时刻。 |

[时区专项检查](../../tools/rewrite/identity_timezones.py)还覆盖新旧名称往返、存量 `Local` 与旧拼写保留。本次复用了其中的目录核验。.81 独有 `Europe/Uzhhorod`、`Europe/Zaporizhzhia`，实验库独有 `America/Ciudad_Juarez`、`America/Coyhaique`、`Pacific/Kanton`。数量与差集取决于实验环境的时区数据。

## 从失败样本到修复

- gate66 会把长度为 6 或 12 的数组按字段顺序反序列化为偏好，返回 200 并修改多个字段。.81 对同一请求在 v2 PUT 返回 422，在 v1 POST 返回 400 和业务码 2004。gate67 起，[偏好入口](../../server/crates/identity/src/profile/preferences.rs)要求替换请求的根为 JSON 对象，保留 PATCH 操作数组和 `frontend_settings` 内的数组。gate68 还验证了登录、注册、重置密码、注销账号、头像、邮箱、会话等 21 个相关身份入口拒绝位置数组。
- gate66 对格式错误的 `extra_settings_links` 仍会写入同一请求中的姓名。现允许省略、对象或 `null`，链接由服务端管理。字符串、数字、布尔值或数组会使整个请求失败。Rust 另验了禁止通过 JSON Patch 的 `from` 复制受保护字段，以及超过 64 个操作时整批拒绝。
- 旧表的 `language` 是 `varchar(50)`。第 51 个字符在 .81 和旧候选上触发 500。gate68 按字符数预检，PUT 和 PATCH 均返回 422，原记录不变。
- `frontend_settings` 在旧表中为 PostgreSQL `json`。旧候选默认以 `jsonb` 绑定参数，合法的转义 `\u0000` 会使写入失败。gate68 把序列化文本作为参数显式转换为 `json`，含该字符的键和值均可在 .81、Rust 和数据库间往返。

## 权限、失败与业务影响

- 未登录、只能读个人资料的 API 令牌、已退出的会话读取设置和时区或写入设置均返回 401。无凭证和权限不足的令牌即使发送错误数组也返回 401。
- 每批非法请求前后比较用户行的 `xmin`、更新时间、管理员标志、默认项目及会话、用户令牌和双因素记录数量，并交叉读取设置。覆盖空请求体、截断或拼接 JSON、根 `null`、错误类型、周首日和提醒时间越界、伪造账号字段、无效时区、文本媒体类型、超过 1 MiB 的请求以及媒体类型与补丁结构不符。
- 用另一账号检索，分别验证姓名和邮箱可发现性，结果隐藏邮箱。只切换可发现性时首字母头像的 ETag 和内容不变，更改姓名首字母后两者均变化。
- 私有、只读、已归档项目无法设为默认，返回 400 和业务码 3017。编辑者可设置。撤权后修改周首日保留已有默认项目，清空后无法重新选择。所有者归档自己的默认项目返回 412 和业务码 3013，清空默认项后可归档。

## 已知差异与限制

PUT 是替换操作。两端都可能接受仅含合法提醒时间的对象并重置其他设置。客户端局部修改宜使用 PATCH。旧版 PUT 对 `name` 或 `week_start` 显式传 `null` 会写入零值，Rust 返回 422。仅提交服务端链接的 PATCH 在 .81 可返回 200，Rust 对无实际改动返回 304。v1 POST 的空请求体及根 `null` 在 .81 返回 412 和业务码 2002，Rust 均返回 400，均未写入。

本次结果限于隔离 HTTP、数据库和所列并发组合。未覆盖移动端交互、实际邮件投递或生产时区数据，也不改变既有全量观察的结论。已有专项检查包括[个人资料补丁](../../tools/rewrite/profile_patch.py)、[嵌套补丁](../../tools/rewrite/nested_patch.py)和[提供方链接](../../tools/rewrite/identity_links.py)。

## 本机复验

按[隔离环境说明](IDENTITY.md#本机复跑)准备实验库和候选程序，从仓库根执行。将 `gate68` 换为本地已构建的候选目录名。

```bash
(cd server && cargo test --offline --locked -p astering-identity --lib)
ASTERING_TEST_PROFILE=gate68 tools/rewrite/lab run python3 -Bu tools/rewrite/settings_contract.py
```

## English summary

The isolated .81 and gate68 instances read each other's settings. The test covered SDK 337–339 and 362, v1 replacements, malformed payloads, permissions, directory privacy, avatar changes and default project access. Two Rust processes preserved both updates in six simultaneous PATCH pairs. All 598 Rust timezone names passed winter and summer conversions in the lab database. The legacy list contains 597 names with five differences across the two sets.

The fix rejects positional replacement arrays and malformed provider links before writing. It also checks the 50-character language limit and preserves escaped NULs in JSON preferences. PUT replaces omitted fields with defaults. Explicit nulls in typed fields, provider-only no-op patches and empty or null v1 requests retain the response differences documented above.

## 旧版邮箱请求的复验

[邮件确认与找回](RECOVERY-CHECKS.md)实测 v1 修改邮箱的数组输入由 .81 返回 400 / 2004。与 v1 头像同类，v2 仍需 422。新账号恢复实现同步了 v1，故将脚本的该项改成同时检查 HTTP 及业务码。newsettings79 的 21 个入口全部拒绝，快照一致。witness79 在该套测试实际运行前同步上述断言。旧报告保留原脚本 SHA-256 `a937ff39cb30d13a956601a461b545e01b49db2e7d955596915038a08ccb238a`。
