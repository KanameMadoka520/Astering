# 网盘语音设置入口

本专项验证用户登录或从笔记返回网盘后，触屏入口能打开语音设置。Chromium 使用实际触屏事件和渲染后的命中区域。浏览器不启麦、不送入语音、不接外部服务。登录、凭证续期、笔记写入和站内导航使用独立合成数据库及真实站内接口。

## 复跑

先载入日常隔离实验环境，准备已有 Chromium、站内无网络识别镜像和一个冻结前端包。用 `ASTERING_TEST_PROFILE` 选择隔离 Rust 程序。前端包置于实验目录，Vite manifest 需登记语音面板的 JS 和 CSS。运行器从 manifest 提取两个资源地址。

```sh
export ASTERING_TEST_PROFILE=opt324
out="$ASTERING_LAB_DIR/voice-entry-acceptance"
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/voice_entry.py "$FROZEN_WEB" "$out" >"$out.log" 2>&1
rc=$?
printf '%s\n' "$rc" >"$out.exit"
```

`FROZEN_WEB` 指向本次要验收的目录，证据目录须尚未存在。一次运行使用一套浏览器，通常几十秒，另计等待锁的时间。运行器清理专属合成数据库、临时文件和识别夹具。留下 `build.json`、`checks.json`、运行日志和真实退出码。状态轨迹记录同源资源状态、触屏目标、面板开关和设置是否展开，遇失败保留已过阶段。 [实验室启动器](../../tools/rewrite/voice_entry.py) · [浏览器脚本](../../web/tests/voice-entry.mjs)

## 场景

| 宽度 | 实际操作 | 次数 |
| --- | --- | ---: |
| 390 | 从网盘深链用表单登录，触屏打开面板，再展开设置 | 1 |
| 390 | 输入指令到真实笔记，随即硬导航回网盘，触屏打开设置 | 6 |
| 390 | 同一硬导航步骤，在入口首个可命中帧发出 Chromium 触屏事件 | 3 |
| 390 | 从笔记经浏览器 Back 回到网盘，验证面板保持打开并直接展开设置 | 1 |
| 320 | 从深链登录，阻滞一次面板 JS 480 ms 后使用设置 | 1 |
| 320 | 从笔记硬导航回网盘，以早触点打开面板，阻滞一次 CSS 480 ms 后使用设置 | 1 |

每个场景验证可信触屏点击与实际设置展开。Back 场景验证入口无需再次切换。延迟场景验证实际阻滞了各自的生产构建资源一次。测试要求零外联、零页面错误和零麦克风请求。

## 已有证据

- `$ASTERING_LAB_DIR/voice-entry-329.d/run-a.log` 保留初次表单探针失败。登录字段严格标签定位超时，语音入口尚未触碰。改用标准登录字段后真实提交通过。
- `run-b.json` 和 `run-b.log` 保留 Back 超时。记录显示原面板从笔记跟随导航，回到网盘时已显示且设置未展开。探针又点了一次语音入口，正常切换为关闭，导致下一步找不到设置。修正分支直接操作仍在的设置；同次的硬导航和资源延迟分支均通过。
- `run-c.json` 和退出码 0 保留原冻结前端与 opt324 的 13 场景。正常点击到面板开启为 83–140 ms，JS 与 CSS 各延迟 480 ms 后仍可打开并操作。
- 合并后的 pw329a（`5a2682864`）与 opt324 通过同样 13 个场景。正常点击到面板开启为 94–144 ms；合成延迟的 JS/CSS 分支分别为 538/539 ms。 `$ASTERING_LAB_DIR/voice-entry-329.d/pw329a/checks.json`、`pw329a/build.json`、`pw329a.log` 与 `pw329a.exit=0`。
- 原 `$ASTERING_LAB_DIR/voice-quality-sol-a/confirm-final.log` 发生于硬导航后的另一次测试。硬导航与首帧触点复验未复现那次超时，原因未确定。同包当时追加的 `confirm-final-b` 全语音测试也已通过。Back 探针的故障证据只说明 Back 路径。

这些结果来自隔离 Chromium 的可信触屏事件。实体手机及其他浏览器引擎尚未在本专项复验。
