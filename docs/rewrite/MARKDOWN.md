# v2 富文本与 GFM Markdown

以 `e85623b711d479b37246e5506ee29a90e5fa9dee` 的 2.7.1-aster.81 为兼容基线。入口见 [richtext.go](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/routes/api/v2/richtext.go)，测试见 [markdown_http.py](../../tools/rewrite/markdown_http.py)。范围限于下列 38 个 HTTP 方法与路径组合。CalDAV、导出和其他接受同名参数的接口另行验证。

## 路由与字段

编号对应 [PARITY.csv](PARITY.csv)。路径均相对 `/api/v2`。

| SDK 编号 | 资源与操作 | 转换字段 |
|---|---|---|
| 093、095–097 | `/filters` 创建，单条读取、PATCH、PUT | `description` |
| 101、102、104–106 | `/labels` 列表、创建，单条读取、PATCH、PUT | `description` |
| 152、153、157–159 | `/projects` 列表、创建，单条读取、PATCH、PUT | `description` |
| 162–164 | `/projects/{project}/announcement` 读取、PATCH、PUT | `content` |
| 174–177 | `/projects/{project}/tasks` 列表、创建，`/bulk` 创建，`/by-index/{index}` 读取 | 任务及展开项 |
| 207、213 | `/projects/{project}/views/{view}` 下的 `/buckets/tasks` 和 `/tasks` | 任务及展开项 |
| 240、241、245–247 | `/tasks` 列表，`/tasks/bulk` 更新，单条读取、PATCH、PUT | 任务及展开项 |
| 257、258、260–262 | `/tasks/{task}/comments` 列表、创建，单条读取、PATCH、PUT | `comment` |
| 281、282、284–286 | `/teams` 列表、创建，单条读取、PATCH、PUT | `description` |

任务包含自身 `description`、`comments[].comment`、`related_tasks.*[].description`。每项只转换一次。附加标签的描述保持 HTML。批量创建检查所有 `tasks`，批量更新还检查 `values`、任务去重顺序和 `fields`。例如只更新优先级时，`values.description` 仍按请求格式回显，数据库中的描述保持原值。标题、团队名称与筛选规则不参与 Markdown 转换。

## .81 实测约定

- GET、POST、PUT 接受 `?format=markdown` 或 `X-Vikunja-Format: markdown`。两者任一精确匹配即启用。重复查询参数取第一项。缺省、空值和 `html` 保持 HTML。查询值 `Markdown` 返回 422，即使请求头有效也一样。请求头单独写成 `Markdown` 不启用转换。
- PATCH 只使用请求头。旧版 AutoPatch 内部重发 GET 和 PUT 时会丢弃查询参数。无效的查询值也被忽略。JSON Patch 与 JSON Merge Patch 都实测过。只传查询参数写入 `**原文**` 会原样保存。加上请求头后，`**一校**` 存成 `<p><strong>一校</strong></p>`，回显和 Markdown 读取均得到 `**一校**`。
- 已知用户名匹配区分大小写。重复提及会生成多个 `mention-user` 节点。邮件中的片段、链接文字、行内代码、未知用户名保留文本。任务描述和评论分别检查通知收件人。重复提及同一人只通知一次，无项目权限的人收不到通知。
- 勾选清单使用 `taskList`、`taskItem` 与 `data-checked`。编辑器 DOM 中复选框状态与 `data-checked` 不一致时后者优先。公告有独立的 HTML 清洗规则，提及变成普通文本，勾选清单变成普通列表。
- GFM 读写会规范化文本。测试检查标题、粗斜体、删除线、带多个查询参数的链接、代码围栏语言、引用、表格单元格、嵌套清单及每项勾选状态。内联 HTML 样例中只保留可见文字。Markdown 读取不应重写 HTML。

## Rust 与旧版的差异

[HTTP 处理](../../server/crates/app/src/markup.rs) 和 [富文本转换](../../server/crates/richtext/src/lib.rs) 在服务侧处理格式，数据库沿用 HTML。以下行为分开断言。

| 样本 | .81 | Rust |
|---|---|---|
| 任务正文含下划线，带 Markdown 请求头且只 PATCH 标题 | 对完整资源再次转换，丢失下划线 | 原样保留未编辑的正文 |
| 单条项目的条件读取 | 无 ETag，未知条件值返回 200 | 为 HTML 与 Markdown 分配不同 ETag |
| 单条任务、评论、标签、团队、筛选器 | 两种格式共用 ETag，跨格式条件 GET 返回 304 | 两种 ETag 分开，跨格式返回 200 |
| 非空公告 | 两种 ETag 分开，跨格式返回 200 | 同左 |
| GFM 嵌套清单 | 子项前多一个带缩进的空行 | 直接缩进子项 |
| 清洗成普通列表的公告 | 两个列表项相邻 | 两项之间多一个空行 |

Rust 的七类单条读取都检查 `Vary` 包含 `X-Vikunja-Format`。提供相同格式的当前 ETag 时，条件 GET 返回空 304。用请求头取得的 Markdown 标记也适用于查询参数，访客携带该标记仍返回 403。两种清单排版使用明确的预期文本，比较时保留缩进、表格填充和代码换行。旧版写入的 HTML 不随请求格式变化。

## 隔离复验

已有合成数据的本地实验环境下，从仓库根目录指定要测的 Rust 构建目录名。脚本需要启用 Python 断言。

```bash
ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate63 \
  tools/rewrite/lab run python3 -Bu tools/rewrite/markdown_http.py
```

[roundtrip.py](../../tools/rewrite/roundtrip.py) 在内部实验网络上把 `reference` 导出到临时目录，再恢复到新建的独立数据库中。先由 .81 写入，再由 Rust 回读和写入，最后重启 .81 回读两轮数据。每轮结束关闭临时服务，整次结束删除副本和临时文件。不向 `reference` 或 `candidate` 写入数据。

两轮写入各保留 14 条合成样本。通过普通 GET、Markdown 查询和请求头检查响应，再直接对照 PostgreSQL 七张表的正文。失败及无变化请求前后比较表行数、样本主键、行版本 `xmin`、正文和项目通知数。Rust 读完旧数据、完成新写入、切回旧版三个时点都核对旧样本行版本和内容。另按项目与主题核对任务提及和评论通知。日志只报告断言分组和数量，不输出令牌、请求体或响应体。

## 复验结果

2026-12-27，旧版独立双启动校准与 `.81 → gate63 → .81` 均通过。每个写入阶段的 38 个匿名请求均返回 401，31 个非 PATCH 请求的无效格式均返回 422。访客越权、只读用户修改、空评论、过期公告修订、无效批量创建、批量更新权限及字段错误均被拒绝。七类相同正文 PATCH 均返回空 304，样本行与通知数不变。

Rust 正确读回旧版的 14 条样本。退回旧版后，两轮共 28 条样本的 HTTP 和数据库检查全部通过。该结论限于上述合成样本和列明的格式差异，不涵盖任意 HTML 结构的无损往返。
