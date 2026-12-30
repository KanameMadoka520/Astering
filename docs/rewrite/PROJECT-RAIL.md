# 项目侧栏、上下文与公告

## 旧版断言与候选实现

| 编号 | 旧版操作 | 候选入口 |
| --- | --- | --- |
| E081 | 90 个项目、18 组父子。折叠父项目后搜索整个目录，Escape 清空并回到搜索按钮。展开后用键盘开启行菜单，Escape 或点别处关闭。 | 侧栏每页最多 24 行，折叠影响该分支的全部后代。搜索也能找到未挂载或折叠的行，保留原来的折叠状态和搜索前页码。行菜单提供项目说明，可编辑项目另有编辑和新建子项目。项目位置排序仍写同一项目的位置和条件版本。 |
| E072 | 在项目中打开任务，经侧栏切往 AI、网盘、待办，再用历史返回。全局页面隐藏项目标题、菜单和背景，返回项目后恢复。 | 看板标题和项目操作仍随授权项目显示。同一项目换视图保留背景组件，离开项目后卸载。新项目获得单独的背景生命周期。 |
| E077 | 空态仅写者看到小入口。发布内容随各视图出现。折叠跨视图和重载记忆，新修订自动展开。读取、编辑、删除、冲突、归档和净化旧正文。 | 有公告时在看板上方显示有限高的正文预览及展开、全文入口。写者可从公告条直接编辑。按账号和项目保存一个折叠修订号，访客只在当前项目视图内记忆。本人发布才显示作者提示。 |

对应旧测试为 [项目侧栏](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-sidebar-performance.spec.ts)、[项目上下文](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/onboarding/project-context.spec.ts) 和 [项目公告](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-announcement.spec.ts)。当前侧栏保留 24 行分页。触屏菜单经 44 像素单独操作区打开，公告预览在窄屏保留至多 78 像素正文高度，全文可另行打开。

## 浏览器记录

- `project-rail-rail-pos3.exit=0`。1440、390、320 均从实际目录读取 90 个项目和 18 组父子关系，每页挂载 24 行。验证全目录搜索、折叠记忆、行菜单的键盘与触屏操作、当前目录稳定后零额外目录请求。真实只读成员可进入项目说明，撤权并重载后该项目移出侧栏。检查子项目标签较父级靠右，截图为 `1/1440-projects.png`、`1/390-projects.png` 和 `1/320-projects.png`。先前 `project-rail-rail-2` 的请求断言统计了所有项目 GET，未区分工作台请求与带标志的目录请求。复跑在目录装载完成后记录带 `X-Astering-Catalog` 的请求。
- `project-rail-legacyops-rail-2.exit=0`。旧操作回归包括 1440 细指针拖动、按键、390 和 320 触屏、颜色保持、排序刷新、翻页与只读项目。真实并发写入返回 409，保留并发说明和原项目位置。
- `project-rail-announcement-2.exit=0`。1440 创建并切换折叠偏好，浏览器直接编辑已有公告，按 API 读回新修订。390 触屏只读成员可展开阅读，写入被真实服务拒绝，撤销项目权限并重载后公告消失。核对了真实保存移除内联样式、替换 GET 响应后正文仍移除未许可的标签或属性、外链得到独立窗口和隔离属性。截图为 `1/announcement-expanded-1440.png` 与 `1/announcement-reader-390.png`。
- `project-rail-legacyops-announcement-2.exit=0`。1366 实际发布、四个视图回读、两种真实冲突解决、只读归档和确认清除均过。320 中文通过八列表格公告，正文和对话框无横向溢出。更新后可直接从公告条打开编辑，发布结果在当前对话框读回并可手动关闭。

## 同项目背景对照

`project-rail-context-4.exit=0`。基线和候选取自同一 `1f75008de`，候选应用本次项目改动。两次候选在列表、表格、甘特、看板依次切换时都保留初次解码的同一个对象 URL。首个候选 `project-rail-context-2` 的请求虽然也降到了 1 次，严格断言发现相同 Blob 会新建对象 URL。最终 `Picture` 仅在已授权的 Blob 真正变更时更新对象 URL，组件卸载时释放它。

| ABBA 顺序 | 构建 | 1440 读取次数 | 1440 耗时（毫秒） | 390 读取次数 | 390 耗时（毫秒） |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | 基线 | 5 | 1020 | 5 | 1358 |
| 2 | 候选 | 1 | 281 | 1 | 858 |
| 3 | 候选 | 1 | 269 | 1 | 866 |
| 4 | 基线 | 5 | 1124 | 5 | 1569 |

读取计入首次打开。四次切换少 4 次背景读取。实测耗时包含本轮人工延迟和定位控件的时间，两种宽度各两次，适用于本轮设备和测试条件。各轮在相同页面文档往返 AI、网盘、待办、星图，打开和返回任务详情，再见证项目 A 的迟到真实背景响应无法覆盖 B。候选截图在 `2/` 和 `3/`，包括 `1440-global-drive.png`、`390-global-upcoming.png` 与 `390-late-background.png`。

## 复跑

场景使用 [浏览器脚本](../../web/tests/project-rail-flows.mjs) 和 [隔离启动器](../../tools/rewrite/project_rail.py)。服务通过回环 HTTPS 提供，数据库和文件目录在本轮创建并回收。背景为浏览器生成的两个小色块，不连接媒体服务。Chromium 390 模拟触屏并启用 4 倍 CPU 降速，背景测试人为延迟 180 毫秒后交付真实本机响应。脚本保持连续四轮中的账号、项目、任务、图片字节一致，依序切换构建。耗时是四次视图切换并等照片解码的整段耗时，包含控件等待和定位。

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate127
L=$ASTERING_LAB_DIR
tools/rewrite/lab run flock "$L/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_rail.py rail "$L/project-rail-repeat" "$L/project-rail-v4"
tools/rewrite/lab run flock "$L/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/project_rail.py context "$L/project-context-repeat" \
  "$L/project-rail-v2-before" "$L/project-rail-v4" \
  "$L/project-rail-v4" "$L/project-rail-v2-before"
```

用 `announcement` 可单跑公告，另指定尚未使用过的证据目录。旧版测试用来对照操作与断言，背景对比的两个构建均使用同一 Rust 服务。
