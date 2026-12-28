# CalDAV 与 VTODO

当 `ASTERING_SERVICE_ENABLECALDAV=true` 时，`/info.caldav_enabled` 控制客户端入口。使用自己的用户名和日历应用密码，客户端地址为服务根目录下的 `/dav/principals/{username}/`。也支持 `/.well-known/caldav` 自动发现。正式环境须由 HTTPS 终结请求。默认配置沿用 .81，相关配置与日历应用密码接口见[身份验证](../../../../../docs/rewrite/IDENTITY.md)。

## 行为和边界

- 只接收 Basic。密码、日历应用密码和具有 `caldav.access` 权限的个人 API 令牌都必须属于同一活跃用户。已启用 TOTP 的用户不能直接使用普通密码。无 HTTP Cookie 或 JWT 登录降级路径。所有响应均为私有且不写缓存。
- 支持 OPTIONS、PROPFIND、REPORT、GET、HEAD 及具体 VTODO 的 PUT 和 DELETE。PROPPATCH 按属性返回 403，阻止同步软件误改项目。单任务文件、批量读取、保存筛选与收藏都重新执行项目授权。虚拟项目只读，增量令牌失效时用 403 和 `valid-sync-token` 要求全量同步。
- 读取同一份可重复读快照。批量扩展标签、子任务和提醒。软删除通过 404 墓碑同步，令牌保留 .81 的 `data:,"项目编号-UTC秒数"`，变更查询包含边界秒的记录。任务 ETag 同样沿用秒精度，同秒多次更新不能依赖该令牌检测冲突。写入在持有项目和任务锁后校验 If-Match 与 If-None-Match，删除保留版本、附件和打卡事实。
- 时间、全天民用日期、独立截止时间、重复周期、层级关系、文章和提醒通过共享任务代码写入。未传入的普通字段保持不变，未显式给出的子任务反向关系保留。沿用 .81 的父任务关系列表同步规则，省略父关系可解除现有可见父关系。缺失和无权访问的目标均在当前项目按 UID 创建最多 50 个占位任务。绝不指向无权访问的真实任务。日常打卡周期提醒不导出，普通提醒修改时保留这些记录。
- 限制单次写入 4 MiB，XML 512 KiB、8192 节点、64 个请求属性，拒绝 DTD。集合最多 50,000 条，结果最多 32 MiB，超限返回错误，避免单次响应静默截断。导出遵守 UTF-8 物理行折叠。只支持任务，无 VEVENT 写入、日历创建或重命名。正文转换与原始 HTML 保留规则见 [CalDAV 任务正文兼容性](../../../../../docs/rewrite/DAV.md)。
- 常用 VTODO 报告支持 UID、文字属性、缺少属性和 UTC 时间范围筛选。重复任务按当前规则判断是否落入范围，返回原任务。浮动时间沿用 .81 的服务时区。无法表示的例外日期及不一致的按月规则不保存。支持范围、旧版月末回写与未覆盖的 RFC 组合见[独立 CalDAV 客户端复验](../../../../../docs/rewrite/DAV-CLIENT.md)。
- .81 的 `/.well-known/caldav` OPTIONS 会返回 204。新端与其余发现入口一致，认证后返回 200 并列出 DAV 能力。

## 复跑与合成数据

在[身份环境](../../../../../docs/rewrite/IDENTITY.md#本机复跑)内执行，只连接实验网络及其独立 identity 数据库。不会向外部服务发送请求。

```bash
(cd server && cargo test --locked -p astering --lib dav::)
(cd server && cargo build --locked -p astering)
tools/rewrite/lab run python3 -B server/crates/app/src/dav/interop.py
```

双向 .81 互通已覆盖 7 组。包括客户端发现、用户名与令牌匹配、应用密码撤销、旧端创建后新端修改再由旧端读回、文章和时区、全天与父子关系、XML 和编码、私有筛选及权限撤回、增量墓碑和四路并发条件创建。另有 python-caldav 1.3.9 独立客户端复验。手机和桌面日历应用、移动端弱网和完整生产规模数据仍待验收。
