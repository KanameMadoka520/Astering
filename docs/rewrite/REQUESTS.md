# JSON 记录输入

旧客户端的对象按字段名绑定。Rust 默认派生的反序列化实现还能把顺序数组当成结构体。位置正好匹配时，即使请求通过认证，错误的负载仍可能在没有字段名的情况下写入数据。

- 首选 [NamedJson](../../server/crates/partial/src/object.rs) 读取完整对象，沿用 Axum 的媒体类型、正文大小与拒绝分类。需要保留特定错误处理的路由使用 `Result<NamedJson<T>, JsonRejection>`。在业务验证前按原有方式鉴权。
- 对于请求中的嵌套对象，分别使用 named、optional、array、optional_array。后两种约束记录列表中的每个元素，保留列表本身以及可选字段的空值语义。客户端可自由定义的 JSON、字符串数组、文件上传、旧存档和 JSON Patch 操作序列各自沿用原格式。
- [记录开关与输入](RECORD-OPTIONS.md)覆盖 19 个旧版对照样本。[团队授权](TEAMS-CHECKS.md)与[个人设置](SETTINGS-CHECKS.md)另外核对授权主体和只读字段。
- `tools/rewrite/lab run python3 -B tools/rewrite/named_requests.py` 在两个临时库上分别使用 .81 和候选服务。gate66 的 named-cal 复现了错误创建笔记、星图、项目、分享链接、任务关联和看板布局。gate67 与 .81 的 named67 首轮均拒绝 18 项，16 表不变。gate68 的 named68b 扩大到 21 项，增加保存筛选器、视图筛选器和栏目嵌套筛选器，均为 422。17 张表的行数及 xmin 快照不变，随后正常批量指派成功并检查到新增行。

使用候选二进制时指定 ASTERING_TEST_PROFILE 为对应目录名。所有记录均为合成输入。脚本要求临时数据库已注册，不直接更改基线。
