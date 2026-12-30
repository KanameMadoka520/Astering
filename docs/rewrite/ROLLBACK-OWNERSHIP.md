# 回退期间的项目权限、删除与数据保留

既有回退演练验证原任务、附件、工时和项目版本能跨代保留。本次使用两个独立的合成项目，验证退回 .81 后实际发生项目权限撤销与账户删除，再升级时仍能正确保留应保存的数据、隔离已撤权数据并清理已删除的项目历史。[既有回退验收](ROLLBACK.md)

每次切换前关闭本轮应用进程。从停写后的最新数据库及文件目录复制到新副本，逐表和逐文件核对。实际执行 Rust `migrate status`、`migrate rollback-additions` 和 `migrate up`，并检查迁移前后业务数据。账户删除使用 .81 镜像中的正式 `user delete … --now` 命令和交互确认，删除范围限制为本轮通过 API 注册的新账户。探针使用普通账号及其项目权限，工时、历史、授权和账户的变动均通过真实 HTTP 或旧版应用 CLI 执行。

| 项目 | Rust 第一次写入 | .81 期间 | Rust 再次打开 |
| --- | --- | --- | --- |
| 保留项目 | 只读成员填报自己的工时。所有者保存含附件的项目检查点。记录工时和版本附件在授权时都能返回 304。 | 所有者撤销成员唯一直接授权，再新增任务。成员用同一仍有效的会话读取历史正文和附件，均被拒。 | 成员原先合法的 ETag 不能绕过撤权，工时详情、删除和历史读取被拒，工时集合不含记录。所有者能读到原工时、原检查点、附件字节和旧版新增任务，删除其他作者的工时仍被拒。 |
| 删除项目 | 新账户创建仅自己所有的项目并记录工时，保存含附件的检查点。 | 旧 CLI 删除账户，数据库核对用户和原会话已移除。重新启动 .81 后验证已删除会话被拒。 | 项目、任务、保存点版本实体、去重对象和历史引用清除。测试附件的网盘记录及磁盘原件已回收，旧会话无法刷新。工时原始行保留，普通 API 无法从已删除的归属读取它。 |

工时在失去项目／任务访问权后不可读，即使其作者是请求人。项目永久删除会清理整个项目历史。保留的数据和应清除的数据分别以定向 SQL 快照与公开 HTTP 验证，比较工时完整行、历史和文件内容的摘要。[工时与撤权约定](TIME.md) · [项目删除与历史约定](../project-versions.md) · [旧版账户 CLI](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/cmd/user.go) · [旧版项目历史清理](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/models/project_versions.go)

## 实测

使用冻结的 `gate287` 和本地 .81 镜像，CLI 修订依次为 `11/11 → 0/11 → 11/11`。核对 Rust 写入后的恢复副本时，136 个表和序列及 3 个文件完全一致。旧版账户删除命令确认成功，重启后的 .81 和 Rust 均对已删除账户的旧登录令牌及刷新凭据返回 401。

撤权成员继续使用第一次升级时签发的 JWT，用户资料仍返回 200。撤权后，.81 和 Rust 都对带各自有效旧缓存标签的历史附件请求返回 403。Rust 也对工时详情及删除返回 403，工时集合为空。所有者仍读出该工时，记录、保存点实体、去重对象和附件字节与停写副本一致。旧 CLI 删除另一账户后，定向快照显示该项目的历史和附件已清除。关联工时的完整行摘要未变，Rust 详情返回 404，按条目备注查询的集合为空。

两轮演练外层及探针退出码均为 `0`。最终证据见隔离日志目录中的 `rollback-ownership-gate287-b.log`、`rollback-ownership-gate287-b.exit` 和 `rollback-ownership-gate287-b/evidence.json`。这次覆盖计划停写、独占切换和最新副本恢复，也验证了旧版自身的缓存标签。同步双写和其他角色授予方式需独立验收。

## 复跑

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=gate287
. "$L/pw-env"
run="$L/rollback-ownership-gate287-rerun"
status=0
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
  tools/rewrite/rehearsal/rollback_ownership.py "$run" >"$run.log" 2>&1 || status=$?
printf '%s\n' "$status" > "$run.exit"
```

使用现有隔离合成实例及本地 .81 镜像和冻结的 Rust 二进制。每轮保留 HTTP 状态、迁移版本、二进制和历史文件摘要、定向数据库快照以及实际退出码。覆盖范围是独占写入的计划回退及再升级。
