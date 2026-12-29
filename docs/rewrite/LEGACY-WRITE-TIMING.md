# .81 指派和删除的回写时序

`observe-witness317/assignees.error` 记录旧端首次指派成功后，紧接的重复指派 `SDK-249` 返回 500。该断言预期 400 / 4021。`observe-witness319/lifecycle.error` 记录评论、上传和权限检查之后，拥有编辑权限的用户删除任务 `SDK-244` 返回 500。该断言预期 204。历史日志只保留 HTTP 状态和代码位置，无法直接核对这两条 HTTP 响应的数据库 SQLSTATE。

.81 的 `HandleTaskUpdateLastUpdated` 在指派、评论和附件写入返回后异步运行。监听器先更新任务行，再更新项目行，并统一提交。重复指派在检查重复之前按项目、任务的顺序锁行，任务删除也按此顺序加锁。监听器和 HTTP 请求若各持一行再等待另一行，PostgreSQL 会回滚其中一笔。

独立诊断脚本以真实 .81 和合成项目复现相同两个 HTTP 分支。它只在独立数据库的指定任务上暂停真正的回写。观察到 HTTP 写者排在任务锁后再释放暂停，核对两个数据库连接相互等待，并从隔离数据库的计数核对新增一次死锁。诊断单独延后监听器事务的死锁计时，使原 HTTP 写者先发现锁循环。两种竞争均返回 500，数据库计数对应该类错误的 SQLSTATE 40P01。失败后指派仍只有一人，任务仍可见，文件原件可读。各自的串行对照使用另一新任务，待相同的新事务号在任务与项目两行可见后仅发一次目标请求，得到原有 400 / 4021 和 204。四轮共八个竞争分支各出现一次死锁，八个串行分支全部通过且无死锁。 [首次定位日志](/opt/astering/worklogs/a3/legacy-write-timing-sol/a.log) · [四轮压力复现](/opt/astering/worklogs/a3/legacy-write-timing-sol/stress.log)

## 夹具同步

`legacy_task_clock.py` 在每个旧端专属临时库为目标任务记录更新事务。记录同监听器事务一起提交，每个事务只计一次，避免多个监听器快于读取时漏数。成功向单个用户指派及单次解除指派各等一次提交，两个新增指派组成的批量写等待两次提交。评论和附件分别等待一次提交，然后执行原权限与删除断言。失败写入和不发监听事件的清空操作仍按原次序执行。等待上限为 8 秒，超时或出现多余提交立即失败。Rust 仍走原时序。

两份正式断言保留既有请求、角色、状态、回读和文件字节检查。所有写请求只发送一次。回写记录建在专属临时库，等待结束后清理。等待提交用于串行语义验收，独立诊断负责核对竞争。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=gate319
source "$L/pw-env"
flock "$L/versions.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/legacy_write_timing.py --rounds 4
for round in 1 2 3; do
  flock "$L/versions.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
    tools/rewrite/observe.py --out "legacy-clock-local-$round" assignees lifecycle
done
```

使用与 `observe-witness319` 一致的候选二进制，SHA-256 为 `9c6b5fec73dd5571e7f571410afca4de25c143188b7a0b159f8ecfbbf8773d50`。日志只留请求状态、预定义类别和事务计数。每轮证据名须使用独立且未出现的标识。

| 原用例观察 | 退出码 | 实测 |
| --- | ---: | --- |
| [第 1 轮](/opt/astering/worklogs/a3/observe-legacy-write-clock-sol-1) | 0 | 指派和生命周期均通过。 |
| [第 2 轮](/opt/astering/worklogs/a3/observe-legacy-write-clock-sol-2) | 0 | 指派和生命周期均通过。 |
| [第 3 轮](/opt/astering/worklogs/a3/observe-legacy-write-clock-sol-3) | 0 | 指派和生命周期均通过。 |

三轮中旧端和 Rust 的 `SDK-249` 均记录 201、400、403、404。旧端的 `SDK-244` 均记录 204、403、404，Rust 另有原有的 409 并发版本拒绝。两套用例的三轮观察均覆盖旧版写入、Rust 写入及旧版回读。 [退出码和日志](/opt/astering/worklogs/a3/legacy-write-timing-sol)
