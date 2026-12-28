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
