# 阿罗娜浏览与换号的内存留存

[生命周期专项](ARONA-LIFECYCLE.md) 在旧构建发现 360 轮后渲染器内存继续增长。本次固定 Rust `gate270` 与生产构建 `pw272-web`，用桌面 Chromium 153.0.8010.12、1440 × 900 和两个隔离合成账号复现。网页 Vite 清单 SHA256 为 `cc50deb3d8368d2c7d236e7e812407e8e3ec42602c61911f2c93ed0723d47d3b`。

## 360 轮基准

复用原浏览与换号流程。每轮在浮窗、会话全页与模型设置之间往返，验证草稿隔离、回焦与设置退出。每 20 轮发起一条隔离模型回复，交错验证设置期间完成和换号时停止。总计 18 条回复，9 条在设置期间完成，9 条随换号中断。浏览器未拦截页面请求，保留 HTTP 缓存，关闭 V8 分配采样。每段结束返回同一起始页，静置 32 秒后强制两次 V8 回收。最后向 Chromium 发送一次内存压力通知，隔 32 秒再次采样。

| 指标 | 预热后 | 120 轮后 | 240 轮后 | 360 轮后 | 施压后 |
| --- | ---: | ---: | ---: | ---: | ---: |
| V8 已使用堆（MiB） | 8.26 | 12.21 | 12.78 | 13.45 | 13.43 |
| Embedder 堆（MiB） | 3.70 | 4.23 | 4.68 | 5.22 | 5.21 |
| V8 backing storage（MiB） | 1.09 | 1.09 | 1.09 | 1.09 | 1.09 |
| Chromium 渲染器 PSS（MiB） | 145.1 | 198.4 | 286.5 | 307.3 | 209.2 |
| 渲染器文件描述符 / 其中已删除的临时文件 | 43 / 6 | 51 / 14 | 61 / 24 | 58 / 21 | 58 / 21 |
| CDP 文档 / DOM 节点 / JS 监听器 | 3 / 4592 / 139 | 4 / 4242 / 129 | 4 / 4242 / 129 | 4 / 4242 / 129 | 4 / 4242 / 129 |

全程只加载一个主文档。各静置点保留按设计存在的隐藏浮窗和一条应用 WebSocket，活动 SSE、打开的编辑框、全页实例和动画回调均为零。第 120 轮后至第 360 轮 V8 回收后仍净增 1.24 MiB。施压释放 98.1 MiB 渲染器 PSS，临时文件描述符数和 V8 已用堆几乎未变。压力结果确认大量渲染器内存可由 Chromium 回收，且本轮的回收无需关闭所计数的临时文件。这组指标本身无法定位存活的 JavaScript 对象。

## 堆留存探针

独立探针复用同一浏览器旅程，在段末的常规采样之后记录 V8 堆图。每轮浏览操作和网络断言沿用原 runner。堆图由私有临时目录暂存，分析后自动清理，持久证据只保留按引擎类别合计的字节数、存活对象计数和受限的支配节点名称。比较连续快照的对象标识时使用同一个 CDP 会话。统计将 `weak` 边和展示用 `shortcut` 边排除，支配关系按余下的堆图强边计算。由函数和闭包追踪生成指令代码的站点或自动化来源，或者统计由正则节点独占支配的指令代码。脱离文档的节点采用 Chromium 堆图的 detachedness 字段。堆图包含部分浏览器嵌入节点，汇总浅大小与 CDP 的 V8 已使用堆采用不同口径。

### 120 轮普通观察

| 指标 | 预热后 | 40 轮后 | 80 轮后 | 120 轮后 | 施压后 |
| --- | ---: | ---: | ---: | ---: | ---: |
| CDP V8 已使用堆（MiB） | 8.27 | 10.91 | 11.64 | 12.16 | 12.14 |
| 堆图 `code` 浅大小（MiB） | 4.35 | 6.86 | 7.54 | 8.02 | 8.01 |
| 其中 `InstructionStream`（MiB） | 1.90 | 3.68 | 4.14 | 4.45 | 4.45 |
| 堆图 `object` / `closure`（MiB） | 0.80 / 0.48 | 0.82 / 0.47 | 0.82 / 0.47 | 0.82 / 0.47 | 0.82 / 0.47 |
| `Session` / `QueryClient` / `Composition` / `Steering` | 1 / 1 / 2 / 2 | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 |
| 堆图 detached 原生节点 | 788 | 161 | 176 | 176 | 176 |
| Chromium 渲染器 PSS（MiB） | 131.6 | 176.4 | 188.2 | 189.9 | 144.4 |

120 轮的生成指令代码净增约 2.55 MiB。其中约 1.82 MiB 可沿生成代码引用关联到站点资产，0.57 MiB 被正则节点独占支配，0.15 MiB 可关联到带自动化标记的脚本。站点资产脚本数量为 33。代码增长主要来自执行后的编译结果；正则支配路径无法确定对应站点还是自动化脚本。所观察的会话类、普通对象、闭包及脱离节点没有出现随轮数累积的迹象。普通观察的 120 轮静置 V8 已用堆为 12.16 MiB，与未拍堆图的 360 轮基准在同一检查点的 12.21 MiB 接近。

### 360 轮限制观测缓冲

原流程专用 CDP 会话的 `Network.enable` 将响应体记录限为总量 64 KiB、单资源 8 KiB。请求、响应、SSE 数据块和 WebSocket 事件仍由原探针逐项验证。此组另保存阶段堆图，与没有堆图的 360 轮基准相比，存在两项探针差异。

| 指标 | 预热后 | 120 轮后 | 240 轮后 | 360 轮后 | 施压后 |
| --- | ---: | ---: | ---: | ---: | ---: |
| CDP V8 已使用堆（MiB） | 8.27 | 12.25 | 13.38 | 13.56 | 13.56 |
| 堆图 `code` 浅大小（MiB） | 4.36 | 8.12 | 9.18 | 9.34 | 9.34 |
| 其中 `InstructionStream`（MiB） | 1.90 | 4.52 | 5.28 | 5.38 | 5.37 |
| 堆图 `native` 浅大小（MiB） | 6.53 | 7.26 | 7.44 | 7.98 | 7.97 |
| `Session` / `QueryClient` / `Composition` / `Steering` | 1 / 1 / 2 / 2 | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 |
| 堆图 detached 原生节点 | 310 | 160 | 160 | 160 | 160 |
| Chromium 渲染器 PSS（MiB） | 119.9 | 178.7 | 222.5 | 281.0 | 162.5 |
| 渲染器文件描述符 / 其中已删除的临时文件 | 42 / 5 | 48 / 11 | 52 / 15 | 53 / 16 | 39 / 2 |

限缓后的 V8 净增 5.29 MiB，接近基准的 5.19 MiB。默认 CDP 会话的响应体缓冲可排除为本链路 V8 净增的主要来源。第 120 至 240 轮的堆图 `code` 增量为 1.06 MiB，其中约 0.74 MiB 是可关联到站点资产的生成指令代码。第 240 至 360 轮继续增加 0.16 MiB 的 `code`，同期 `native` 净增约 0.54 MiB，其具体来源和持有者尚未定位。普通对象的浅大小在所有静置点约为 0.80–0.83 MiB，闭包约为 0.47–0.48 MiB。账号切换后的会话对象、查询客户端、脱离节点、DOM 和活动连接均保持稳定。

本组施压后回收约 118.5 MiB PSS，释放 14 个已删除临时文件的描述符。基准亦有显著的 PSS 回收，且基准的临时文件描述符保持不变。两组的采集介入与预热渲染器 PSS 有差异，跨批 PSS 差值无法单独量化 CDP 的响应体缓冲成本。

当前证据将早段留存主要归于 Chromium 的运行时编译及站点代码预热。后段仍有嵌入层增量和稳定点处的原生渲染器内存变化。由于可观察的会话对象和订阅没有累积，本次结果不足以定位需要修改的阿罗娜组件。超过 360 轮的趋势仍待测量。

## 复跑与证据

在已有隔离实验环境用固定网页和二进制执行。每次设置不同的证据目录。全程使用独立 PostgreSQL 临时库、空存储、隔离浏览器网络与合成模型，无需真实数据、账号、外部 API 或设备。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate270
source "$L/pw-env"

tag=arona-lifecycle-retention270-reference360
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
    tools/rewrite/arona_lifecycle.py "$L/pw272-web" "$tag" \
    --width 1440 --cycles 360 --isolated --processes --pressure \
    >"$L/$tag.log" 2>&1
printf '%s\n' "$?" >"$L/$tag.exit"

tag=arona-lifecycle-retention270-heap120
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
    tools/rewrite/arona_retention.py "$tag" --cycles 120 \
    >"$L/$tag.log" 2>&1
printf '%s\n' "$?" >"$L/$tag.exit"

tag=arona-lifecycle-retention270-bounded360
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
    tools/rewrite/arona_retention.py "$tag" --cycles 360 --bounded-network \
    >"$L/$tag.log" 2>&1
printf '%s\n' "$?" >"$L/$tag.exit"
```

基准退出码 0，见 `$L/arona-lifecycle-retention270-reference360.log` 和同名目录内 `metrics.json`。普通探针退出码 0，见 `$L/arona-lifecycle-retention270-heap120.log` 和同名目录内的 `metrics.json` 与 `retention-summary.json`。限缓探针退出码 0，见 `$L/arona-lifecycle-retention270-bounded360.log` 和同名目录内的 `metrics.json` 与 `retention-summary.json`。两组探针各采集 5 张合成堆图，原始文件已自动清除。两轮的 `--cycles 2` 用于验证探针与两个模型回执分支。当前实验只覆盖同一 Chromium 标签和上述浏览与换号路径。
