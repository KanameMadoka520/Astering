# 私人筛选器兼容检查 / Private saved filters

2026-12-27 在独立的合成库对照 .81 和 gate87。[专项检查](../../tools/rewrite/filters_contract.py)先从实验室 `reference` 只读导出，在全新的临时库中分别由 .81 和 Rust 建立项目、任务、授权与筛选，两端使用同一个临时副本相互回读。并发阶段另启动第二个 Rust 进程。闭环后销毁临时库和临时服务。没有改动基线、候选库或现有验收脚本。专项脚本通过 17 组检查。另行在 gate87 复跑原有三阶段筛选与任务搜索脚本，均通过。

## 路由与数据

| SDK | v2 路由 | 实测范围 |
| --- | --- | --- |
| 093 | `POST /filters` | 忽略伪造的所有者与 ID，在数据库核对真实账户。只匹配一个任务时生成四个视图、三个栏目、四个任务位置、一个栏目关联。 |
| 094 | `DELETE /filters/{filter}` | 核对 204 空响应、清理前后行数、原项目与任务及其关联行的版本。删除后读取筛选、虚拟项目及其任务与视图均为 404 / 11001。 |
| 095 | `GET /filters/{filter}` | 所有者、最大权限 2、完整规则及 ETag。其他项目成员、外部用户和未登录请求均无法通过验证标签获取内容。 |
| 096 | `PATCH /filters/{filter}` | 合并补丁保留未指定字段，JSON Patch 可修改嵌套排序并检查前值。空数组、仅测试、同值替换和空合并均返回空体 304。 |
| 097 | `PUT /filters/{filter}` | URL 决定目标，全量替换未提供的描述与收藏标记回到默认值。旧版写入在候选端读取，反向也成立。 |

.81 要求集合至少有一个非零选项。`{}`、仅空表达式、仅空值排序和仅 `filter_include_nulls: false` 返回 422 / 2002。显式空排序数组、非空搜索词或开启包含空值均满足这个条件。仅空白的表达式返回 400 / 4024，未知字段表达式返回 400 / 4016。250 个汉字的标题可保存，251 个被拒绝。检查还覆盖非法根数组、嵌套位置数组、错误类型、越权修改所有者、部分操作成功后最后一步失败。无操作及错误写入前后，对照筛选、视图、栏目、位置和任务栏目关联的 `xmin` 与 `ctid`。

虚拟项目 ID 为 `-1 - filter_id`。权限按真实来源项目取交集。测试用表达式同时包含四项任务，分别来自自有项目、临时获准读取的项目和私有项目。在两端逐次检查列表、甘特、表格、看板与分栏结果。撤销来源权限时可见任务从三项降到两项，恢复后回到三项。私有项没有写入任何投影位置。显式请求先按优先级排序，优先级相同时沿用已保存的 ID 倒序。虚拟项目的单项读取也包含默认的标识符、完成状态、完成时间、颜色、背景及位置字段。

## 并发与清理边界

- 使用数据库行锁确认两个 Rust 写请求同时在等待，随后释放锁。分别竞争 ETag、JSON Patch 的 `/updated`、修改与删除。每轮只有一个提交成功，随后 .81 回读，数据库死锁计数为零。持锁时，非所有者的 PUT 直接拒绝，无需排在所有者后面等锁。
- 延迟约束触发器让新增、替换、局部修改、删除在最终提交时失败。四次预期 500 后检查五张表的行版本，还从 .81 回读原值。触发器及函数仅存在于临时库。
- 项目共享链接和四种单独授权的 API 密钥在两端逐个调用五个接口，共 50 次。共享链接创建筛选返回 403，其他四条返回 412 / 11002。密钥只允许所授操作，PUT 与 PATCH 复用 `filters.update`，撤销后在两端重试原授权操作，全部被拒绝。
- 同一删除场景中，.81 保留了四个视图、三个栏目、十二个位置和三个关联，Rust 清理这四类投影行。两者都保留源任务。虚拟项目订阅按[订阅专项](../../tools/rewrite/subscription_contract.py)保留可撤销记录，不能由此访问已删除的筛选。

- HTML 与 Markdown 表示使用不同的 ETag。用另一种表示的标签发起 PATCH 返回 412，两次错误尝试未写入。以正确的 Markdown 标签更新描述后，.81 读回含有加粗标记的 HTML。

## 保留差异

.81 在本组写请求中忽略过期 `If-Match`。Rust 在锁内复验，过期或弱匹配以及命中 `If-None-Match` 均返回 412。显式修订号偏旧返回 409。失败的 JSON Patch 测试在 .81 为 422，在 Rust 为 409。Rust 拒绝写入只读字段的补丁，应用输入长度及排序校验，不复刻旧版对错误输入的 500。旧版有些非法排序能保存，随后取任务才报错。

任务搜索专项的四条任务中，仅一条的描述包含“深水坐标”。.81 虽然保存了 `s`，读取项目任务仍返回四条。Rust 保持已实现的缩小搜索范围的行为，亦见[任务搜索校验](../../tools/rewrite/task_search_http.py)。两端分配的新位置数值间隔不同，检查按可见顺序、归属与原行保留判断。本轮限于所列 HTTP、数据库和并发样本，未穷举表达式、移动端或跨库迁移。相关证据另见[原有三阶段互读](../../tools/rewrite/filters_http.py)、[视图](VIEWS.md)和[局部更新格式](../../tools/rewrite/patch_formats.py)。

## 本机复验 / Local reproduction

在[隔离环境](IDENTITY.md#本机复跑)准备好后，从仓库根执行。将 `gate87` 换成本地已构建的候选目录名。

```bash
(cd server && cargo test --offline --locked -p astering --lib -- filters::tests::)
ASTERING_TEST_PROFILE=gate87 nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/filters_contract.py
ASTERING_TEST_PROFILE=gate87 nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/filters_http.py
ASTERING_TEST_PROFILE=gate87 nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/task_search_http.py
```

## English summary

The .81 and gate87 processes exercised SDK 093–097 against one temporary copy of the synthetic database. Each side created its own projects, tasks and saved filter. Both servers read back the other server’s changes. All 17 checks passed, along with the existing three-stage filter and task search rehearsals. No production service or baseline database was modified.

The Rust implementation now rejects empty rule objects, preserves saved sort keys when a request adds a primary sort, and returns a bodyless 304 for unchanged JSON Patch documents. It scopes record reads and locks to the owner, checks write preconditions under the lock and restores the missing virtual-project fields. A private task never received a projection position. Removing and restoring access to a shared project changed task counts from three to two and back to three across all four views.

Fifty credential checks covered project links and four single-action API grants. Both servers rejected revoked keys on their previously allowed operations. Three simultaneous pairs of writes across two Rust processes each produced one winner and no deadlocks. An unrelated account was denied even while the target row was locked. Four intentionally failed commits preserved all five tables’ row versions. A Markdown PATCH with the correct representation tag round-tripped through the legacy HTML reader.

Deleting the filter left four views, three buckets, twelve positions and three task links in .81. Rust removed those rows while preserving the original projects and tasks. A separately removable subscription remains compatible with .81. Rust honors the saved search string and rejects stale conditional writes. The legacy reader ignored the saved string in the search sample and accepted stale write tags. A failed JSON Patch test returns 422 in .81 and 409 in Rust. These HTTP and database checks cover the sampled expressions and races. They do not measure mobile rendering or establish exhaustive expression compatibility.

## 保存反馈与窄屏 / Save feedback and compact layouts

浏览器专项使用上述 gate87 后端和单独的 Vite 生产构建。改动前，在 Chromium 中文 320 × 680、390 × 844、1366 × 720 中，未编辑就按保存会发送 PATCH。服务端返回 304，页面却显示网络错误，手机上还需要滚动查看该提示。320 宽时，移除排序按钮单独换到下一行。

- 现在按实际要提交的值判断有无修改。输入后恢复原值、只改名称或搜索词两端的空格，均显示“未修改”并禁用保存。按 Enter 或通过表单提交同样不会写入。重命名只发送修订号测试和名称替换，保留原始规则与说明。名称按 Unicode 码点统计，250 个星星表情可提交，251 个汉字显示上限提示。
- 304 本身没有结果正文。编辑器使用当前会话回读筛选，核对 ID、所有者与输入。读回相同才更新缓存和返回视图。结果不符或网络中断时保留编辑内容，在底部操作区显示反馈。保存中禁用输入并阻止重复提交。排序方向、字段与移除按钮在同一行，预览使用选定排序，位置依赖具体视图，预览时忽略。
- 说明和排序均为空时，首次展开才加载富文本编辑器。改动前 Chromium 在展开前请求的编辑器 JS、CSS 两个文件的 Vite gzip 估算分别为 136.82 和 0.73 kB。改后首次展开前这两个请求为零。筛选路由自身的 JS 从 6.87 增至 7.54 kB，CSS 从 1.26 增至 1.48 kB。这里记录模块请求和构建体积，没有测量真实链路字节或启动耗时。

[浏览器脚本](../../web/src/filters/filter-journey.mjs)在 Chromium、Firefox、WebKit 中分别检查中文 320 × 680、390 × 844、1366 × 720、640 × 320 和英文 320 × 680。每个引擎 23 个截图状态，共 69 个。检查范围包括初始、排序、待保存、重新打开、冲突、回读中断及延迟提交。所有状态的外框和表单都没有横向越界。三个引擎均走完删除流程。另以 Chromium 复跑[原有交互脚本](../../web/tests/filters.mjs)，1440、390、320 宽度下六种预设、实时预览、四种视图、改名、删除与源任务保留通过。前端类型检查为 0 错误、0 警告，99 个文件共 1140 项单测通过。

为独立触发 304 分支，专项脚本关闭浏览器 Service Worker，在指定用例中只把提交的操作换成真实服务端执行的 JSON Patch 测试。390 宽度先通过第二个登录会话保存相同内容。320 中文场景保留原值，640 横屏场景中止随后的一次回读。1366 场景延迟放行写请求。WebKit 的自动化协议把此处的 304 报成 200，脚本在三个引擎中均断言页面 Fetch 实际收到的状态，以及随后的回读、编辑保留、重试和最终数据库可读结果。触摸与屏幕规格是浏览器模拟，未覆盖实体键盘、设备软键盘和离线应用缓存。

The editor compares normalized outgoing values, disables unchanged submissions and sends just the changed fields under a revision test. A 304 triggers an authorized read. Only a matching record, owner and draft let the user leave. Mismatches and interrupted reads preserve the draft. Sorting controls stay on one row, and an empty, collapsed editor defers its rich-text assets until expansion.

The isolated production build passed 69 screenshot states across Chromium, Firefox and WebKit. Each engine covered five viewport and language combinations. The tests disabled service workers and changed selected requests to test-only operations so the server would return a real 304. They also interrupted one follow-up GET and delayed one save. WebKit reported 200 in the automation protocol while page Fetch received 304. The assertions use the actual page response. Touch was emulated. Asset sizes are build estimates.

### 浏览器复跑 / Browser reproduction

在仓库根执行，使用已备好的本地 Playwright 浏览器及依赖。WebKit 若需自定义启动器，请设置 `BROWSER_PATH`。

```bash
export ASTERING_TEST_PROFILE=gate87
mkdir -p "$ASTERING_LAB_DIR/filter-compat"
export UX="$(basename "$(mktemp -d "$ASTERING_LAB_DIR/filter-compat/build-XXXXXXXX")")"
(
    cd web
    pnpm typecheck
    pnpm exec vitest run src/filters
    pnpm exec vite build --outDir "$ASTERING_LAB_DIR/filter-compat/$UX"
)
for ENGINE in chromium firefox webkit; do
    export ENGINE
    PYTHONPATH=tools/rewrite nice -n15 tools/rewrite/lab run python3 -Bu - <<'PY'
import os, json, tempfile, subprocess
from pathlib import Path
from restore import verify_lab, ROOT, database, restore, dump, new
verify_lab()
os.umask(0o077)
out=Path(os.environ['ASTERING_LAB_DIR'])/'filter-compat'
web=out/os.environ['UX']
engine=os.environ['ENGINE']
with tempfile.TemporaryDirectory() as work, database("a") as db:
    root=Path(work)
    files=root/'files'
    files.mkdir()
    d=root/'dump'
    restore(db,d,dump('reference',d))
    with new(db,files,web_root=web) as api:
        folder=Path(tempfile.mkdtemp(dir=out,prefix=web.name+'-'+engine+'-'))
        print('Evidence',folder.name,flush=True)
        args=dict(base=api.removesuffix('/api'),password=os.environ['LAB_LOGIN'],
                  folder=str(folder),engine=engine)
        env={k:v for k,v in os.environ.items() if not k.startswith(('LAB_','ASTERING_', 'DATABASE_'))}
        subprocess.run(['node','src/filters/filter-journey.mjs'],cwd=ROOT/'web',env=env,
                       input=json.dumps(args),text=True,check=True,timeout=225)
PY
done
```

## 2026-12-30 · 旧版筛选语义

`tools/rewrite/task_filter_equivalence.py` 创建一次性项目、五张卡片及专用提醒窗口。在同一个隔离数据库上切换 .81 与 Rust，用实际返回的标题集合判定。旧版 22 组均有明确预期。修复前 `gate350c` 一致 10 组，修复后 `gate350e` 一致 22 组。见 `sol-gate350-review/task-filter-equivalence-gate350c` 及 `recheck-350e-task_filter_equivalence`。

- 同一层按左到右合并逻辑连接符，保留显式括号及引用字符串中的符号。相邻的提醒上下界必须命中同一条提醒，一早一晚两条提醒不能拼成中间的命中。只有提醒字段时也使用请求时区。
- 视图和附加查询继承 .81 的包含空值语义。严格的已保存搜索仍可叠加一组允许空值的临时条件。保留编号、字段、项数、嵌套深度及原始长度限制。
- 核对创建人和分配人多用户名，标题 `~`、标签 `?=` 与 `?!=`，以及指定看板的栏目列表包含与排除。语法归一后仅使用固定字段和比较符生成查询，值仍用参数绑定。

### 手工放栏与计算栏目

扩大 `task_filter_equivalence.py` 后，隔离基线 `gate350e` 仅通过 30/43 项兼容断言和 3/7 项修正断言。`gate350g` 已通过 43/43 和 7/7，.81 对照端为 43/43 和 5/5 项旧行为断言。各结论由同一组临时账户和真实 HTTP 请求给出，两个额外文字场景只要求 3.0 按字面保留。

- **空值**。普通视图尚无放栏记录时，等于、不等于、属于、不属于均不匹配。启用包含空值后，才会带上未放栏的任务。只检查当前视图的放栏关系。计算栏继承视图或临时筛选的包含空值选项。
- **保留单栏选项**。.81 忽略只配置在单栏上的包含空值。3.0 栏目编辑器提供了这个选项，按栏目单独生效，其他栏目不受影响。需要旧版的结果时关闭该栏选项即可。
- **逐条件解析**。.81 把首个等号条件命中的筛选规则替换到每个计算栏条件，调换两个条件的顺序甚至会改变并集。3.0 按本视图从零开始的栏目序号分别展开条件，支持交集、并集和列表，一条任务在平面结果中仅出现一次。两个计算栏重叠时，在分栏看板内仍各展示一次。需要旧版首栏结果时可写单个等号条件。引号内的 `bucket_id = 0` 仍是标题内容，不能改写。
- **约束**。只解析当前用户有权打开的视图，值均绑定到参数上。展开只到一层，列内放栏条件仍按原分栏查询检查物理位置。搜索文本、展开的规则和原条件共享字节与条件数量预算，避免放大重复嵌套。
