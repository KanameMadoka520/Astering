# 任务日期显示

任务详情展示创建时间、与创建时间不同的更新时间、已完成任务的完成时间。绝对时间采用账号时区和所选时制。相对格式的时间可查看其完整日期和时刻。列表及看板任务日期保留紧凑文字，截止提示提供带年、月、日、星期及时刻的日期。数据取自已授权的详情，等待加载时不从列表预填，脱敏和访客页面隐藏这组元数据。

`task-dates-base1` 在修复前的候选复现详情没有时间字段，保存了 `candidate/task-timestamp-missing.png`。测试通过真实 API 保存显示设置、读取详情，并用冻结的浏览器时钟核对固定相对时间。`.81` Go 与 gate169 Rust 分别使用一次性合成库。

`task-dates-final3` 双版均退出 0。1440 Chromium 逐一核对九种日期格式、两种时制、更新及完成时间。英文、简体中文与旧试例所用的 `de-DE` 账号设置均验证两种截止时间提示。候选按既有界面语言处理 `de-DE` 回退。320 触屏按账号上海时区显示跨午夜完成时间，候选浏览器系统时区使用纽约。真实跨账号读取被拒，候选页面未显示任务标题或时间。日志、状态和截图在同名实验目录。没有原生设备、读屏或其他浏览器引擎证据。

当前候选冻结构建的类型检查、生产构建均通过。首轮 `task-dates-final1` 访问部分格式时触发候选的页面资源恢复提示，随后 `task-dates-final2` 与 `task-dates-final3` 完整通过；保留首轮日志供排查。

```sh
export ASTERING_TEST_PROFILE=gate169
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 \
  python3 -Bu tools/rewrite/task_dates.py "$ASTERING_LAB_DIR/<proof>" "$ASTERING_LAB_DIR/<web>"
```

## 按月完成和提醒的时区核对 · 2026 年 12 月 30 日

在 .81 上新建合成项目和定时任务，账号设为 UTC，服务分别设为 UTC、上海和纽约。先复制这一刻的临时数据库，再由两端各完成任务并重新读取。逐项核对开始、结束、截止、固定提醒和提前十分钟提醒。服务端按服务时区推进月历日期并截到月末，起止区间保持原有实际时长。全天日历的日期仍是民用日，间隔秒数仍按真实经过时间推进。打卡的重置点遇到跳空时仍单独向前修正。

- [双版测试](../../tools/rewrite/monthly_zone_compat.py)在 opt354 通过 UTC 对照，其余四组失败。上海当地 1 月 31 日凌晨的安排算到闰年 2 月末时晚了一天。纽约冬夏转换、跳空和秋季回拨时部分时刻相差一小时。
- [任务推进](../../server/crates/app/src/mutations/schedule/advance.rs)与[打卡](../../server/crates/app/src/tasks/routine/period.rs)共用[当地时间换算](../../server/crates/app/src/tasks/civil.rs)。gate356a 的 `monthly-compat-356a` 五组均通过，另有柏林、纽约的回拨和跳空单测。此项核对的是任务实际完成后的保存值，CalDAV 的 UTC 导出规则见 [DAV 客户端](DAV-CLIENT.md)。
- 冻结服务端的 687 个输入逐一核对，格式检查、Clippy 与 434 项普通 Rust 测试通过。需要外部测试依赖的 48 项另行核对，未计入上述数字。

在已配置的隔离环境复验时，指定 `ASTERING_LAB_DIR` 与 `ASTERING_TEST_PROFILE`，然后执行以下命令。

```sh
flock "$ASTERING_LAB_DIR/rehearsal.lock" tools/rewrite/lab run python3 -Bu tools/rewrite/monthly_zone_compat.py
```

### 回拨小时里的两条固定提醒

纽约秋季回拨时同一天会出现两次 01:30。原先在任务属性页增删其他提醒会把所有时间重新解释一遍，已有记录缺少选定的偏移，因此连保存按钮也无法启用。属性页现在保留每条未编辑提醒的原始精度及偏移。新选的重复时刻可以明确选择 UTC 偏移，春季跳空时给出提示。同一秒重复的固定提醒仍按服务端的去重规则拦截。

[浏览器用例](../../web/tests/reminder-overlap.mjs)使用两个真实存储的提醒。pw355arelease 在新增相对提醒后无法保存。pw356props 和 gate356a 在 Chromium、WebKit 的 1440 及 390 像素视口均通过。分别核对 JSON Patch、保留微秒、删除第一个时刻、选择新时刻和 API 回读。首次脚本按普通对象读取 Patch 数组而失败，修正为按操作路径读取后复验。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/reminder_overlap.py pw356props --engine webkit
```
