# 阿罗娜执行后原页面的局部更新

专项从普通工作区打开 Svelte 浮窗，以独立 PostgreSQL 临时库和 Rust `gate263` 驱动合成账户、工具发现、审核、执行和 SSE。模型连接只通往实验容器里的 TLS 对端。浏览器记录实际请求、页面文档与页面节点，另用独立授权的 API 请求核对写入。模型对端只返回测试所需的工具调用，没有接入真实模型服务。

## 展开着的项目日历

创建同一个账户可管理的两个私有项目，每个项目有一个位于相同日历日期的任务。打开项目 B 的筛选日历，然后由浮窗发起两次改名。先批准项目 A 的改名，再批准项目 B 的改名。每次先核对审核时服务端标题原样，批准后最小化浮窗，并在最终模型答复仍暂停时核对实际写入和当前日期的显示。

`arona-workspace-sync-calendar-base1` 在 Chromium 1440、`pw263-web` 上退出 1。项目 A 的改名引发 B 的日历首屏 GET 一次。B 自己的改名也正好只读一次，现有日历条目节点就地更新。两次审批均取得真实核验、暂时收起浮窗和完成后检查，过程中一次整页导航也没有发生。

日历服务的 `project_id` 筛选匹配单个项目。当前局部更新使用已核验工具操作涉及的项目集合判断筛选日历。没有选择项目的日历和无法识别范围的查询保守更新。真实跨项目移动的操作集合包含来源和目的项目，批量操作集合覆盖所有相关项目。单元测试核对这两端、无项目筛选、旧查询结构及另一个无关项目。

`arona-workspace-sync-calendar-live1`（Chromium 1440）和 `arona-workspace-sync-calendar-live2`（触屏 WebKit 390）使用 `arona-workspace-sync263-web` 均退出 0。现在 A 的改名对 B 的日历请求为零，B 的改名仍只读取一次当前筛选和当前页。现有日历条目节点及主文档保留，模型最终答复之前已经看见新标题。候选构建和 16 条回执与看板测试分别见 `arona-workspace-sync263-bundle3` 和 `arona-workspace-sync263-unit`。

## 项目目录与正在编辑的笔记

`arona-workspace-sync-directory-base1` 与 `arona-workspace-sync-directory-live1` 在 Chromium 1440 使用 `pw263-web` 与候选网页均退出 0。第一次在项目目录审核改名，原目录行保留并显示新标题，项目目录只读一次，日历和笔记零读。第二次从目录发起改名，在模型申请审核前离开目录，打开已有笔记并输入尚未保存的草稿。批准后原笔记编辑器保持草稿，服务端原文未变，笔记和日历均没有额外读取。阿罗娜在笔记页完成答复后返回目录，新标题立即可见，整个阶段项目目录只读一次。第三次拒绝真实审核，项目标题和三个工作区的读取计数均保持原样。所有切换都在同一个文档内完成。

在同一候选网页上复跑既有 `note-create`，见 `arona-workspace-sync-existing-note-create`。两个同一登录的笔记标签均保持打开。拒绝审批时两个目录均零重读，批准真实工具创建后两个目录各更新一次，在最终回复到达前都已显示新笔记。调用浮窗的标签没有重载，也没有额外读取任务或看板。另一账户无法读取该笔记。之后独立删除该笔记，旧回执再打开时请求实际资源并显示不可用。

## 待审核时换号与执行前撤权

同一候选网页上的既有 `project-grant` 套件退出 0，见 `arona-workspace-sync-existing-project-grant`。旧审批编号返回 409。浏览器换号后，第二账户请求私有对话返回 403 或 404，页面不显示旧标题、审核控件或已核验结果。切回原账户可继续审核同一条仍有效的预览。另一次在模型找到分享工具后，项目所有者撤销操作者的权限。释放合成模型后，真实调用被拒绝，既没有新审核也没有写入回执。这组验证会话和操作的授权边界。无重载的目录、日历和笔记同步由前面的专用流程验证。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate263
source "$L/pw-env"
tag=arona-workspace-sync-recheck-calendar
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
    tools/rewrite/arona_workspace_sync.py "$L/arona-workspace-sync263-web" "$tag" \
    >"$L/$tag.log" 2>&1
printf '%s\n' "$?" >"$L/$tag.exit"
```

更换证据目录后用 `--engine webkit --width 390` 复跑触屏日历，或用 `--suite directory` 复跑桌面目录与笔记草稿。原始日志和退出码保存在 `$L`。候选网页的源提交与两份补丁文件散列见 `arona-workspace-sync263-source`。
