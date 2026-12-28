# 万条会话目录与千轮对话

2026-12-28，本机隔离开发库。开发机上使用 Vite 生产构建、`gate97` 的 Rust dev 进程和 Playwright 无头浏览器。后端来自未优化的调试构建。耗时含本机服务、真实 HTTP、浏览器与测试观测的开销。旧版存储、权限和服务端 release 对照见[私人会话](CONVERSATIONS.md)。

## 样本和操作

[合成脚本](../../tools/rewrite/conversation_scale.py) 检查内部实验网络、库名和构建目录。每批从只含合成记录的基准库恢复到新临时库，在临时文件夹写入与 .81 兼容的 10,000 条加密记录。其中 9,000 条近期、1,000 条已归档。4 条置顶会话各有 1,000 轮。性能套件中其余各 1 轮，共 25,514,041 字节。最后一组交互检查把其中一条短记录改为零轮，共 25,512,490 字节。回复包含中英文、表格、长行代码、列表和跨段文本。每次启动独立 Rust 进程和随机回环端口，结束后清理实例与临时库。不连接模型、邮件或外部站点。

这是对已存在超大记录的读取实验。[新建上限](../../server/crates/conversations/src/http/resources.rs) 仍为 100 条，[续写上限](../../server/crates/conversations/src/http/runs/document.rs) 仍为 200 轮。界面显示轮数上限，尝试新建时服务端拒绝，浏览器显示错误并保留已填标题。关闭弹窗后仍可继续查阅正文。

## 浏览器改动

- [正文](../../web/src/conversations/Transcript.svelte) 的虚拟列表从估算末端开始排版，保留实际高度测量和最终对齐。原路径先排版开头几轮，下一帧再滚到末尾。改动后大对话不再短暂挂载第一轮。同批 DOM 和 Markdown 插入后再测量，避免每插入一轮就触发布局。后续行高变化延至下一帧处理，解决 WebKit 在 320 像素视口报告的 ResizeObserver 循环。
- [对话页](../../web/src/conversations/Conversations.svelte) 在手机直达正文、伴随窗口和折叠目录时延后目录请求。只有无会话编号的首页额外展示最近记录。管理弹窗仅保存编号、标题和组织状态，关闭后不持有整段对话。保留现有详情查询的 `gcTime: 0`，切换到旧记录依旧请求详情。
- [目录](../../web/src/conversations/History.svelte) 在同一范围与检索词下翻页时保留页码控件和总页数。加载未缓存页时隐藏旧条目。上一页与下一页按钮在边界和加载中保留键盘焦点并阻止重复操作。检索失败时仍能编辑搜索词和切换范围，重试会将焦点放回搜索框。

## 交互和测量方法

[浏览器脚本](../../tools/rewrite/conversation-scale/checks.mjs) 在 Chromium、Firefox、WebKit 分别运行中文 1440×890、390×780 和英文星辰主题 320×780、430×780。手机使用触控和小视口，Firefox 未启用不支持的移动设备仿真。用真实登录、路由、目录与详情请求走完下列操作。

- 手机直接打开第一条千轮正文，最后一组在 430 像素视口改为直接打开已命名但还没有消息的记录。确认打开历史前只有一次详情读取，未请求目录。切换近期、全部、归档。输入第 334 页，检查尾页 10 条，用键盘来回翻页并检查焦点。
- 用仅在第 501 轮出现的文字检索，检查唯一命中。另一次标题检索由浏览器注入一次 503，检查旧条目消失、原检索词保留，点击重试后由真实服务返回结果。
- 切换千轮正文，确认执行记录可见的系统提示和私有上下文用不同的合成标识。仅在交互套件内复制一次详情响应，在页面里检查前者出现、后者缺席。未将正文写入测量文件。跳转第 1、501、746 和 1,000 轮，检查目标位置、横向溢出及实际挂载数量。再切回单轮会话，检查旧正文和跳转控件都已移除。

性能套件在 1440×890 的 Chromium 153.0.8010.12 上独立运行。先用键盘跳转 30 个目录页，进入一条千轮正文，以每个动画帧 360 像素连续滚动三段，每段 240 帧。随后跳转 50 个不同轮次，再在 4 条千轮会话之间连续点击 100 次。每 20 次强制两次 V8 垃圾回收，记录 JavaScript 堆、DOM 和事件监听器。滚动时采集 CPU 采样文件。切换步骤不复制响应体，不注入错误。

用点击或回车事件捕获作为起点。检测到目标序号或正文出现并进入阅读视口，再等待一次动画帧。它近似于实际呈现时间，无法单独量出显示器绘制。用 Resource Timing 拆分请求开始、首字节与响应完成。P50 和 P95 使用最近秩，单位为毫秒。每次实验持有重型测量锁，宿主仍可能有编译任务。

## 实测结果

前后两次使用相同的 `gate97` 后端和相同格式、条目数、明文字段的夹具。每批重新生成加密随机数。比较的是 3.0 浏览器改动前后的结果。

| 操作 | 样本 | 改动前 P50 / P95 | 改动后 P50 / P95 |
|---|---:|---:|---:|
| 目录输入页码至目标页首行可见 | 30 | 54.7 / 73.0 | 53.5 / 69.2 |
| 千轮正文内跳转 | 50 | 36.8 / 56.2 | 32.3 / 48.9 |
| 点击会话至最新回复可见 | 100 | 409.5 / 486.5 | 322.4 / 399.0 |
| 点击至发起详情请求 | 100 | 5 / 7 | 6 / 10 |
| 请求至收到首字节 | 100 | 279 / 320 | 263 / 321 |
| 首字节至完成接收 | 100 | 3 / 5 | 3 / 5 |
| 完成接收至最新回复可见 | 100 | 123 / 159 | 46 / 70 |

各阶段独立求分位数，不能直接相加。首次请求 9,000 条活动会话目录，前后分别耗时 1,360 和 1,296 毫秒，均仅返回第一页 30 条、9,397 字节。第一次请求会触发服务端目录索引构建。详情响应解压后中位 1,894,137 字节。目录操作和正文跳转的 P95 在 100 毫秒内。完整千轮记录切换仍超过 150 毫秒，最大等待在请求到首字节阶段，包含调试构建下的服务处理、回环网络和浏览器请求拦截。

| 观测量 | 改动前 | 改动后 |
|---|---:|---:|
| 翻页后页码输入框仍聚焦 | 0 / 30 | 30 / 30 |
| 100 次切换插入的消息节点 | 1,800 | 500 |
| 其中开头五轮的节点 | 500 | 0 |
| 100 次切换阶段长任务数 | 22 | 3 |
| 100 次切换阶段布局次数 | 1,322 | 420 |
| 100 次切换阶段脚本累计毫秒 | 5,949 | 2,499 |
| 50 次跳转阶段布局次数 | 470 | 342 |
| 3 段滚动中超过 50 毫秒的帧间隔 | 0 / 717 | 0 / 717 |

在三段滚动中，改动后的各段 P95 为 16.8、16.7、16.8 毫秒，最长一帧为 33.4 毫秒。每次切换稳定后桌面末尾实际挂载 4 轮，测量点的最后一轮底边与视口下沿相差 0 像素。100 次切换仍发出 100 次详情请求。改动前后均未见持续上涨的堆或监听器数。

| 切换次数 | 20 | 40 | 60 | 80 | 100 |
|---|---:|---:|---:|---:|---:|
| 改动前回收后 JS 堆，MiB | 12.2 | 11.9 | 12.0 | 12.0 | 12.1 |
| 改动后回收后 JS 堆，MiB | 12.1 | 11.9 | 11.9 | 12.0 | 12.0 |
| 改动后 CDP 节点总数 | 4,232 | 4,232 | 4,232 | 4,232 | 4,232 |
| 改动后事件监听器 | 109 | 109 | 109 | 109 | 109 |

### 最终构建校准

又补充了尚无消息的已命名会话，手机直达这种会话也延后目录请求。最终前端的 Vite 清单 SHA-256 以 `d22cc6463b11` 开头，完整摘要见 `empty97-id`。相同 `gate97` 后端和相同规格数据在有并行编译负载时另跑一批 100 次，见 `empty97load-chromium`，退出码 0。单独列出这组结果，以免将宿主负载造成的波动归于某项代码更改。

| 阶段 | P50 毫秒 | P95 毫秒 |
|---|---:|---:|
| 点击至最新回复可见 | 430.5 | 571.6 |
| 请求至收到首字节 | 351 | 472 |
| 完成接收至最新回复可见 | 66 | 110 |
| 目录输入页码至目标页首行可见 | 56.6 | 77.3 |
| 千轮正文内跳转 | 35.8 | 58.0 |

这一组也有 500 次消息节点插入、0 次开头五轮插入、30 次翻页保留焦点。每 20 次采样的监听器均为 109 个，CDP 节点均为 4,232 个。切换阶段记录 14 个长任务，最长 70 毫秒。两批均观察到末尾直接定位和减少布局的效果。完整切换耗时对服务处理和宿主负载敏感，不能据单批结果承诺稳定的端到端提速。

## 弱网和降频

另用 Chromium 中文 390×780，在目录预热后仅对该页面施加 768 kbit/s 双向限速和 180 毫秒延迟。5 次目录跳转为 237.3、250.7、260.0、237.6、248.3 毫秒，页码均保留焦点。点击第一条长记录，加载提示在 23 毫秒后可见。读取中主动选择第二条，浏览器取消前一次请求，第二条末轮在点击后 951.9 毫秒可见。第二次请求接收了 48,057 字节的压缩正文，解压后为 1,894,137 字节。网络限速单次观测不用于推算线上表现。

撤去限速，再独立设置浏览器 CPU 降速 4 倍。仅完成首屏定位优化时，16 次跳转的 P50 / P95 为 203.2 / 368.6 毫秒。加入行高测量优化后为 140.0 / 285.1 毫秒。再向上连续滚动 240 帧，239 个间隔中超过 50 毫秒的从 7 个降至 3 个。改动后帧间隔 P95 仍为 50 毫秒，最长 66.7 毫秒。此模拟仍有明显停顿。未覆盖真机、移动系统软键盘、持续模型流、带图附件的极端正文、浏览器进程总内存和整日负载。

## 复跑与证据

只使用已准备好的内部实验室和临时构建目录。重跑前确认 `conversation-scale-web` 是本测试独占的空目录，或使用已核对的相同构建跳过第一项。每个检查单独运行并记录退出码。重型操作通过同一个锁排队。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate97 A3_WEB="$L/conversation-scale-web"
set -eo pipefail
tag="conversation-scale-$(date +%Y%m%d-%H%M%S)"
function conversation_check() {
    local name="$1" code=0
    shift
    "$@" >"$L/$tag-$name.log" 2>&1 || code=$?
    printf '%s\n' "$code" >"$L/$tag-$name.exit"
    return "$code"
}
(
    cd web
    conversation_check build flock "$L/heavy.lock" nice -n15 node_modules/.bin/vite build --outDir "$A3_WEB"
    conversation_check types flock "$L/heavy.lock" nice -n15 pnpm typecheck
    conversation_check unit flock "$L/heavy.lock" nice -n15 pnpm test --maxWorkers=1
)
for suite in journey weak load
do
    conversation_check "chromium-$suite" tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 \
        python3 -Bu tools/rewrite/conversation_scale.py chromium "$suite"
done
(
    source "$L/pw-env"
    export GIO_USE_PROXY_RESOLVER=dummy GSETTINGS_BACKEND=memory
    for engine in firefox webkit
    do
        conversation_check "$engine" tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 \
            python3 -Bu tools/rewrite/conversation_scale.py "$engine" journey
    done
)
```

本机证据以 `$L/conversation-scale-` 开头，命令输出为 `.log`，真实退出码为 `.exit`。每次浏览器日志首行给出截图或原始采样所在子目录。负载目录包含 `metrics.json` 和可在 DevTools 打开的 `scroll.cpuprofile`，弱网目录含 `weak.json`。[绘图脚本](../../tools/rewrite/conversation-scale/plot.py) 接受两次负载证据的子目录名，从本机计时数据生成离线 SVG。

| 证据后缀 | 内容 |
|---|---|
| `base97-build`、`base97b-chromium` | 前端改动前的构建和负载基线 |
| `render97-build`、`render97load-chromium` | 改动后的构建和负载测试 |
| `render97-compare`、`render97-plot`、`render97-visual` | 差值复算、图片生成、浏览器文字范围检查。图片为 `conversation-scale-render97.svg` 和 `.png` |
| `render97-{chromium,firefox,webkit}`、`render97-summary` | 三引擎 12 组，含 48 次跳转、12 次模拟 503 和 12 次真实新建拒绝，93 张截图 |
| `weak97-chromium`、`render97weak-chromium` | 引入批量行高测量前后，弱网和四倍 CPU 降速 |
| `empty97-{build,types,unit,format,node,id}` | 补充零轮会话后的生产构建、类型检查、100 文件 1,143 项单测、格式、脚本语法和构建清单摘要 |
| `empty97-{chromium,firefox,webkit}`、`empty97-summary`、`empty97load-chromium` | 最终构建再次通过三引擎 12 组、93 张截图和 100 次切换。三种浏览器直达已命名空会话均只读取 442 字节详情，未发目录请求 |

上表各项退出码均为 0。性能基线为 `conversation-load-chromium-ntb31ikf`，改动后为 `conversation-load-chromium-1jfqnhtt`，最终构建校准为 `conversation-load-chromium-ab5k5nzu`。执行 `python3 -B tools/rewrite/conversation-scale/plot.py conversation-load-chromium-ntb31ikf conversation-load-chromium-1jfqnhtt > "$L/conversation-scale-render97.svg"` 可复现图表。

保留了测量中的异常记录。最初基线在结束时把负零像素与零像素当作不同值，改按绝对偏差严格检查零像素后完整重测。早期交互脚本将系统提示和私有上下文标为同一字符串，且大响应可能在 DevTools 读取前被回收。改用等长的不同标识，浏览器内只返回两个检查结果。`cross97c-webkit` 在 320 像素深链接报告两次 ResizeObserver 错误，调整渲染后未再出现。`load97-chromium` 在第 40 次切换被外部信号中断，命令退出码 143，未计入表格。核对实验库创建时刻、文件名及合成文件总字节后单独清理，见 `load97-cleanup2`。
