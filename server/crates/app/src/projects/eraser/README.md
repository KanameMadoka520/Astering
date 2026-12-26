# 项目删除与过期任务

SDK 156 对照旧版 `pkg/models/project.go`、`project_test.go`、`task_delete_cron.go` 和 `tasks.go`。数据库沿用 .81 PostgreSQL 模式。文件清理共用 [网盘策略](../../drive/README.md) 和 [历史保存点](../../versions/README.md)。

## 两种操作的范围

- `DELETE /projects/{id}` 要求当前项目管理员。成功为 204。整棵子树和各自的保存点、计划、看板、任务、附件关系、评论、打卡、分享、订阅和项目 Webhook 都会永久删除，包括归档项目与软删任务。界面需在提交前明确列出影响及永久性。普通任务的 30 天恢复窗口不适用于删除整个项目。
- 普通任务删除先留下 `deleted_at`。仅在单独启用 `ASTERING_JOBS_TASK_EXPIRY=1` 的进程里，启动时和此后每个整点清理严格超过 30 天、无任何保存点引用的任务。默认关闭。日常操作不需要开启清理服务才能恢复任务。恢复旧项目版本时会重新检查项目和任务，版本本身保留的任务不会被过期扫描移除。
- 项目管理员链接仅能对分享的根发起整棵子树删除，不可对后代单独发请求。所有分享链接均不可读取历史版本或其附件。链接可读当前授权范围内的任务附件。账户和团队成员撤权后再次取图时重新检查当前权限，旧 ETag 不能续权。文件上传者保留网盘原件，失去项目权限后看不到引用此文件的任务、保存点名称或地址。重新获授项目可读权限后可读取该项目的历史。
- 非所有者不可删除其他人拥有且已设为其本人默认项目的节点，即使该节点只是请求目标的后代。返回 412 和业务码 3012。其他用户将同一项目设为默认不会阻止删除，成功时清空这些默认指向。API Key 要求 `projects.delete` 及当前角色。伪项目不可删除。
- 任务工时和既有通知按 .81 保留，放弃项目记录后不会由此取得项目访问权限。删除附件引用不会抹除上传者个人网盘里的文件。无所有者的旧原件和访客上传需在事务成功、所有任务和历史等引用都已解除后才尝试回收。进程在提交后中断可能留下未回收文件，需在隔离副本按引用核对后重试，不能按文件名盲删。

## 并发与回退

先对真实父子层级与授权闭包相互校验，顺序锁定祖先、分支、视图、桶和任务。等待后重新读取范围、身份与角色。范围变化或默认项目写冲突返回 409，用户需在重新确认后再发起删除。实际移除的任务、项目 ID 集合与目标不符会回滚整笔操作。过期清理按主键游标每批 512 个候选，分别按所属项目处理。跳过正在变更的项目或任务，锁后重查归属、删除时间和历史引用。迁移异常缺少保护引用时另查历史实体，保守跳过并告警。两实例同时启动不会重复移除同一批实体。

切换前关闭调度并排空旧写入，验证同一时点的完整数据库、配置、原件备份和隔离还原。先检查 [历史清单](../../versions/audit.sql) 与将到期记录，再决定是否启用单个清理进程。演练和回退期间不得让 .81 和 Rust 同时清理。事务未提交可直接回滚。已提交的硬删除无法靠切回旧二进制、项目自身版本或关闭进程撤销。需要从删除前已验证的备份在独立环境恢复，核对业务增量之后再制定回写方案。

## 复跑与合成数据

在仓库根执行。只使用实验室的 identity 库，关闭与此库相连的其他定时处理程序。两个测试串行执行，不访问外部邮箱、模型或 Webhook。

```bash
export CARGO_BUILD_JOBS=2
export ASTERING_LAB_DIR="${ASTERING_LAB_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/astering3-lab}"
tools/rewrite/lab status
(cd server && flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 cargo build --locked -p astering)
(cd server && flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 cargo test --locked -p astering --lib projects::eraser)
(cd server && flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 cargo clippy --locked -p astering --no-deps --all-targets -- -D warnings)
tools/rewrite/lab run python3 -Bu server/crates/app/src/projects/eraser/interop.py
tools/rewrite/lab run python3 -Bu server/crates/app/src/projects/eraser/expiry.py
```

- `interop.py` 的 checks、concurrency、media 共八组，通过 .81 和 Rust 双向创建、授权、删除，验证多级分支、归档、默认项目、撤权、坏闭包、网盘原件和保留在另一项目的历史文件。通过仅作用于本次生成子项目的触发器让删除失配，核对数据库回滚和原件仍在磁盘。
- `expiry.py` 共四组。先创建 .81 保存点，完全停止旧进程才设置测试任务到期。两实例并行处理额外 520 条过期样本。覆盖 30 天内、已恢复、锁竞争、缺失保护引用、失败重试、删除最后一个保护点及旧版保存点还原后的评论与打卡。

仍需迁移副本验证、真实掉电恢复、超大树与大量历史文件长时压力测试、任务删除事件订阅和页面确认流程联调。当前实现没有外发项目删除事件。
