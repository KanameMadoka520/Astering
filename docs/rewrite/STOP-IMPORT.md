# 已受理归档导入的进程停机

用原版 `v2.7.1-aster.81` 在一次性合成数据库注册一个专用账户，向它的私有收件箱写入两个任务，各上传一份附件，再经用户数据导出接口下载原始 ZIP。探针校验 `VERSION`、一个项目、两个任务及两份附件的完整字节，直接把 ZIP 提交给 Rust `/api/v2/migration/vikunja-file/migrate`。每条导入用例都从只读合成基线建立新数据库并单独执行迁移，服务以 `/ready` 就绪。实验网禁止外出，附件目录属于当前探针，SIGTERM 仅发给该用例启动的 Rust 进程。

## 同步点

本地 PostgreSQL 触发器仅作用于合成导入者的 `vikunja-file` 成功终结语句。它在成功状态与任务、附件一起提交之前等待专用 advisory lock。发出 SIGTERM 前，客户端已经收到 HTTP 200，独立连接确认该成功终结语句正在等待、活动 claim 已提交。两份附件的原件已经出现在此次运行的目录内，哈希与原版归档一致，独立 SQL 会话还读不到项目、任务和附件记录。

端口拒绝新的 TCP 连接后继续扣留事务约 450 毫秒。正常分支解除等待并允许提交，回滚分支解除等待后由同一个触发器抛出 SQL 错误。回滚分支的错误终结语句不会经过该同步点。待原 PID 退出后核对数据库和全部文件，再用相同二进制、相同数据库与文件目录重启。比较导入状态、数据库 ID 和磁盘文件快照。成功场景还以导入者通过实际任务附件接口下载两份原件并验证字节，另一个合成账户必须被拒绝。

同步点覆盖受理后、附件已落盘、业务事务尚未提交的窗口。故障注入是数据库可用时的单笔事务错误。宿主机断电、SIGKILL、整段数据库断连及外部导入供应商另有边界。重启验证包含状态查询和约 450 毫秒的静置观察。

## 旧二进制对照

`stop-import-opt278-b.exit=1`。`opt278` 的 SHA-256 为 `f4ccd7bba2a14a9e4e095dce2ac5672dde0e6d0fc651e8e8ef458d28a5560241`。

两条请求返回 200。进程在放行前自行退出 0。两份原件随后全部清除，项目、任务和附件均未写入，活动 claim 仍保留且完成时间为空。重启读取相同的导入记录，结果与文件目录保持原样。此对照记录旧版退出后的即时状态。五分钟默认租约及过期释放行为见 [租约设置](../../server/crates/app/src/imports/limits.rs#L73)和 [导入契约探针](../../tools/rewrite/import_contract.py#L317)。

## 候选二进制结果

`stop-import-gate282-a.exit=0`。`gate282` 的 SHA-256 为 `0a87089e2ba9e8e7364ab25d02b6b3d30864e3f5985857c1748f047fa1a52c27`。下列耗时从 SIGTERM 起算，为本次单轮实测。

| 路径 | 停机过程 | 退出和重启状态 |
| --- | --- | --- |
| 正常提交 | 30 毫秒停止接受新连接，484 毫秒释放事务，500 毫秒观察进程退出 0 | 原 claim 已完成并释放。一个项目、两个任务、两条附件关联和两份原件都只写入一次。重启后导入者下载字节与归档一致，另一账户两次下载均被拒绝，数据库 ID 和磁盘文件快照保持一致。 |
| 事务错误 | 30 毫秒停止接受新连接，488 毫秒放行并注入错误，524 毫秒观察进程退出 0 | 原 claim 已完成并释放，状态为 `reported`。项目、任务、附件和文件表没有该次写入，原件目录没有残留文件。重启仍读到原终结记录，数据库和文件快照保持一致。 |

事务完成与关闭协调见 [导入受理及后台工作](../../server/crates/app/src/imports.rs#L220)和 [导入写入](../../server/crates/app/src/imports/store.rs#L17)。

## 复跑

从独立工作区执行。旧版两条用例预计返回 1，两个二进制均采用同一套验收断言。每次通过不同名称保存探针结果、日志和真实退出状态。

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
. "$L/pw-env"
export ASTERING_TEST_PROFILE=gate282  # 旧版对照使用 opt278
run="$L/stop-import-${ASTERING_TEST_PROFILE}-rerun"
status=0
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
  tools/rewrite/stop_import.py "$run" >"$run.log" 2>&1 || status=$?
printf '%s\n' "$status" > "$run.exit"
```

探针目录中的 `profile.txt` 标识二进制，`archive.json` 记录 ZIP 的版本、大小与摘要。`commit.json` 和 `rollback.json` 包含受理、等待、放行、退出和重启快照。可加 `--case commit` 或 `--case rollback` 单跑一条路径。
