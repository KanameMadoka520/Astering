# CalDAV 任务正文兼容性

日历使用 VTODO 的 `DESCRIPTION` 传递 Markdown。任务 API 默认返回编辑器 HTML，两者共享同一份任务记录。连接方式、权限、时间和提醒的约定见 [CalDAV 接口说明](../../server/crates/app/src/dav/README.md)。真实客户端的发现、查询、重复任务、冲突及跨版本增量同步见[独立 CalDAV 客户端复验](DAV-CLIENT.md)。

## 写回时会发生什么

| 客户端提交的内容 | 服务端行为 |
| --- | --- |
| 仅改标题，省略 `DESCRIPTION` | 保留正文，跳过原文的 Markdown 转换 |
| 读回的日历原样提交，或把 `**粗体**` 改为 `__粗体__` | 若规范化后的 Markdown 相同，保留原始 HTML，包括下划线、表格对齐和编辑器属性 |
| 修改实际内容 | 把新内容转成 HTML，按任务正文的白名单清洗后保存 |
| 空字符串或纯空白 | 清空正文 |
| 非空 Markdown 转换后只剩空内容，如独立的原始 HTML 块 | 返回 400，保留原记录。新建时不留下空任务 |
| 不支持的字符集、二进制属性或编码 | 返回 400，整次写入回滚 |

[`changed.rs`](../../server/crates/richtext/src/changed.rs) 先比较原始字符串，必要时将提交的 Markdown 转成 HTML 再转回 Markdown。比较前保留行首缩进，以区分普通段落和代码块。实测 .81 和 Rust 在间隔超过一秒的三种保存中都保留了原始 HTML，同时仍更新任务时间和 ETag。客户端应使用最新的 ETag。

[`calendar.rs`](../../server/crates/app/src/dav/calendar.rs) 在项目授权和大小检查后批量转换，GET 与 REPORT 共用同一导出路径。只在日历传输时转义反斜线、换行、逗号和分号，按 UTF-8 字符边界折行。[`parse.rs`](../../server/crates/app/src/dav/parse.rs) 在读取属性前展开折行，识别引号内的冒号与分号。只读取正文文本，不访问 `ALTREP` 指向的位置。提醒中的 `DESCRIPTION` 不覆盖任务正文。

普通本地密码登录时，仅将目录可见的用户名转换成用户提及，链接和代码内保留文字。日历应用密码及仅有日历权限的 API 令牌提交的 `@用户名` 按普通文字处理。原有提及随未修改的正文保留。转换与 REST API 共用并发上限，单篇输入及转换结果分别限制为 1,000,000 字节，避免过宽表格补齐时生成过大的响应。

## 隔离复验

在已有的[合成实验环境](IDENTITY.md#本机复跑)内，从仓库根执行。脚本检查容器与内部网络身份，读取 `reference` 的备份，在随机命名的临时数据库和独立文件目录内执行 .81 → Rust → .81。退出时清理本次副本。测试记录只输出断言名和计数。

```bash
(cd server && cargo test --locked -p astering-richtext)
(cd server && cargo test --locked -p astering --lib dav::)
(cd server && cargo build --locked -p astering)
tools/rewrite/lab run python3 -B tools/rewrite/dav_markdown.py
```

[互通脚本](../../tools/rewrite/dav_markdown.py) 分别由两端创建带中文的样例，核对 GET 的 Markdown、Rust REPORT、任务 API 的 HTML、原始日历响应直接 PUT 及重启读回。每条记录跨重启按原 HTML 字符串比对。比较两端分别生成的 HTML 时，忽略标签缩进、空元素闭合方式和新增的链接 `rel`，保留文字、代码块内换行、链接目标、图片说明、列表状态和提及属性。

## 2026-12-27 本机结果

15 组样例在两端各写一次，共 30 篇正文。样例涵盖中英文混排、普通段落中的 `&`、四级标题与有序列表、无序列表、勾选状态、引用、带语言的代码块、普通和对齐表格、带查询参数的链接与图片、提及、硬换行与标点、行内格式、分隔线和反斜线。

- .81 创建后，Rust 读回并原样保存 15 篇，另创建并原样保存 15 篇。最后重新启动 .81，读回全部 30 篇。三个阶段的日历 GET、REST API 的 `?format=markdown`、默认 HTML 及临时数据库 `tasks.description` 比对均通过。Rust REPORT 返回的 30 篇正文与逐篇 GET 一致。
- 两端都通过省略正文、原样回传、同义改写、编辑、显式清空五项检查。Rust 另通过带引号的参数、提醒正文隔离、空白清空、无权读取和两类受限凭据检查。
- 7 次异常写入均返回 400。覆盖 3 个不支持的编码或值类型、嵌套过深、字节超限、非空 HTML 块更新和新建。前 6 次保留原标题和正文，最后一次没有创建任务。
- DAV 单元测试 5 项和正文转换库单元测试 10 项通过。首轮旧版链接和表格输出之间的差别来自 `&` 转义和分隔行的空格。兼容处理只调整目标链接、表格和普通段落中的文字，保留代码与实体的原意。

## 已知差异

- .81 会让独立原始 HTML 块产生空正文。新端在日历写入时拒绝这类隐式清空，明确清空仍可用空属性完成。
- 旧版会将部分裸邮箱转为 `mailto` 链接。新端保留邮箱原文。嵌套清单的项目之间可能少一行空白。跨端编辑需明确保留链接时，可在日历正文中使用标准 Markdown 链接。
- .81 导出时不在表头分隔行表示 CSS 对齐。未修改的表格仍以原 HTML 保存。修改表格正文后，Markdown 未表达的样式可能丢失。校准使用真实 HTTP 客户端请求，尚未覆盖每种桌面或移动日历应用的内部重排规则。

## English summary

CalDAV carries Markdown in VTODO `DESCRIPTION`. The task API stores editor HTML. Unchanged or equivalent Markdown preserves the original HTML. Omitting the property keeps the article, while an empty or whitespace-only value clears it. A nonempty edit that renders to nothing returns HTTP 400 and rolls back. Calendar credentials and scoped tokens keep mentions as plain text. An unchanged article can still receive a new task ETag.

The commands above exercise .81 → Rust → .81 on a disposable copy of the isolated synthetic dataset. All 30 articles across 15 cases passed, including a direct comparison with SQL. All seven invalid writes rolled back. The test compares calendar exports, task HTML, unchanged saves, permission checks and failed writes. Differences remain in bare email linking and blank lines in nested checklists. Table alignment survives an unchanged save but may be lost after editing its Markdown.
