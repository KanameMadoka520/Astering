# 请求取消后的 PostgreSQL 连接复用

## 现象和范围

`board-ui319b` 在 390 像素浏览器里读取看板栏目得到一次 HTTP 500。对应的私有 PostgreSQL 会话先报告已处于事务中，随后拒绝设置本次读取的隔离级别。没有同时记录到这一连接此前的全部请求与取消时点，因此对该次点击只能保留这一层归因。另有 [.81 旧服务写入的监听器时序](LEGACY-WRITE-TIMING.md)，两项问题分开跟踪。

在独立空库里可精确复现取消事务开始后的连接复用问题。SQLx [0.8.6 的 PostgreSQL 事务代码](https://raw.githubusercontent.com/transact-rs/sqlx/v0.8.6/sqlx-postgres/src/transaction.rs)在等待服务器应答后才增加事务深度。在该次等待中取消，清理逻辑可能看不到已经开始的事务。[0.9.1 对应实现](https://raw.githubusercontent.com/transact-rs/sqlx/v0.9.1/sqlx-postgres/src/transaction.rs)在等待前登记深度。修复采用发布的 0.9.1 和工作区锁文件。未添加请求重放，也未在下一次业务操作失败后静默忽略错误。

## 判定方法

[测试](../../server/crates/app/src/config/database/cancellation.rs)使用最多一条连接的池和独立观察连接。观察者持有同步锁，等 PostgreSQL 确认另一端已执行到事务内的等待点后，丢弃该请求的 future，再释放锁。下一次借出必须为同一个后端 PID。检查上次事务没有遗留锁，新的读取能正常设置隔离级别并提交。循环十次，最终要求遗留次数为零。执行器只接受隔离测试环境和显式测试程序，在它创建的一次性库上运行，退出后回收。

| 组合 | 结论 | 证据 |
| --- | --- | --- |
| 0.8.6 旧构建 | 10 次均遗留，测试按预期失败 | `cancel-sqlx086.log` |
| 0.9.1 小型对照 | 同一测试 10 次均正常 | `sqlx091-smoke.log` |
| 0.9.1 完整后端 gate321 | 同一测试 10 次均正常 | `cancel321.log` |
| gate321 + pw321i | 1366、390 的单条、批量与回执异常处理通过 | `board-ui321a`、`board-ui321b` |

## 复跑

从仓库根执行。使用隔离库，测试程序与普通服务必须来自同一快照。

```bash
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=gate321
tools/rewrite/lab run python3 -Bu tools/rewrite/connection_cancel.py "$ASTERING_LAB_DIR/gate321-test-bin"
tools/rewrite/lab run python3 -Bu tools/rewrite/postgres_versions.py
```

## 升级范围

- 工作区依赖统一 PostgreSQL 与 Tokio 功能，保留主服务和离线源转换的各自功能组合。只在编译时拼接固定查询，动态字段限定为内部目录、排序映射、已核验的标识符。普通数据值继续绑定参数。迁移的多语句执行仅使用内嵌脚本及 PostgreSQL 方言的既定替换。
- 分页查询的偏移和页长改为绑定值。笔记搜索分别覆盖无日期、有限日期、录音分段及最新录音分支。项目历史逐段读取的类型、顺序及归属校验保留。
- `postgres321a` 对 9.5.25 至 18.7 共 11 个主版本重演升级、读写和回退。四项 `creation-write-321a` 复查双进程并发和响应丢失。`cycle321a`、`rollback321a`、`ownership321a` 在一次性环境复查保留新写入的回退和旧端撤权、删除后的重新升级。
- `gate321-test` 有 308 项通过、34 项依赖隔离环境的测试默认跳过。上面的取消测试另行运行，不能将默认跳过项计入通过数。
