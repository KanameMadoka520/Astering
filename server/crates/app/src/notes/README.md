# .81 私人笔记与原始转录

保留现有 PostgreSQL 的 aster_notes、aster_note_segments、aster_note_organizations 及序列、索引、时间精度。数据库已经是 .81 时不复制内容，也不重新编号。笔记只接受有效的人类 SID，管理员和团队权限不赋予他人笔记访问权。应用层将私密响应设为 no-store。标题、正文、转录文字、搜索词和令牌不应进入日志。

## 客户端对接

路径以 /api/v2 开头。

| 路径 | 行为 |
| --- | --- |
| GET /notes | 接受 page、per_page、q 与 pinned。置顶优先，再按更新时间和 ID 倒序。只返回摘要及计数，编辑前须单独读取正文。 |
| POST /notes | title 必填，支持 content 和 pinned，返回 201，初始 revision 为 1。标题最多 250 个 Unicode 字符，正文不超过 8 MiB UTF-8 字节。 |
| GET /notes/{id} | 返回标题、正文与计数，正文为空时省略 content。非所有者和不存在均返回 404。 |
| PUT /notes/{id} | 传完整 title、content、pinned 和 expected_revision。未改动不增加版本，冲突返回 409 note_revision_conflict，保留客户端草稿并请用户选择如何合并。 |
| DELETE /notes/{id} | 沿用 .81 永久删除行为。建议显示分段数量及确认，并带上 ?expected_revision=N。事务内同时清理本篇分段及整理记录。保留其他笔记、网盘、任务与聊天。 |
| POST /notes/lookup | 私密搜索词放在 JSON 内，可按 q、pinned、日期、时段或转录片段匹配，返回至多 12 个候选标题、日期及匹配分段编号。无正文或转录文本。 |
| GET /notes/{id}/segments | 取原始转录。per_page 至多 100。用 after_id=next_cursor 向前分页，latest=true 直接取末页，不能和正数 after_id 同用。 |
| POST /notes/{id}/segments | 保存包含 client_id、text、start_ms 和 end_ms 的最终文字，返回 201。单段最多 64 KiB，不保留音频。 |
| POST /notes/{id}/segments/import | Android 等离线设备补传，返回 201 和 segment、stats，支持 recording_id、recording_started_at、recording_offset_ms、captured_at、timezone、timing_estimated 及 append_to_article。 |

每个最终句子只生成一次 UUID，重试须保留原始文字、时钟、录音批次及当时的写入正文偏好。相同请求返回首次落库的分段，不增加计数。UUID 相同但内容、标记或时间不同返回 409 note_segment_conflict。原始分段和可编辑正文分开计数。只有真正附加到正文才增加文章版本；已满时 article_appended 为 false，原始句仍保存。正文直接在数据库追加，摘要从已存的前 180 字及新句增量计算。没有采集时钟时用累计偏移标记，不能用入库时间冒充录音时间。

语音检索的 date_from 包含、date_until 不含，按账户时区计算，最多 31 个自然日。time_field 可取 activity、created、recorded、latest_recording。day_part 只支持单日，按当地 12 点及 18 点分界。transcript_contains 只在带日期的录音检索内使用，须匹配同一句的真实采集时刻。禁止通配符，旧录音缺少采集时钟时不会猜测日期。最新一次录音按采集时钟判断，不受上传先后影响。

## 隔离恢复检查

`audit.sql` 在只读事务内汇总数量、逻辑字节数、归属、计数、采集时间及整理记录异常。先在隔离源库运行，备份恢复到隔离目标后再次运行，同一份快照结果应该相同，所有 broken_ 开头的列都应为零。异常需先调查，脚本不会修改数据。需另行验证正文和分段逐条一致、序列继续生成不冲突的编号、撤权后无法访问，以及正在运行的整理和录音会话切换行为。不要对生产用户运行写入测试。

## 复跑与合成数据

在专用实验室已有空白 .81 identity 库和内网容器时，从仓库根执行。

```sh
export CARGO_BUILD_JOBS=2
(cd server && nice -n 10 cargo build --locked -p astering)
(cd server && nice -n 10 cargo test --locked -p astering --lib notes)
(cd server && nice -n 10 cargo clippy --locked -p astering --no-deps --all-targets -- -D warnings)
tools/rewrite/lab run python3 -Bu server/crates/app/src/notes/interop.py
tools/rewrite/lab run docker compose -f tools/rewrite/compose.yml exec -T db psql -X -v ON_ERROR_STOP=1 -U lab identity < server/crates/app/src/notes/audit.sql
```

4 项单元测试和 7 组 HTTP 联测通过。包括 .81 新旧双向读写、权限隔离、无操作保存、并发编辑、同一录音并发重试、采集时间精度、游标、纽约夏令时、正文满 8 MiB 时保留原始转录，以及删除保护和清理。测试只使用随机合成账户和数据。

## 待接入

`segments::persist` 是在线 ASR 最终句和离线补传的共同事务边界。未来接入实时 ASR 需在返回最终事件前提交，不能在持有数据库锁时等待模型。现阶段没有接入在线录音 WebSocket、语音连接列表、外部整理模型和阿罗娜工具授权。仍需真实 Android、不同数据库时区数据版本、极端夏令时边界、长录音压力与迁移回滚验证。
