# 导入与异步任务 / Imports and job ownership

[隔离验收](../../tools/rewrite/import_contract.py)先从合成库只读转储恢复临时副本。依次运行 .81、Rust、第二个 Rust 进程和 .81。只向本机实例发送请求。远程来源使用临时配置，仅生成登录地址、查询状态、拒绝无效回执和忙碌请求。外部服务器没有收到访问。

| SDK | 正常路径 | 拒绝和恢复 |
| --- | --- | --- |
| 110–113 | CSV 自动检测、跨行引号、分号、跳过行、预览无写入、标签、截止日期、最高优先级和完成标记 | 无名位置式配置及列映射拒绝。只读令牌、已撤销授权和错误作用域不能导入 |
| 114、116、121、123、124、126 | 两个账户分别生成 Microsoft To Do、Todoist、Trello 的六份授权地址并核对权限、回调、独立 state 和本人的最新状态 | 未登录、错误回执、禁用来源均拒绝。Rust 限制 Trello 授权时间为一小时，并使用 Todoist 的 app 子域名 |
| 118 | 本人的 Planka 最近状态，禁用后不再提供入口 | 忙碌账户优先返回 412。旧版无效登录可留下失败记录，新端在认领前拒绝无效输入 |
| 119、120 | TickTick 文本的完成状态、时区和截止时间在重启后保持 | 文件、任务和最新状态均按账户隔离 |
| 127、128 | 旧格式 ZIP 保留优先级并重新分配标识 | 源数据中的旧账号不会成为负责人，损坏压缩包拒绝 |
| 129、130 | Wekan 的归档、正文和空集合映射，四种文件都在两个方向完成读取 | 拒绝以数组位置代替具名记录，保留允许为空的列表 |

## 竞争与事务

- 读取状态可能回收过期占位。状态读取和回收处于同一个经过授权的事务中。等待行锁时凭据到期，恢复和认领都必须回滚。两个进程同时运行时，不同账号可以各自导入。针对同一账号以数据库唯一约束做最终裁决。
- 如果已经有导入进行中，在发送远程授权请求之前先检查。预检只回滚，不持锁跨越网络。最后提交前再核对凭据。模拟导入在写入后令凭据过期，检查没有残留任务。
- 新端对空文件和缺少 CSV 配置返回 400，旧端 422。拒绝时检查持久数据。旧端留下的错误历史保留，切回旧端时再次读取。新端仍拒绝重复文件字段。

## 复现

使用独立实验库运行 `tools/rewrite/lab run python3 -B tools/rewrite/import_contract.py`。2026-12-28，im107a 在测试脚本等待读取空结果时中止，后续用显式布尔查询判断不存在。im107b 在 gate107 上输出 18 组通过。另见 [模拟供应商](../../tools/rewrite/provider_http.py)。普通构建仅覆盖 115、117、122、125 的拒绝和状态边界，模拟协议的成功导入单列，不计真实服务成功。

A disposable database verifies ownership, parsing, rollback, expiration during lock waits, and two-way restart compatibility. No request goes to an actual provider. Positive cloud-import tests run separately against isolated protocol fixtures.
