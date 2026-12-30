# 删除标签与回应的副作用复验

2026-12-27。对应 [SDK 迁移清单](PARITY.csv) 的 103、367、368、369。先在隔离的 `astering:v2.7.1-aster.81` 镜像中校准，再分别验证 Rust 的 `gate62` 和 `gate65`。最终对照使用 [record_effects.py](../../tools/rewrite/record_effects.py)，两端各 10 组通过。

## 为什么单独验证

- [related_events.py](../../tools/rewrite/related_events.py) 已验证给任务附加、批量替换、解除标签会触发任务更新。本轮检查直接删除标签本体，尤其是标签被别人挂到私有任务后的行为。
- [shared_records.py](../../tools/rewrite/shared_records.py) 和 [record_formats.py](../../tools/rewrite/record_formats.py) 已验证基本共享权限、多人回应和 Unicode 文本。本轮在实际订阅者在线时复核 v1 与 v2、异常输入、重复写入与撤回、授权边界和隐藏数据。
- [record_contention.py](../../tools/rewrite/record_contention.py) 已覆盖标签删除与挂载竞争、评论删除与回应竞争。本轮让 v1 和 v2 并发操作同一回应，另用确定的旧数据样本检查历史重复记录。

## 判定与差异

| SDK | 校准场景和结果 | 复验位置 |
| --- | --- | --- |
| 103 删除标签 | 标签在三个项目内分别关联一条任务。协作者把共享标签挂到自己的私有项目，标签创建者无权读取其中的任务。创建者删除返回 204 空体，标签及三条关联全部删除，其余标签关联保留。删除后仍不能读取该私有任务。孤立标签可直接删除，重复删除 404 / 8002。匿名 401，可写分享链接、读者、协作者和无关用户均 403 | `Suite.setup`、`labels` |
| 367 列出回应 | 任务和评论具有独立的映射。作者只含 id、username、name、created、updated。v2 空映射为 `{}`，v1 为空时返回 `null`。v1 用回应种类数填写分页头，`per_page=2&page=2` 仍返回完整映射。`items`、`total_pages`、`max_permission`、`$schema` 都按回应文本显示。v1 评论列表显示回应，单条评论的 `reactions` 为 null | `check_reactions`、`lifecycle`、`imported` |
| 368 创建回应 | v2 POST 与 v1 PUT 均返回 201，首次有服务器时间，顺序重复创建返回零时刻且不产生额外行。两名作者使用相同文本都可见。可写链接和只读用户能列出、不能写入，无关用户无权列出。匿名请求 401。任务与评论不存在时分别返回 404 / 4002、404 / 4015 | `lifecycle`、`access`、`fields`、`missing` |
| 369 撤回回应 | 两个版本都使用 POST 到 `/reactions/delete`。v2 返回 200 空体，v1 返回 200 和 `{"message":"Successfully deleted."}`。重复撤回、本人从未回应都不会删除其他作者的回应。共享链接、只读用户和无关用户均被拒绝 | `delete`、`lifecycle`、`race`、`imported` |

### 请求字段与 v1 适配

[回应入口](../../server/crates/app/src/tasks/reactions.rs)从服务端路由确定实体种类，从认证账号确定作者，并校验时间及用户对象的输入类型。只有 [v1 内部分派](../../server/crates/app/src/legacy.rs)在对应的 PUT 和 POST 上设置兼容标记。[响应适配](../../server/crates/app/src/legacy/output.rs)仅对 v1 回应删除成功的 200 响应补回删除消息。

| 输入 | .81 和 gate65 实测 |
| --- | --- |
| 未提供 value、null、空串 | v2 创建和删除均 422 / 2002。v1 创建 412 / 2002，删除 200。无请求体的删除在 v1 为 200，v2 为 400 |
| 数字、布尔、数组、对象作为 value，created 时间格式错误或 user 为布尔值 | v2 创建和删除均 422。v1 均 400 / 2004 |
| 多余属性、entity_kind、entity_id、user_id、user 中的未知属性 | v2 创建和删除都应拒绝，删除失败后原回应仍在。v1 忽略额外字段，并只按实际账号与路径操作 |
| 单个空格、20 个汉字、Value 大写首字母、附带只读 user 与 created | 均可提交。持久化作者为实际登录者。旧端可能回显请求中的用户对象。Rust 固定返回 `user: null`，不给调用者伪造作者展示的机会 |
| 21 个汉字 | v2 均为 422。旧端 v1 创建 500、删除 200。Rust v1 创建与删除均提前返回 422 |
| 未注册的实体类型 `labels` | 旧端 v2 为 422，Rust 路由层返回 404。任务和评论使用已注册路由 |
| 越权响应 | 两端都返回 403。旧端删除他人标签时无业务码，可写链接写回应为 1023。Rust 两者使用通用拒绝码 1 |

### 通知、监听与更新时间

[旧版标签删除](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/label.go)和 [Rust 标签删除](../../server/crates/app/src/tasks/labels.rs)清除标签及其关联。删除标签本体、创建或撤回回应均不更新所在项目、任务、评论的 `updated`，也不触发任务更新通知。依赖任务修改时间做增量同步的客户端需另行更新标签和回应视图。

`Suite.run` 先让读者订阅项目与 WebSocket 的 `notification.created`，再新建一条对照任务，核对实际推送的任务编号。Rust 同时核对 Webhook 发件箱中出现一次任务创建事件、邮件发件箱非空。在标签删除后及每类回应操作后，分别检查 WebSocket 静默且仍可响应、相关通知和任务未读行、订阅行与各资源更新时间。SQL 快照还比较 `xmin`，以识别同一秒内的重写。两种 Rust 发件箱均无新增记录。旧版只核对数据库与 WebSocket，没有对旧端声明外发结果。

### 并发和历史数据

`Suite.race` 对任务和评论分别做 12 对同步发起的请求。每轮包括不同作者并发添加、同一作者重复撤回、不同作者同时增删、同一作者同时创建。旧端用一个合成实例，Rust 用两个进程共享同一个独立临时库。各轮清理后没有回应残留或数据库死锁。

[旧端创建逻辑](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/reaction.go)先查询再插入。在最终记录的 6 对同人同时创建中，旧端有 2 对各多写一行。此前独立校准中是 3 对。竞争结果随调度变化。gate65 每对只保留一行。`Suite.imported` 另行写入同一作者的两条历史重复行和一条作者编号为 0 的行。两端都保留可见的两个历史条目，隐藏无作者记录。其他人的删除不影响这三行，原作者一次撤回会同时删除自己的两行，不连带删除无作者行。未执行自动去重或历史清理迁移。

## 可复验记录

仅在配置好的隔离实验环境运行。脚本校验内网、容器和合成基线，按顺序恢复两个独立临时库。只有候选库加载 0003、0004、0005。测试只捕获发件箱，不启动外部投递。结束后释放进程、临时库和文件，日志不记录令牌、分享密钥或响应正文。

```bash
ASTERING_TEST_PROFILE=gate65 tools/rewrite/lab run python3 -Bu tools/rewrite/record_effects.py
```

可用 `--engine legacy` 或 `--engine rust` 只验一端。WebSocket 使用现有 Node.js 本地测试客户端。日志位于 `/opt/astering/worklogs/a3`，对应退出码保存在同名 `.exit` 文件中。

| 证据 | 说明 |
| --- | --- |
| `gate62-record-effects-old-1.log`、`gate62-record-effects-old-2.log`、`gate62-record-effects-new-1.log` | 初始字段和响应校准。旧端拒绝未知属性，gate62 允许创建和撤回，且 v1 撤回丢失消息 |
| `gate62-record-effects-old-3.log` | 首轮旧端完整校准，通过 |
| `gate62-record-effects-rust-1.log` | 严格复验在 v1 删除消息缺失处失败，退出码 1 |
| `gate65-record-effects-rust-1.log` | 修复后双进程专项复验，通过 |
| `gate65-record-effects-both-2.log` | 加入历史重复、无作者、v1 评论展示和 v1 写入拒绝后，旧端与 Rust 各 10 组通过，退出码 0 |

gate62 可执行文件 SHA-256 为 `87c47f5d9a00541a628e81748033214af5b974ea478cd1c68274fc60db08b2d1`。gate65 为 `f009c689cbd1ea9eeb2864f202dc92b431ed29b084adbd666707e2b2e1875e47`。此次结果限上述数据、配置、并发对数和观测窗口，未覆盖外部接收端、真实设备和长期高并发。
