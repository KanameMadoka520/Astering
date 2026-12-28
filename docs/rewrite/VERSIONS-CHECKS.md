# 项目版本、计划与恢复的双向验证

2026-12-28。对应 [SDK 迁移清单](PARITY.csv) 187 至 198。新增 [versions_contract.py](../../tools/rewrite/versions_contract.py)，与[版本互读](../../server/crates/app/src/versions/interop.py)、[定时任务](../../server/crates/app/src/versions/jobs.py)、[大项目样本](../../server/crates/app/src/versions/scale.py)各自独立。这里对照实际 .81 与 Rust 的 HTTP 结果，重点覆盖旧库上的并发、拒绝及事务副作用。自动调度器的到期竞争、损坏对象和项目归档仍见既有脚本。

以下均以 `/api/v2/projects/{project}/versions` 为前缀。

| SDK | 方法和路径 | 检查位置 |
| --- | --- | --- |
| 187、188 | GET、POST 根路径 | `invalid`、`contend` 检查分页、请求重试和并发创建 |
| 189 至 191 | GET、PATCH、PUT `/schedule` | `schedule` 检查每日计划状态、下一次执行时刻、布尔值及无变化请求 |
| 192、193 | DELETE、GET `/{version}` | `invalid`、`transfer`、`commit_failure` 检查精确确认名、当前授权、回滚 |
| 194、195 | GET `/{version}/entities` 及 `/{kind}/{entity}` 单项 | `invalid`、`transfer` 检查页大小、种类、键、被保存的任务标题 |
| 196 | GET `/{version}/files/{file}` | `media`、`transfer`、`replay` 检查原件字节、私有缓存、撤权和重启 |
| 197、198 | GET `/{version}/preview`、POST `/{version}/restore` | `transfer`、`contend`、`recheck`、`commit_failure` 检查恢复、反向恢复、权限与回执 |

## 同库互读、回退与权限

- 一端上传合成 PNG、建立任务附件、启用两种周期目标并保存。另一端删除附件、新增另一张附件，写入带图评论、进度并改标题。预览后再真实打卡，原计划保持有效。恢复保留实际打卡人及进度、原评论和其图片。数据库按行核对评论、打卡、进度、时间记录、项目成员与团队、分享和定时计划。本组没有新增计时记录。
- 原附件恢复为新关系，原件不复制。当前评论使用的新附件仍可下载。用自动生成的恢复前版本在另一端回退，读回应有的标题和两个原件。两端各担任一次保存端和恢复端，.81 写入的 `data-src` 和 Rust 写入的 `src` 都参与这轮检查。
- 被移除的管理员带着旧 ETag 请求历史文件，仍获 403。当前编辑者可读历史和预览，不得删除、查看计划或提交恢复。编辑者预览的计划散列不能由管理员直接使用。分享可读原项目，不能读历史。匿名历史下载返回 401。版本 JSON 及错误响应检查 `no-store`，不得带出评论正文。成功下载与 304 都检查 `private, no-cache` 及 `Vary` 中的 Authorization、Cookie。
- 两个进程同时请求，先持有项目行锁，并从当前临时库的阻塞关系确认两个请求都已等锁。同一请求编号的保存只生成一条记录，恢复只产生一对恢复前与恢复后版本。两个不同请求竞争同一预览，结果为 200 与 409，失败方重试仍被拒绝。另一轮从父项目的团队继承管理权，等锁期间从合成库撤掉团队成员，两端均 403 且项目数据不变。通过 HTTP 重新加入后恢复成功，再移除成员，已成功的请求也不能越权重放。
- 测试在临时库添加仅在提交时抛错的约束触发器。两代服务分别执行保存、恢复、删除，均获 500，逐表比对行事务号和物理位置，未留下部分写入。去除故障后，另一代可用同一请求完成恢复。两代进程先后重启，再次读取同一回执及原件。

## 兼容修复与保留差异

[版本入口](../../server/crates/app/src/versions.rs)将非法数字路径按 .81 返回 422。未知实体种类为 422，已知种类下查无此键为 404。空 `page` 和 `per_page` 使用默认值，版本列表每页 24 条，预览及实体每页 50 条。创建、删除、更新计划与恢复拒绝数组和未声明字段。请求携带 SDK 的 `$schema` 不改变回执。错误的 `project_id` 或 `owner_id` 不能随合法载荷写入。

.81 的计划 PUT 接受空对象及 `enabled: null`，实验中两者都会关闭原有计划。Rust 要求显式布尔值，两者均返回 422 并保留原状态。两端都会拒绝把带只读字段的 GET 结果原样 PUT。空 PATCH 均为 304。实测 .81 的非空开关替换返回 422，Rust 支持有效 JSON Patch、无变化 304 和条件测试失败 409。Rust 切换后的状态及下次执行时间均由 .81 读回。

## 文件权限及复现

运行前按[隔离恢复工具](../../tools/rewrite/restore.py)准备好本机内网合成基线。每次新建独立数据库和临时文件目录。旧版容器以 UID 1000 运行，宿主进程生成的私有原件可能属于另一个 UID。若未对齐，旧端可能将尚在磁盘的文件判为缺失，历史下载出现 500，预览或恢复被阻止。脚本只对临时目录下已核对字节且不是符号链接的合成文件按夹具设置 UID/GID 1000，保持文件模式。实际 .81 → Rust → .81 切换时须保持服务文件所有者和私有目录访问权限一致，独立验证反向读取。只检查数据库中的文件行无法证明可回滚。

```sh
ASTERING_TEST_PROFILE=gate98 tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/versions_contract.py
```

本轮 `gate98-versions-10.log` 和 `.exit` 在隔离实验室工作日志目录。11 组 PASS，退出码 0。[审计 SQL](../../server/crates/app/src/versions/audit.sql)核对 28 个保存点，清单、引用、对象链接及回执未见错误，无游离对象、遗留计划或数据库死锁。本次脚本 SHA-256 为 `ab70a1deacea6eb81b6cdcc38b4976c4e2228282ba84a670a18b94c91c13e97d`。
