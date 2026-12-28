# 阿罗娜选取录音文件、整理与发送

适用旧版 `arona-voice-input.spec.ts` 的四条用户路径。旧规格模拟转写和整理接口，使用真实选文件及编辑动作。3.0 复验使用 Chromium 1440 和触屏 WebKit 320，浏览器走正常应用入口，Rust 转写、整理、发送和返回均为真实接口。录音是短 WAV 合成信号，转写文本和整理结果由隔离 TLS 模型返回。

| 原用例 | 3.0 实测 |
| --- | --- |
| E016 `:450` | 默认关闭整理。在语音设置选择 WAV 后，转写文字追加到已有未发稿。Rust 以原字节和通用文件名发给已选择的合成转写模型，不向模型提供本地文件名。浏览器未申请麦克风、未建立识别 WebSocket、未调用整理接口，也未发送消息。 |
| E016 `:679` | 显式打开整理。上传后原词先入稿，整理期间输入框仍可编辑。实际整理接口只发送新增原词，原稿未变则应用结果，撤销可恢复原词。 |
| E016 `:705` | 合成提供商返回失败，真实整理接口也报错。页面提示保留原文。继续手写并点击发送后仅提交一次，实际聊天回执成功且使用编辑后的原文。 |
| E016 `:727` | 整理请求已发出时手工改稿。迟到的结果出现在可展开复制的建议里，现有文字不被覆盖。 |

使用 gate196、临时 PostgreSQL 和私网固定 TLS。浏览器仅访问回环站点。浏览器拦截麦克风申请并统计次数，未连接任何麦克风，所有提供商调用均留在隔离替身。该套件对应文件选取和整理链路。实时麦克风与换会话同时发生的迟到整理见 [原用例核对](ARONA-CASES.md) 其余 E016 条目。候选按空格追加识别文字，旧版规格按换行追加，原文、先后顺序及用户修改均得到保留。候选失败结果有可收起的说明。

## 证据和复跑

- `$L/arona-voice-file-live2.{log,exit}`，Chromium 1440，退出 0。
- `$L/arona-voice-file-live3.{log,exit}`，触屏 WebKit 320，退出 0。
- 两目录均有原词入稿、保留新稿并展开建议、整理失败三张截图。`arona-voice-file-live1` 退出 1，隔离替身在收到第二次请求前已读到释放状态。处理等价的释放状态后复跑通过。

用实验室中的候选静态构建和 gate196 或更新候选复跑。`ENGINE=webkit` 走触屏 320 像素，`ENGINE=chromium` 走桌面。

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate196
source "$ASTERING_LAB_DIR/pw-env"
export A3_WEB="$ASTERING_LAB_DIR/arona-output-speed-ui1-web"
export ARONA_EVIDENCE="$ASTERING_LAB_DIR/arona-voice-file-recheck" ENGINE=chromium
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py voice-file
```
