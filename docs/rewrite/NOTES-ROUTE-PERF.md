# 笔记热切页与弱网阅读

关注 390×844 触屏、四倍 Chromium CPU 降速下，已有私有目录的常规返回和再次打开同一篇笔记。执行书 §12 的有效内容门槛为 P95 150 毫秒。合成 CPU 降速与网络限速各自记录，毫秒数不能换算成实体手机体验。 [原热切页验收](ASSISTIVE-PERF.md) · [手机抽屉分段测量](WEAK-NAVIGATION.md)

## 瓶颈位置

`assistive-perf-310p-b` 使用 `opt304 + pw310p`。20 次手机热切笔记均在首次观测到新路由的同一帧显示已有标题。点击到该帧的 P50／P95 为 111.6／155.1 毫秒，抽屉闭合反馈到该帧为 87.0／112.2 毫秒。标题出现后按原验收多核对一帧，所得有效内容 P50／P95 为 129.2／176.8 毫秒。首次路由帧到有效内容确认的逐轮差值 P50／P95 为 13.8／25.9 毫秒。20 次目录 GET 都进入请求统计。按这一计时口径，超过 150 毫秒主要发生在手机抽屉交接到目标视图首帧的区间。该区间包含浏览器调度、焦点、旧视图清理、新视图构造和渲染，计时器本身的开销没有从中单独分离。 [逐轮计时](/opt/astering/worklogs/a3/assistive-perf-310p-b/390-samples.jsonl) · [主统计](/opt/astering/worklogs/a3/assistive-perf-310p-b/390-hot.json)

已有独立的 CPU 采样在笔记动作窗口归到 `Shell.svelte` 的权重为 25.8 毫秒，`Notes.svelte` 为 11.6，`Cover.svelte` 为 7.2，浏览器未细分项为 57.5，`notes/api.ts` 为 0.1。这些采样权重用于归因，不能直接加到 P95。手机抽屉关闭后已经让出一个任务，已加载的公共页面模块也已复用。此前把关抽屉和挂载合到同任务的变体没有稳定减少长任务。 [源文件采样](/opt/astering/worklogs/a3/assistive-perf-310p-b/390-profile.json) · [路由交接](../../web/src/shell/PageOpening.svelte)

另用 `opt304 + pw321i` 重跑 20 次热操作，仍全部在首个路由帧出现标题，也仍发出 20 个目录 GET。下表均为 P50／P95 毫秒。新包这轮达到 150 毫秒，但两包不是同一源码上的单变量实验，不能据此把差值归给一项提交，也不能宣称每轮都能达标。 [新包摘要](/opt/astering/worklogs/a3/assistive-perf-notes-route-sol-a/build.json) · [逐轮计时](/opt/astering/worklogs/a3/assistive-perf-notes-route-sol-a/390-samples.jsonl) · [新包热切换汇总](/opt/astering/worklogs/a3/assistive-perf-notes-route-sol-a/390-hot.json)

| 冻结前端 | 抽屉闭合反馈 | 首个路由帧 | 有效内容 | 目录重读 |
| --- | ---: | ---: | ---: | ---: |
| `pw310p` | 28.7／45.4 | 111.6／155.1 | 129.2／176.8 | 20 |
| `pw321i` | 20.9／32.2 | 89.4／120.0 | 101.2／142.6 | 20 |

## 目录和正文采用不同的重验证边界

- 目录的普通页按当前 Session、页号、查询条件及筛选键复用内存。在没有观察者时最多保留 30 秒，含搜索词或高级条件的结果为 0 秒。Session 关闭会撤销在途请求并清空查询客户端。API 返回的私有笔记响应遵循 `no-store`，Service Worker 只缓存白名单公共资源。 [笔记查询](../../web/src/notes/api.ts) · [会话生命周期](../../web/src/core/session.ts) · [浏览器缓存](../browser-cache.md)
- `refetchOnMount: 'always'` 来自 `9e0da7f93` 的目录一致性修复。同一来源且同一登录的通知只表示有已确认变更，聚焦、恢复可见与重连负责挂载时的复核。另一设备、不同登录或笔记页面已卸载时，当前页没有收到该变化的保证。重新进入目录须验证新建、更新和删除，即使原列表仍在内存新鲜期。去掉 `always` 会使默认 8 秒新鲜期内的回访有可能跳过这次读取。 [跨设备同步](NOTEBOOK-SYNC.md)
- 目录有数据且 GET 尚未出错时会继续显示标题；请求出错进入 `Issue` 后列表隐藏。单篇正文和原始转录的查询无人观察后立即回收。正文重新打开须等真实授权读取，失败提示、确定删除、暂存草稿分别沿现有流程处理。旧账号、已确认不可见的笔记及原始分段均不能通过缓存回显。 [目录渲染](../../web/src/notes/Notes.svelte) · [原隐私验收](NOTES-CASES.md#e061-正文下载和隐私)

## 弱网下的重复返回

独立环境先打开同一目录与正文，再从自动化页面返回三次。Chromium 在该标签的网络调度设置为 1,400 毫秒延迟、28,000 字节每秒下载、12,000 字节每秒上传。三次返回的目录标题都在真实请求尚无响应时可见，未出现加载占位，然后各由一次 200 完成校验。正文走单独的权限读取。随后实际把 Chromium 环境置为离线，从另一页面回到原目录两次，再恢复网络。 [弱网阶段](/opt/astering/worklogs/a3/assistive-perf-notes-route-sol-a/weak-notes.jsonl) · [请求和错误汇总](/opt/astering/worklogs/a3/assistive-perf-notes-route-sol-a/weak-notes-summary.json)

| 场景 | 页面实际状态 | 笔记读数 |
| --- | --- | --- |
| 同一目录，慢链路下连续三次回访 | 200 到达前已显示标题；在途与完成时的采样都未见目录骨架或重试 | 每次 1 个目录 GET，响应分别为 1,416／1,439／1,436 毫秒 |
| 离开笔记模块后重开同一正文 | 等待期间无旧正文，授权响应后精确显示原正文 | 1 个详情 GET，200 耗时 1,432 毫秒 |
| 两次离线回访目录 | 请求失败后隐藏标题、提供重试 | 每次 1 个真实浏览器网络失败，分别为 9 和 15 毫秒 |
| 在目录恢复连接 | 在原文档自动重新显示标题 | 1 个目录 GET，200 耗时 20 毫秒 |
| 空闲离开目录至少 31 秒后，经慢链路返回 | 先显示加载状态，新的结果到达后显示标题 | 1 个目录 GET，200 耗时 1,411 毫秒 |

热切换与弱网两段均无额外文档加载、业务写、页面异常、麦克风调用或站外页面请求。运行及验证退出码均为 0。该轮使用一个合成账号和一条笔记，403／404、跨账号、删除与草稿没有在本次重跑，沿用原安全证据。运行限制在 Chromium 模拟触屏，没有实体网络或读屏器样本。 [热切换检查](/opt/astering/worklogs/a3/assistive-perf-notes-route-sol-a/390-checks.json) · [运行退出码](/opt/astering/worklogs/a3/assistive-perf-notes-route-sol-a.exit) · [验证退出码](/opt/astering/worklogs/a3/assistive-perf-notes-route-sol-a/checks.exit) · [笔记兼容证据](NOTES-CASES.md)

## 后续判断

本轮保留现有目录重验与内存回收。慢响应下反复返回已经能持续看到标题，明确断网或没有可用目录样本时仍显示恢复状态。若常规热切换的 P95 在同构建重复测量中再次超过 150 毫秒，优先把手机抽屉闭合、焦点交接、目标挂载和首次布局各自标记，再对单项布局变体做交错对照。保持 20 个目录重读和同帧标题作为验收条件。单篇正文因授权重读而等待，独立评估等待提示及可用操作；本轮无依据延长私人正文留存。

## 复验方式

使用已冻结的 `pw321i`，真实 Rust 进程为 `opt304`，manifest SHA-256 为 `1eb17895f036b462a1cee25847558a8a8baaf260be840b0f404d45d9aa22723a`。建立一份临时空库并预置普通账户、私有笔记和普通会话。浏览器回环命名空间只有这一候选站点可达，正常登录后没有业务写入。热切页沿用原断言，只运行 390 宽度。另用独立 Chromium 环境模拟真实调度延迟和断网，没有拦截请求、改响应、禁缓存或更改宿主网络。 [局部跑具](/opt/astering/worklogs/a3/notes-route-perf-sol/route_perf.py) · [浏览器脚本](/opt/astering/worklogs/a3/notes-route-perf-sol/tests/assistant-navigation-perf.mjs) · [退出与资源锁封装](/opt/astering/worklogs/a3/notes-route-perf-sol/run.sh)

按原热切页专项初始化实验终端，设置 `ASTERING_TEST_PROFILE=opt304`。复跑时传入新的证据目录名称。

```sh
bash "$L/notes-route-perf-sol/run.sh" assistive-perf-notes-route-repeat
```
