# 用户归档导出在停机时的验收

`.81` 的导出接口返回 HTTP 200 后，任务通过进程内事件队列继续执行。正常停止命令等待旧服务的 HTTP 请求，随后停止调度并退出。导出受理事件没有持久化的待处理行或请求编号，旧服务在队列处理结束前退出时，`GET /user/export` 仍可能返回先前已经完成的归档。[受理接口](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/routes/api/v2/user_export.go#L106) · [事件队列](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/events/events.go#L92) · [导出监听器](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/listeners.go#L1755) · [旧服务停止顺序](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/cmd/web.go#L188)

Rust 在返回 200 前取得账户导出锁、文件编号与一致性读取快照，将归档工作登记到停机跟踪器。归档内容与元数据发布完毕后才完成任务。未发布成功时，旧归档仍可以读取。下载指向当前归档，进程正常退出只能证明等待结束，业务成功仍以新归档可下载为准。[Rust 受理与发布](../../server/crates/app/src/drive/export.rs#L108) · [Rust 停止顺序](../../server/crates/app/src/lib.rs#L423)

## 一次性环境和同步点

从 `.81` 合成库通过真实 HTTP 写入一个私有项目、任务和附件，生成并下载旧 ZIP。再增加第二个任务与附件，将同一份数据库和文件快照分别克隆给三组。每组都提交同一账户的导出，等待 HTTP 200。一次性数据库触发器以 advisory lock 暂停该账户更新 `users.export_file_id` 的事务，独立连接确认该 SQL 正在等待。此时服务已写好拥有两个任务和两份附件的新 ZIP，数据库及状态接口仍只能看到只含一个任务和一份附件的旧归档。

- 旧版先完成再停机。保持旧进程存活，释放事务并等待状态返回新归档 ID。通过本人下载接口验证 ZIP 和两份附件的实际字节，再发 SIGTERM。
- 旧版与 Rust 在途停机。在锁仍有效时发 SIGTERM，约 450 毫秒后才放行，记录进程是否仍存活。进程结束后使用同一份数据库和文件目录重启，不发送第二个导出请求。核对用户指针、`files` 元数据、目录哈希、归档内容和另一账号的下载拒绝。

只向当前用例自己创建的进程或 `.81` 容器发信号。数据库、文件和账号均在本地隔离实验网。回读本人的私有归档采用真实接口。这项验收覆盖本地文件发布和正常 SIGTERM。SMTP 发送、外部对象存储、整段数据库故障与 SIGKILL 有不同边界。

## 实测结果

`$L/stop-export-gate282-c.log` 记录同一 `.81` 快照的三组对照。旧镜像 ID 为 `sha256:b03e1f3d442ed669f1ccfe2e023c0c0b469fac1343ba5469e75c80b5f01a711c`。`gate282` SHA-256 为 `0a87089e2ba9e8e7364ab25d02b6b3d30864e3f5985857c1748f047fa1a52c27`。下列毫秒数自发出 SIGTERM 起算。三个用例在停机前后及重启后对比两条任务记录、附件关联和原件哈希，结果一致。

| 用例 | 结果 |
| --- | --- |
| `legacy-drained.exit=0` | 归档 ID 从 2 变为 4，本人下载验证新 ZIP 后停机。219 毫秒观察到进程退出 0。重启仍读到 ID 4，文件字节一致。旧导出原件移除。 |
| `legacy-signalled.exit=1` | 542 毫秒放行前进程已退出，退出码为 0。重启仍下载 ID 2，只含第一个任务及附件。磁盘上存在含全部内容的新 ZIP，数据库没有该文件的 `files` 行和用户归档指针。 |
| `rust-signalled.exit=0` | 483 毫秒放行前进程仍存活，514 毫秒观察到进程退出 0。重启下载 ID 4，两项任务及附件字节均符合预期，另一账号被拒绝。旧归档移除，目录没有新增孤儿文件。 |

首轮 `stop-export-gate282-a` 保留为探针调试记录。旧版控制组的目录里本来就有公开页锁文件。Rust 的密码确认下载与受控暂停的发布事务争用用户行锁，等待超过现有四秒锁超时后使实验失去同步点。正式测试在 Rust 持锁时只查询本人状态接口，并在发信号前再次确认发布仍处于等待。需要验明 ZIP 的字节时，在受理前、原进程发布后或重启后执行密码确认下载。

## 交接判据

- 暂停新导出受理后，让旧服务继续运行。对每一笔已知并获准核验的导出，使用请求前记录的归档 ID、请求时间和创建时间确认新归档，再让本人在原授权会话下载并验证新 ZIP 可用。旧 ID 仍可下载、HTTP 200、进程退出 0、目录中新出现一个 ZIP、日志写了「导出完成」，都不能单独证明发布完成。旧版的这条完成日志写在数据库提交之前。[旧版提交顺序](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/listeners.go#L1773)
- `.81` 的同一账户若存在多次受理，API 只暴露当前归档，没有逐请求状态。如果缺少请求前 ID、无法确认最后一次受理对应的新归档，或无法核验相关账户，则记录为待核实并延后停机或按发布方明确决定交接。保持原始项目和附件，保留一致性快照；由账户本人确认后再主动请求新的归档。
- 当前 CLI 可以把 Rust 既有导出会话锁单列为辅助计数。它是当前数据库中已授予的双键 advisory lock，`classid=0`、`objsubid=2`，第二个键为 `hashtext('export:' || user_id::text)`。锁消失只代表这次占用结束，归档通知和旧文件清理可以晚于释放。结合冻结入口、应用的正常退出及用户侧的新归档验证确认交接。`.81` 没有这一把锁，CLI 应把旧版导出待处理量明确记为未知。进程外 SQL 检查偶尔能看到已经开始的发布查询，仍看不到队列里尚未取出的事件。[Rust 导出锁和释放时机](../../server/crates/app/src/drive/export.rs#L109)

## 复跑

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
. "$L/pw-env"
export ASTERING_TEST_PROFILE=gate282
run="$L/stop-export-gate282-rerun"
status=0
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
  tools/rewrite/stop_export.py "$run" >"$run.log" 2>&1 || status=$?
printf '%s\n' "$status" > "$run.exit"
```

每一组有独立的 JSON 和退出码，完整运行包含旧版在途丢失归档的对照，预计整体退出 1。也可加 `--case legacy-drained`、`--case legacy-signalled` 或 `--case rust-signalled` 单独运行。`fixture.json` 记录旧归档的 ID 和摘要，`profile.txt` 与 `legacy-image.txt` 分别标识两端实际测试的程序。
