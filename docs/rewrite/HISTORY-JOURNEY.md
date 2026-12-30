# 项目时间线、版本管理和思想档案历史

本轮按 [.81 时间线](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-timeline.spec.ts)、[断网导航](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/history-offline-navigation.spec.ts)、[项目版本](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/project/project-versions.spec.ts) 和 [思想档案阅读](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/compass/reader.spec.ts) 的浏览器操作复验。两版各使用独立临时库、文件树和回环服务。项目、任务、截止日期、权限、归档状态和写入回执均来自实际接口。每组分别运行 Chromium，关闭 Service Worker，拦截回环之外的请求。

| 编号       | 真实操作                                                                       | 结果与证据                                                                                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W049、E082 | 同一个截止点由纽约账户与上海账户读取。进入月历按日筛选，随后核对空里程碑统计。 | 浏览器时区为巴黎。两版均按账户时区分别定位到 2039-12-31 和 2040-01-01，排期 0 天，截止点 1 个。两个账户查询的项目范围分别为 2 和 1，无时任务不占排期。旧版在无搜索的空年份显示当前状态统计，3.0 搜索后仍显示命中范围的项目计数。1366 和 320 像素，以及正常与减少动态两档已复验。`history-journey-timeline-b`。 |
| W049、E042 | 390 和 1366 像素，在计划进展及里程碑中切换年份时断网，再恢复网络。             | 两版保留旧结果并注明原年份，重连后通过真实请求读取新年份，网页标记保持原值。3.0 在真实断网时曾笼统显示刷新失败。修复后等待网络连接，新结果到达前缓存内容禁用交互。`history-journey-offline-c`，修复前证据 `history-journey-offline-a`。                                                                        |
| W057、E083 | 删除第二页唯一保存点。预览并恢复项目，另一账户仍保有当前权限。                 | 两版均在 390 像素实测输入错误名称时禁止删除，真正删除后返回有 24 条的首页。恢复前可以展开保存和当前两侧正文。实际恢复保留后写入的评论、编辑者打卡和当前成员，撤销读者权限后真实请求返回 403。`history-journey-versions-d`。                                                                                    |
| W057、E083 | 已归档项目保存手动快照，尝试恢复或开启每日快照。                               | 两版均允许手动保存。恢复返回 409，归档期间开启每日快照返回 412。两版都可关闭归档前已经启用且已暂停的排程，关闭后不再给出开启入口。3.0 修复前仍显示无效入口。修复后 `history-journey-versions-d`，修复前 `history-journey-versions-b`。                                                                         |
| W048、E018 | 在思想档案中打开缺失修订。                                                     | 修订真实返回 404。3.0 曾遮住整张历史面板，修复后追加一次真实的列表权限复检。实测首次列表请求和单次复检都返回 200，随后显示修订缺失提示和返回入口。权限请求失败时继续隐藏历史。修复前 `history-journey-compass-a`。                                                                                             |
| W048、E018 | 在 320 像素用键盘打开或退出修订，再恢复归档条目。                              | 两版都聚焦目标面板的标题，页面标记保持原值。1366 像素允许并排查看目录和正文，并标明当前版本。恢复后地址指向新修订，保留置顶和归档状态。回收条目可以查看历史，界面引导先取回条目再恢复版本。另一账户实际读取、列出和恢复均返回 403，页面无私有标题和正文。双版证据 `history-journey-compass-h`。                |

复验参数依次为候选构建、尚不存在的证据目录名、浏览器和场景。单独复验某一版本可加 `--version legacy` 或 `--version candidate`。

```bash
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/history_journey.py history-journey-d history-journey-offline-repeat chromium offline
```

场景也可选择 `timeline`、`versions` 或 `compass`。日志、截图和同名 `.exit` 文件位于隔离工作日志目录。版本管理中遇到一次回环网络变化，仅读取导航重新进入。截图来自桌面浏览器的模拟宽度，暂未覆盖实体设备、Android WebView、生产数据规模、后台每日保存调度和其他浏览器引擎。旧端的既有离线测试范围与新增验证相符，版本恢复原件和双向数据演练另见 [版本检查](VERSIONS-CHECKS.md)。
