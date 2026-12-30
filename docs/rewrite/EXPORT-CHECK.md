# 个人导出夹具复验

2026-12-27 的 `witness64` 观察中，.81 在准备个人导出数据时，评论创建成功，紧接着的附件上传 `SDK-253` 返回 500。此时尚未发起导出请求。原有失败记录保留。

## 原因与处理

在该失败落盘前约 0.47 秒，合成实验库的 PostgreSQL 记录了死锁。两个事务分别卡在读取任务并加行锁和更新项目时间。在全新的独立副本中，连续新建项目、任务、评论并上传同一个合成 PNG，第 3 次上传耗时 1.007 秒后返回 500。脱敏后的死锁语句与首次记录相同。

- .81 的[评论提交](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/task_comments.go)触发[异步监听器](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/listeners.go)。`HandleTaskUpdateLastUpdated` 在同一个事务内先更新任务，再更新项目。
- [上传附件](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/task_attachment.go)时，.81 的[任务写入锁](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/task_mutation_locks.go)先锁项目及视图，再锁任务。评论的 HTTP 响应不能证明异步监听器已经提交。
- [导出脚本](../../tools/rewrite/export_http.py)仅在自己新建的临时数据库中，读取合成任务和项目在评论前的 `xmin`。提交评论后，等两行同时出现同一新事务的版本，再上传一次附件。只读查询的轮询间隔为 50 毫秒，10 秒未完成即失败。时间戳在同一秒中可能相同，因此直接检查两行的事务版本。

此次修改隔开了测试准备步骤的并发窗口。.81 自身的锁顺序未改，实际并发写入仍可能触发死锁。脚本没有重试评论或上传，对 201、压缩包、文件字节、权限、密码和降级读取的断言保持有效。

## 复验

在已有[隔离实验环境](IDENTITY.md#本机复跑)内，从仓库根执行。指定已构建候选二进制所在的 profile，并为每次观察选用未使用的目录名。

```bash
ASTERING_TEST_PROFILE=gate64 tools/rewrite/lab run python3 -Bu tools/rewrite/observe.py --out export-check64 export
```

- 调整后，在同一独立副本中创建 24 个不同的合成项目和任务，24 次单次上传均返回 201。
- 另外用独立目录完整执行一次 .81 → Rust → .81。观察器记录 `export PASS`，旧版 `SDK-253` 仅出现 201。候选二进制的 SHA-256 与原始观察一致。新旧记录分别保留，不能据此把整个原始运行标为通过。
- 独立模拟检查了旧版本号、仅一行变化、等待超时和非临时数据库。前两种情况继续等待，超时会使套件失败，非临时数据库在发起 SQL 或 HTTP 前被拒绝。

## 候选服务的真实并发写入

[并发脚本](../../tools/rewrite/attachment_contention.py) 在新的实验库副本上启动两个独立的 Rust 服务进程。两个进程共用该库和临时文件目录，各自在回环端口接收 HTTP 请求。测试创建一个项目、两项任务，并授予编辑和只读权限。执行时使用已经编译的候选二进制。

```bash
ASTERING_TEST_PROFILE=gate66 tools/rewrite/lab run python3 -Bu tools/rewrite/attachment_contention.py
```

一次完整运行会让两个进程互换评论、上传职责。两项任务分别作为评论和上传目标，项目所有者与编辑者分别作为评论人和上传人，共 32 对并发请求。所有请求都通过线程屏障同时放行。其中 8 对还在临时库中事先锁住项目行，确认两个写入事务已进入同一等待链后立即释放。未看到这两个等待者会使测试失败。这一检查用于区分客户端同时发起请求与数据库内确实发生竞争。

2026-12-27 的 gate66 验收通过。16 对写同一任务，16 对写同项目的不同任务。其中 16 对由两位不同用户发起。64 次写入全部返回 201，未重发请求。两端都能读到 32 条评论和 32 个独有附件。重启 .81 后，原只读账号可读到相同的内容和关联。检查项目包括以下各项。

- 评论文字、作者、任务归属，附件上传人、目标任务、文件编号、文件名、字节数、个人网盘所有者，以及逐个下载的完整 PNG 字节。
- 只读与无关用户的写入拒绝，跨任务下载拒绝，撤销编辑权后两个进程上已有会话的读写拒绝。编辑者仍能下载自己网盘中的原件，项目所有者不能借此读取他人的个人网盘。
- 两个候选进程退出后和 .81 回读后，分别核对数据库关系、文件数量和磁盘原件。该临时库两次检查的 PostgreSQL 死锁计数均为零。这一结论限于所测组合。

## English summary

An asynchronous .81 comment listener locks the task and then its project. Attachment creation locks those rows in reverse order. A fresh clone reproduced the PostgreSQL deadlock on the third upload. The fixture now waits for both rows to show the same new committed transaction before sending one upload. All 24 uploads and the independent archive round trip passed. The original observation still records the failure, and the .81 server still has the lock-order race.

Two Rust processes also handled 32 concurrent comment and upload pairs in one temporary database. Eight pairs were observed waiting on the same project lock. All 64 writes returned 201, and the isolated database recorded zero deadlocks. The test verified task associations, original bytes, ownership, permissions and revocation, then reread the same records through .81.
