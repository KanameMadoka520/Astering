# 语音控制的旧版入口与实测证据

旧版四份规格共 53 个测试定义。每个链接指向测试定义所在行，同一测试循环使用的语言、尺寸和参数按一个定义记录。新旧交互的差异、每轮实际使用的浏览器、音频与意图来源、失败复验见[语音专项](VOICE.md)。同一个前缀后的多组运行以斜杠简记，例如 `v-intent-262a/b/c` 包含 `v-intent-262a`、`v-intent-262b` 和 `v-intent-262c`。

这里核对用户要完成的操作。浏览器测试包含实际输入、真实路由、可控字幕或隔离环境的音频流，不代表实体设备拾音或任意服务商识别精度已验收。只有确认后的正式指令可以导航，模型的预判没有执行权，草稿需要手动确认。

| 旧用例 | 复查范围 | 运行记录 |
| --- | --- | --- |
| [E054:59](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L59) | 冷开与慢分块，首轮只查可用性 | `dual-coldvoice219a-chromium` |
| [E054:103](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L103) | 四轮历史、明确解析、重新绑定作废 | `v-intent-217a/b/c` |
| [E054:174](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L174) | 真实列表精确定位、筛选顺序 | `dual-vnotes210a/b/c` |
| [E054:205](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L205) | 手机字幕不压住下一步，收起后恢复留白 | `v-early-248a/c/d` |
| [E054:237](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L237) | 长文滚动、预览与转录切换 | `dual-vnotes210a/b/c` |
| [E054:274](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L274) | 回到已打开的笔记，模型只接收近期索引 | `v-intent-217a/b/c` |
| [E054:417](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L417) | 连续字幕、实际换页与中断 | `v-flow-222mix、v-flow-222recB` |
| [E054:463](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L463) | 连续键入保持焦点、插入点与操作区 | `dual-say199a/b/c、v-early-248a` |
| [E054:481](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L481) | 手动模式的停止按钮、转写、再次打开不收音 | `vcontrol258pinb/d/e、v-early-260b/261wk/261ffB` |
| [E054:515](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L515) | 语音打开设置后停麦，复核不预判 | `v-early-248a/c/d` |
| [E054:565](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L565) | 改口时放弃已返回的模型预测 | `v-early-246b/c/d` |
| [E054:586](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L586) | 独立识别来源，跨刷新记住，撤权不切换 | `vcontrol258pinb/d/e` |
| [E054:638](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L638) | 跨笔记分页和返回上页 | `dual-vnotes210a/b/c` |
| [E054:683](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L683) | 不确定回答、免手持继续与拒绝清除 | `v-early-258unc/b/c、v-flow-257ans` |
| [E054:730](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L730) | 长静默后只执行改口的目的地 | `v-early-258unc/b/c` |
| [E054:767](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L767) | 实时连接复用、临时字幕不执行 | `vcontrol258pinb/d/e` |
| [E054:793](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L793) | 收起核对时麦克风和页面均不改变 | `vcontrol258pinb/d/e` |
| [E054:812](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L812) | 两段短句合并，第一段不调用模型 | `v-early-248a/c/d` |
| [E054:844](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-control.spec.ts#L844) | 含糊起始词先供人确认 | `v-early-248a/c/d` |
| [E055:88](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-device.spec.ts#L88) | 快捷键、输入法与设备录音打开笔记 | `v-flow-222dev` |
| [E055:101](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-device.spec.ts#L101) | 触屏开启、页面落地、关闭音轨和安卓桥接 | `v-flow-222dev、v-flow-230app` |
| [E056:56](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L56) | 轮换示例、图标、站内入口、日历和手机布局 | `dual-examples253a/b、dual-paths253a` |
| [E056:160](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L160) | 实际收音、同名选择、语义跟进 | `v-flow-222mix、v-flow-257ans、dual-examples262a-chromium` |
| [E056:216](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L216) | 键盘选项只取可见内容，不扩大查找 | `v-flow-222dev、dual-say201a/b/c` |
| [E056:255](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L255) | 保留指定视图和任务项目约束 | `dual-say201a/b/c` |
| [E056:285](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L285) | 不确定回答不确认，拒绝取消当前建议 | `dual-say201a/b/c` |
| [E056:313](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L313) | 近似名称先确认，日历取得当前项目 | `dual-say201a/b/c` |
| [E056:343](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L343) | 相对日期遵循可见范围和项目筛选 | `dual-say198a、dual-say248e` |
| [E056:367](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L367) | 手机快捷操作使用站内页面 | `dual-paths253a` |
| [E056:408](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L408) | 点示例直达指定时间，不开启话筒或模型 | `dual-examples253a/b、254c` |
| [E056:428](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L428) | 自愿选择模型，输出限定为合法站内动作 | `v-intent-217a/b/c、v-intent-255b/c/d、v-intent-262a/b/c` |
| [E056:464](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L464) | 纠正和关闭取消过期答案 | `v-intent-217a/b/c、v-early-248a` |
| [E056:495](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L495) | 拒绝、静音、取消后释放音轨并能键入 | `v-flow-222recB、v-flow-222dev` |
| [E056:546](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L546) | 重开复查站点可用性、不自动听写或上传 | `dual-coldvoice260a-chromium` |
| [E056:571](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L571) | 相似项目口头确认 | `v-flow-257ans` |
| [E056:592](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L592) | 免手持小音量口令和口头选择 | `v-flow-257ans` |
| [E056:623](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L623) | 原位打开阿罗娜偏好并保留输入 | `dual-vpre223a/b/c` |
| [E056:650](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L650) | 关闭之后设备权限迟到，音轨释放 | `v-flow-222recB` |
| [E056:679](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L679) | 一次返回入口，重复命令不重新打开 | `dual-say199a/b/c` |
| [E056:696](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-navigation.spec.ts#L696) | 站点离线时仍需用户选择个人识别 | `vcontrol258pinb/d/e` |
| [E057:57](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L57) | 个人口令重载后仍走本地解析 | `voice-aliases-h-new、h-1360` |
| [E057:103](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L103) | 改口忽略首个名词，公共同音词待确认 | `dual-say201a/b/c` |
| [E057:123](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L123) | 两端编辑不能覆盖或误删新口令 | `voice-aliases-h-new、v-flow-222dev` |
| [E057:148](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L148) | 修正项目、任务名称仍保留查找范围 | `dual-say201a/b/c` |
| [E057:182](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L182) | 日历意图限制在白名单动作 | `v-intent-255b/c/d` |
| [E057:209](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L209) | 连续会话切换网盘视图后可手动退出 | `dual-say261b-chromium` |
| [E057:224](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L224) | 诊断包含耗时与结果，不含原始内容或标识 | `v-intent-255b/c/d` |
| [E057:277](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L277) | 按账户日期查找且候选修正保留原筛选 | `dual-vrec213e/f/g` |
| [E057:315](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L315) | 写请求仅在点击后准备草稿，保留原稿并支持恢复 | `dual-draft251a/b/c` |
| [E057:354](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L354) | 一次定位另一项目和指定栏目 | `dual-say201a/b/c` |
| [E057:376](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L376) | 选择笔记后打开原始转录，不录音 | `dual-vrec213e/f/g` |
| [E057:406](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L406) | 依据真实录音时刻定位，记住最近一条 | `dual-vrec213e/f/g、v-flow-222recB` |
| [E057:464](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts#L464) | 在用户选择后只附当前笔记链接 | `dual-draft251a/b/c` |
