# 同一标签的账号切换与资源生命周期

对应重写执行书第 12 节的 100 次交互与资源回落。已有身份验收覆盖多标签广播、旧资料迟到、权限边界、刷新 Cookie 和退出清理。本轮在一个真实 Chromium 页面内交替操作两个合成账号，保留页面文档，连续切换并比较相同账号、相同视图的稳定样本。[身份验收](IDENTITY-CHECKS.md)

在两个账号名下分别新建私有项目和任务。登录、记住账号和从设备目录选择另一个账号都通过真实界面完成。每轮在选择账号前核对上一账号的项目和任务已离开 DOM，在切换到另一个账号的途中持续观察旧标记，再重新从目录打开新账号的任务。脚本同时验证真实登录回执中的账号与会话、同一文档和稳定后的实时连接。账号可见性检查使用当前合成账户已有的权益。

## 复跑

从仓库根目录运行，要求已经冻结的优化版后端、前端包、既有 Chromium 与至少 5 GiB 起始可用内存。单浏览器使用专用 `lifetime.lock`，一次只排一项。每次换一个 `account-lifetime-` 开头的名称。可加 `--switches 4` 预检页面路径和采样。

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=opt291
. "$L/pw-env"
umask 077
run=account-lifetime-review-01
status=0
flock "$L/lifetime.lock" tools/rewrite/lab run nice -n15 \
  python3 -Bu tools/rewrite/account_lifetime.py pw294z "$run" > "$L/$run.log" 2>&1 || status=$?
printf '%s\n' "$status" > "$L/$run.exit"
```

实验室参考种子只用于临时副本。临时库、文件和 Nginx/Rust 服务会清理，浏览器使用仅通向本轮站点的独立回环网络。使用默认凭据预算。源 IP 的「记住账号」与「切换账号」合计每分钟 10 次，设备账号目录有独立预算。循环按过去 61.25 秒的实际请求为每轮留两次凭据操作，采样与等待期间没有放宽速率。任何实际 429 都使当轮验收失败。[默认预算](../../server/crates/app/src/traffic/README.md)

## 统计边界

- 每轮在目录看到新账号自己的任务，核对实时连接数量，并将验证结果写入 `switches.jsonl`。`browser-phases.log` 和 `phases.log` 记录 UTC 阶段时间。
- 采样点为切换前、第 4 次、每 10 次，以及末尾自然静置后。每个常规采样点在目标页稳定 2.2 秒，然后按照同一程序进行两次显式垃圾回收。前三个比较点是第 10／20／30 次，后三个是第 80／90／100 次。两边均为同一个账户及同一块看板。
- CDP 提供 V8 堆、DOM 文档和节点、JS 事件监听器、连接与 Worker。全局定时器包装只计本测试页尚未取消的超时、间隔与动画帧。进程 RSS、PSS 和打开的文件描述符来自本机 Chromium 进程的 `/proc`，RSS 总量会重复计入共享页。PSS 按进程分摊共享页。系统句柄记录不含本轮 Rust、代理和数据库。
- `summary.json` 给出早晚中位数及全体采样点的两点斜率中位数。收敛、短时峰值和保留增长分别据实际曲线判断。资源采样包含少量测试观察、CDP 和浏览器常驻开销，不能直接代表其他浏览器、实体设备或所有账号混合负载。

## 100 次自然曲线

`$L/account-lifetime-opt291-a` 使用 `opt291 + pw294z`，主运行开始时可用内存 9030 MiB。2026-12-29 17:05:22.596 至 17:25:56.389（北京时间）共完成 100 次浏览器切换，A、B 各 50 次。随后自然静置 30 秒，17:26:27.137 清理结束。两层退出码均为 0。100 个切换响应都是 200，凭据和目录响应均显示每分钟 10 次额度，整个过程没有 429。

逐轮确认上一账户的项目与任务没有再次出现在页面，新账户从目录打开自己的看板，选中的登录会话编号保持一致。切换期间保留了同一主文档，每轮稳定后只有一个实时 WebSocket。各采样点均为 130 个 JS 监听器、一个 Service Worker、零个页面专用 Worker，渲染器套接字描述符保持 11 个。第 10–100 次常规采样都有 15 个活动超时与三个间隔定时器。晚段活 DOM 元素中位数为 511，CDP 计入全部文档及离开节点的总数中位数为 4030，与早段相同。

| 阶段           | V8 已用堆（MiB） | 渲染器 PSS（MiB） | Chromium 总 RSS（MiB） | 渲染器已 unlink 临时 FD | Chromium 总 FD |
| -------------- | ---------------: | ----------------: | ---------------------: | ----------------------: | -------------: |
| 预热后         |             6.71 |             153.4 |                  451.5 |                       7 |            160 |
| 4 次           |             8.07 |             170.9 |                  483.3 |                       8 |            161 |
| 10 次          |             9.56 |             183.8 |                  520.9 |                      14 |            163 |
| 20 次          |             9.63 |             238.8 |                  573.8 |                      22 |            171 |
| 30 次          |             9.78 |             321.8 |                  626.9 |                      30 |            179 |
| 40 次          |             9.84 |             326.0 |                  638.0 |                      29 |            178 |
| 50 次          |             9.97 |             283.2 |                  618.0 |                      26 |            175 |
| 60 次          |            10.05 |             296.6 |                  631.4 |                      26 |            175 |
| 70 次          |            10.08 |             318.0 |                  656.2 |                      27 |            176 |
| 80 次          |            10.14 |             359.3 |                  660.4 |                      28 |            177 |
| 90 次          |            10.20 |             342.9 |                  643.3 |                      25 |            174 |
| 100 次         |            10.21 |             355.9 |                  666.7 |                      26 |            175 |
| 自然静置 30 秒 |            10.21 |             322.7 |                  616.4 |                      21 |            170 |

晚段 V8 已用堆中位数比早段增加 0.58 MiB，后备存储中位数稳定。原生开销有更明显的波动和净增。渲染器 PSS 在第 40 至 50 次自然回落 42.8 MiB，100 次后自然静置再下降 33.2 MiB，仍高于预热后水平。渲染器额外的描述符集中于 Chromium 已 unlink 的临时文件，套接字数没有随之增加。只读 `renderer-mapping-inspection.jsonl` 在第 33、48、73、94、100 次附近额外记录了映射大小分布，主要是约 6 MiB 和 4 MiB 的区域。

## 会话与原生映射归因对照

使用新证据目录，在同一命令增加 `--switches 12 --diagnostic`。启动另一个临时浏览器，先用同一账号真实往返工作台、项目目录及自己的看板 12 次，再按默认预算真正切换账号 12 次。最后完成正常静置采样，然后通过 CDP 只向该临时 Chromium 发一次内存压力通知，隔 30 秒单独采样。100 次主运行的浏览器没有施压。

诊断用 V8 堆图按原型和公开方法识别 `Session` 和 `QueryClient`。同一 CDP 会话可对比连续快照的对象标识。`objects.jsonl` 仅保留总数和上一检查点对象的存活数，堆图在探针进程内即时分析。页面往返对照应保留原会话和查询客户端。换号后应只有当前会话和客户端，且上一检查点的对象已退出。原生映射和早期堆编译变化可与已有的阿罗娜链路证据交叉查看。[浏览器生命周期](ARONA-LIFECYCLE.md) · [堆留存探针](ARONA-RETENTION.md)

`$L/account-lifetime-opt291-control-a` 使用同一后端和前端。2026-12-29 17:26:47.266 至 17:26:57.681（北京时间）完成同号往返，17:26:59.043 至 17:29:10.596 完成 12 次切换，17:29:42.066 至 17:30:13.291 完成压力对照，17:30:14.107 清理结束。两层退出码均为 0。全部切换返回 200，过程没有 429。

| 阶段                   | V8 已用堆（MiB） | 渲染器 PSS（MiB） | 渲染器已 unlink 临时 FD | Chromium 总 FD |
| ---------------------- | ---------------: | ----------------: | ----------------------: | -------------: |
| 预热后                 |             6.67 |             119.0 |                       6 |            159 |
| 12 次同号往返          |             8.60 |             140.0 |                       6 |            159 |
| 切换 4 次              |             8.92 |             156.5 |                       8 |            161 |
| 切换 10 次             |             9.63 |             242.5 |                      15 |            164 |
| 切换 12 次             |             9.66 |             261.0 |                      17 |            166 |
| 自然静置 30 秒         |             9.66 |             253.8 |                      17 |            166 |
| 通知内存压力后约 30 秒 |             9.66 |             173.8 |                      17 |            166 |

同号往返前后保留各一个相同的 `Session` 和 `QueryClient`。第 4、10、12 次真实切换采样均只有各一个对象，上一检查点的两类对象均未保留。自然静置与内存压力后的快照仍保留同一个当前会话及查询客户端。两个阶段均保持一个实时 WebSocket、一个 Service Worker、零个页面专用 Worker、130 个 JS 监听器和 11 个渲染器套接字 FD。

同号导航自身已使渲染器 PSS 增加 21.0 MiB。切换路径更长，包含账号选择、真实认证和间隔等待，两段只能用于对照资源行为。压力对照的渲染器 PSS 额外下降 80.0 MiB，临时 FD 数和 V8 已用堆保持稳定。受控快照验证了旧账号 `Session` 和 `QueryClient` 的释放。100 次长测中的原生内存仍有净增，现有证据只确认其中一部分可以回收，具体映射持有者和更长时间的峰值仍待核实。

## 区分登录插画和会话保留

上次仅能确认部分原生内存受压释放。本次先固定成 1024×768，先做同号的 12 次路由对照，再在同一标签切换两个合成账号 12 次。浏览器按 Linux 进程的映射类型、共享对象类型和 FD 尺寸聚合。证据不保存路径、映射地址、堆快照原文、账号、对象 ID 或文件描述符号。只有 `--switches 12 --diagnostic` 在最后一次自然静置后施加浏览器内存压力。100 次流程不施加压力。

`account-lifetime-maps305b` 中切换账号后反复增加 6,299,648 字节的临时文件，尺寸对应 1672×941 插画按每像素 4 字节解码并加页对齐。同号路由没有相同增长。隔离试验 `maps306neg` 仅去除插画，增量消失。`maps306css` 恢复同一插画，改由登录版面背景显示。临时文件总量从旧对照的 80,228 KiB 降至 18,708 KiB。该尺寸与解码数据有关的判断来自对照结果，未读取图像缓冲区的进程内容。

用 `opt304`、同一 `96bb981b3` 前端和相同参数做复验，唯一源文件差异为 `web/src/shell/Login.svelte`。以下均为渲染进程采样，PSS 按共享比例分摊，峰值只取记录时刻。

| 12 次实切的测试名 | 第 4 次临时文件 KiB | 第 12 次 KiB | 第 12 次 PSS MiB | 静置后 MiB | 仅诊断施压后 MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| `account-lifetime-maps309e-308old` | 31,012 | 67,924 | 240.9 | 203.8 | 141.3 |
| `account-lifetime-maps309e-308login` | 18,708 | 18,708 | 150.8 | 143.8 | 129.7 |

`login-art-309b-{308old,308login}` 在 320、390、1366 三宽确认插画仍为同一 WebP，显示时仅取一次，请求成功、无横向溢出。568×320 横屏原本隐藏插画仍会下载，新的布局为零次下载。背景位置保持桌面居中与手机纵向 58%。CSS 与 img 的子像素取整可有差异。单次加载指标只作复查，未宣称登录更快。

`account-lifetime-maps308long` 在 1366×900 完成 100 次切换，100 次切换均返回 200。渲染器 PSS 峰值 188 MiB，第 100 次 141 MiB，静置 30 秒后 133 MiB。早期 `account-lifetime-opt291-a` 对应为 359、356、323 MiB，包含其他版本差异，单一变量的比较看上表。新长测的稳定段计数保持 131 个监听器、18 个定时器、1 个 Worker、1 个实时连接。V8 已用堆首尾组中位数增加 602,044 字节，嵌入层增加 645,816 字节。没有据此断言所有资源均已回落。新增可选 `--heap-groups` 只对 100 次流程开启，输出分组计数和字节量，供进一步区分浏览器与应用行为。

复跑时沿用上文环境，`ASTERING_TEST_PROFILE=opt304`。请分别使用新的结果目录名。

```bash
flock "$L/lifetime.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/account_lifetime.py pw308login account-lifetime-diag-repeat --switches 12 --diagnostic --width 1024
flock "$L/lifetime.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/account_lifetime.py pw308login account-lifetime-long-repeat --switches 100 --heap-groups
flock "$L/lifetime.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/login_art.py pw308login login-art-check-repeat
```

## 区分浏览器网络探针和页面资源

`account-lifetime-v8-316c` 已用 `opt304 + pw308login` 跑完 100 次真实切换。第 10 次的 `native:network` 为 993 个对象、309,640 字节，静置后为 3,898 个对象、1,058,896 字节。与此同时，页面可见的 Resource Timing 在第 40 次已到 250 条并保持稳定。JavaScript 的 Response、Headers、AbortSignal、ArrayBuffer 代表对象数保持稳定。单独的网络探针通过 CDP 显式启用 `Network` 以采集网络与 WebSocket，Playwright 的 Chromium 网络管理器也启用该域。 [原长测分组](/opt/astering/worklogs/a3/account-lifetime-v8-316c/heap-groups.jsonl)

用同一 Chromium 153.0.8010.12 Headless Shell 的空白合成页面做因果对照。原始 CDP 管道在专属网络命名空间内只通向本地临时 HTTP 服务，对同一页面连续发起 360 个短 GET。通过精确白名单识别 Blink 的 `NetworkResourcesData::ResourceData`，并检查 `NetworkResourcesData` 到记录的堆图连接。网络探针开着时多出 360 条 Inspector 请求记录，单条自有大小 288 字节。清 Resource Timing 时这些记录保持，关闭 CDP 网络域后消失。独立页面从未开启网络域时，即使经历同样的 GET、垃圾回收和堆快照，Inspector 请求记录仍为零。 [合成对照脚本](/opt/astering/worklogs/a3/lifetime-network-sol/synthetic-edges.mjs) · [白名单计数输出](/opt/astering/worklogs/a3/lifetime-network-sol/synthetic-edges.log)

| 合成阶段 | 可见 Resource Timing 条数 | Inspector 请求记录 | 原 `native:network` 自有字节 |
| --- | ---: | ---: | ---: |
| 启用网络域，取样前 | 0 | 1 | 8,664 |
| 启用网络域，360 个 GET 后 | 250 | 361 | 179,728 |
| 同页清空 Resource Timing | 0 | 361 | 145,728 |
| 同页关闭 CDP 网络域 | 0 | 0 | 25,368 |
| 独立页未启用网络域，360 个 GET 后 | 250 | 0 | 59,368 |

真实百轮的探针保留原分组总量，在其下增加已知 Blink 类型的固定子分类，并单独计算经 Inspector 存储可达的请求记录。分组统计使用堆节点自身字节，不能当作 Chromium 进程的 PSS。识别不到的对象归入固定余项。堆快照、对象名、请求、响应与原始图边均不写入证据。

`account-lifetime-maps308long` 没有取完整堆快照，仍启用网络统计，嵌入层堆的早晚中位数增加 645,816 字节。取过完整堆快照的 `316c` 增加 632,552 字节。两次增量在同一量级，合成空页面的开关实验则直接区分了网络观察记录与快照调用。 [无完整快照的百轮统计](/opt/astering/worklogs/a3/account-lifetime-maps308long/summary.json) · [316c 百轮统计](/opt/astering/worklogs/a3/account-lifetime-v8-316c/summary.json)

`account-lifetime-network-sol-01` 使用同一 `opt304 + pw308login` 和 1366×900 视口，在一个文档内真正切换了 100 次。每次回执均为 200，全程零 429。逐轮确认新账号范围、旧账号标记未回显和稳定后只有一个 WebSocket。堆采样中始终只有各一个 `Session` 和 `QueryClient`，真实换号后的采样均无上一采样点的旧对象存活，末次静置保留当前对象。运行与验证退出码均为 0。 [百轮结果](/opt/astering/worklogs/a3/account-lifetime-network-sol-01/summary.json) · [对象采样](/opt/astering/worklogs/a3/account-lifetime-network-sol-01/objects.jsonl) · [运行退出码](/opt/astering/worklogs/a3/account-lifetime-network-sol-01.exit) · [验证退出码](/opt/astering/worklogs/a3/account-lifetime-network-sol-01/checks.exit)

| 阶段 | 原 `native:network` 自有字节 | Inspector 记录数 | 记录自有字节 | 扣除记录后的字节 |
| --- | ---: | ---: | ---: | ---: |
| 第 10 次 | 309,576 | 436 | 125,568 | 184,008 |
| 第 40 次 | 556,000 | 1,432 | 412,416 | 143,584 |
| 第 70 次 | 775,904 | 2,420 | 696,960 | 78,944 |
| 第 100 次 | 1,058,320 | 3,404 | 980,352 | 77,968 |
| 自然静置 30 秒 | 1,058,896 | 3,406 | 980,928 | 77,968 |

第 10 次到末次静置，网络分组净增 749,320 字节，Inspector 请求记录净增 855,360 字节，扣除后该组净减少 106,040 字节。每个检查点识别到的这些记录均通过一至两条非弱边从 Inspector 的存储可达。原生 WebSocket 对象始终为一个，可见 Resource Timing 在 250 条稳定。此次增长可以归因到测试启用的网络观察。结论限于这个分组，不能据此归因整个渲染器的 PSS。 [百轮白名单计数](/opt/astering/worklogs/a3/account-lifetime-network-sol-01/heap-groups.jsonl)

需要减小测量开销时，可先从 Playwright 已有网络会话的请求与 WebSocket 事件取得功能断言，省掉附加的 CDP 网络会话。要建立无 Inspector 请求留存的基线，另行运行仅启用页面与堆域的测量对照。清空页面 Resource Timing 对 Inspector 请求留存无效。
