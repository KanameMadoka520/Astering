# 笔记删除回执丢失

删除请求出现网络错误、超时或服务异常时，编辑器读取当前笔记一次。若服务器仍返回笔记，界面说明它仍可读取，用户可以重新确认删除。核对也失败时，保留当前可见内容和草稿，提供「核对删除结果」按钮。在确认笔记仍可读取前，界面不会发出另一笔删除。返回 401、403 或 404 时，界面采用原有的「笔记不存在或当前账号没有查看权限」提示，撤下该笔记的目录项和转录缓存。有明确修订号冲突时，继续按原流程读取新版本。收到正常 204 后，仍返回笔记目录。

## 本机实测

服务使用 `opt304`，真实 Rust 进程和一次性 PostgreSQL。固定前端 `pw314wp` 对应 `3bc4ed204`，候选 `pw315note` 从同一提交只替换三个笔记模块文件构建。浏览器测试运行于独立网络命名空间，唯一可访问地址为本次 Rust 服务的回环地址。每条场景使用不同合成正文、转录和标题，包含第二账号的真实权限检查。删除和读取由正常 UI 触发。Playwright 在指定请求上断开交付或延迟，记录服务器与浏览器各自观察到的响应。

| 场景 | 检查点 |
| --- | --- |
| 基线已提交而回执丢失 | `note-removal315b` 中 Rust 删除返回 204，同账号独立读取正文、分段均 404。浏览器只发出一个 DELETE，仍显示旧标题、目录项和原始转录。 |
| 已提交而回执丢失 | 浏览器只发一次 DELETE 和一次详情 GET，收到真实 404 后撤下正文、分段及目录引用，保留相邻笔记。 |
| 请求未送达 | 第一次 DELETE 在进入 Rust 前被中断。详情 GET 返回真实 200、原修订号及原文。用户明确再次确认才发下一笔，Rust 只收到后一笔并返回 204。 |
| 独立核对失败与草稿 | 删除提交后连续两次测试 GET 返回 503，界面保留本标签页编辑的草稿并只提供核对。恢复后同一按钮得到真实 404，撤下正文、草稿、分段及目录项。 |
| 读取拒绝 | 测试将详情读取置为 403，同时通过独立授权请求验证记录实际仍存在。页面保持「不可查看」的中性提示，移除当前引用。 |
| 普通修订冲突 | 第二个合法请求先写入新修订号，原 DELETE 在 Rust 中返回 409，页面读回新正文，修订及原始分段均保留。 |
| 已有未保存草稿 | 未提交的正文修改会禁用「删除笔记」，无删除请求和修订变化。 |
| 两标签换号 | A 有一个包含原文的真实 GET 200 等待交付。另一个标签页退出 A 并登录 B 后，测试才尝试交付旧响应。原标签页仍为同一文档，旧引用不再可见；B 打开带旧分段号的深链只得到真实 404。 |

`$L/note-removal315e`（1366×850）和 `$L/note-removal315f`（390×844）均通过以上七条候选场景，`checks.exit` 为 0。目录内的 `results.json` 保存各场景的 HTTP 方法和状态，`build.json` 保存冻结产物摘要。候选的 Vite 构建和 Worker 类型检查通过，Svelte 检查为 0 错误、0 警告，日志见 `$L/pw315note-bundle.log`。

503 和额外的 403 是浏览器注入的异常，404、409、204 和其余用于核对的 200 均来自真实 Rust。笔记当前实现为账户私有，测试另以真实第二账号核对详情和分段都无法读取。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 tools/rewrite/note_removal.py note-removal316a --case baseline
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 tools/rewrite/note_removal.py note-removal316b --bundle pw315note --width 1366 \
  --case committed --case blocked --case read-failure --case denied --case conflict --case draft --case account
```

证据目录名称须未使用。移动端可将宽度换为 390。每组均写出 `checks.exit`。本轮在 Chromium 同源页面验证，测试设置为阻止 service worker。
