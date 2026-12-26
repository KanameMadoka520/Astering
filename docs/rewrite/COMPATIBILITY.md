# HTTP 接口兼容性

以 e85623b711d479b37246e5506ee29a90e5fa9dee 为对照。独立 Rust 服务包含一份静态结构快照，运行时不需要 Go。只有校验快照时才需要旧项目的工具链。

- `python3 -B tools/rewrite/specification.py` 从 `NewCanonicalAPI` 重建 OpenAPI 并逐字比较，方法和路径必须等于 [369 行 SDK 台账](PARITY.csv)。仅在人工确认基线变化后使用 `--update`。
- `tools/rewrite/lab run python3 -B tools/rewrite/preview.py python3 -B tools/rewrite/contract_http.py` 在回环临时进程检查默认配置的 OPTIONS 和文档。需要 requests、PyYAML、已编译的候选服务和准备好的隔离库。
- `tools/rewrite/lab run python3 -B tools/rewrite/legacy_http.py` 从旧数据开隔离副本，先用旧进程、再用新进程、最后用旧进程读写同一组资源，核对旧客户端的分页头、权限头、任务、标签、栏目、评论、归组、拒绝及响应结构。脚本的运行条件同 [迁移](MIGRATION.md)。

## 2026-12-27 本机记录

- check-specification 复现规范快照。check-contract2 匹配 525 项，含 v2 的 355 项及 v1 的 170 项。默认关闭的 14 项涉及 OpenID、Unsplash、Todoist、Trello 和 Microsoft To Do，另需按提供商验证。
- OpenAPI 3.0.3 与 3.1.0 均逐一比较 JSON 和 YAML。验证子结构链接、离线文档脚本、v1 Swagger 与两条 Atom 地址的未登录响应。
- legacy-http4 通过上述往返测试。v1 资源适配仅允许预先登记的路径和方法，在进程内交给鉴权后的业务路由，保留独立的会话、流式及协议入口。

路由命中只能证明方法已接线。仍须逐项对照实际返回值、权限、错误码、并发与副作用。运行实测前不得把文档快照或 OPTIONS 计为 SDK 验收通过。

## 站点开关

`tools/rewrite/lab run python3 -B tools/rewrite/features_http.py` 分别启动默认和受限的临时服务。features4 通过。公开元数据与 .81 合成站点逐字段比较，单独处理版本、地址、结构链接和关闭注册。关闭评论后不再提供评论路由、评论回应、令牌授权和 MCP 目录项，任务只保留自身回应。手动恢复的阿罗娜操作也须重新检查。关闭配置只影响在线访问，不删除历史评论。管理员变更服务环境后需重启。

浏览器运行 `tools/rewrite/lab run python3 -B -c 'import sys; sys.path.insert(0,"tools/rewrite");from preview import run;sys.exit(run(["node","web/tests/features.mjs"],restricted=True))'`。测试仅使用合成库，验证登录公告显示纯文本、外链协议限制、关闭附件和评论后没有无效请求以及任务回应仍可用。站点元数据缓存随当前登录释放。
