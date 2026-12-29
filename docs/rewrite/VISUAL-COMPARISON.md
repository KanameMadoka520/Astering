# 工作台地形与工作区转盘的同手势比较

## 来源和口径

本机归档 YHMX 为 `bf356537acc4a16eaa1f3c57a5946316db4f0755`，使用现有本地构建。Astering 基线为 `station-terrain-build278b-web`，从 gate278 的合成临时数据库启动。两边均在回环隔离运行同一本机 Chromium，采用 SwiftShader，使用 1366×900 鼠标和 390×844 触控模拟。运行动作包含展开地形、水平拖动和反向、松手、俯视，随后打开转盘并从中央按下、反向和松手。手势按各自交互区域的相对坐标重放。参考版的地形用于整屏浏览，候选的地形嵌入工作台，比较采用同一视口和对应区域，保留各自的真实裁切及工具位置。

参考构建和截图留在本机隔离目录。本仓库只带复跑脚本及文字记录。素材来源和授权范围见 [ARTWORK.md](ARTWORK.md)。

## 画面与操作

| 对照项 | YHMX | Astering |
| --- | --- | --- |
| 地形面积与层级 | 全幕图层，桌面 1366×900，手机 390×844。白模、阴影、轨道和三个真实地标承担第一阅读层级。 | 工作台地图约 826×401 和 364×228。桌面日期、下一项、打开项目按钮与地图并排，手机竖排。地标剪影和轨道继续承担地图内的定位，任务标题和权限信息留在地图之外。 |
| 标注密度 | 三个贴着地标投影的站牌带编号和地名，桌面约 132–147 px，手机约 100–112 px，移动时标牌和地形同步。 | 同样三个标记，桌面采用编号和实际项目代号，手机保留 44×44 px 编号，完整项目名见地图目录和可访问名称。打开按钮和地图复用编号，长项目名通过索引或目录核对。 |
| 画面明暗 | 原始静帧中心裁切中，地形 sRGB 亮度中值约 204–207，转盘内圈中值 43–48。参考的半透明侧壁、地形阴影和投影共同提供层间区别。 | 同口径地形中值约 191–199，转盘内圈 47–48。内圈高分位更亮，中心用独立绘制、较大的浅灰剖面和黄色线索辨认工作区。外围切角、信号色和当前焦点各有位置。亮度数据仅描述实际构图。 |
| 地形拖动和停止 | 桌面时首轮转向从 0° 到 30°，反向经过 341°，松手后 15°。手机样本仍有释放惯性，19° 后继续到 38°。稳定取样间的参考栅格可见变化。 | 投影地标在同样的往返拖动中连续移动。1366 和 390 在松手取样后立即维持末次水平位置，静置两次栅格相同。工作台保持已验证的按需调度。 |
| 转盘布局和控制 | 中心实际区域约 593 px 和 318 px，玻璃下是地形。中央可旋转预览，松手吸附，并保持面板。外侧入口有直接跳转语义。 | 中央约 398 px 和 185 px。桌面还有独立的入口说明与最近位置，手机将其放在盘下。外圈是单选项，中央是显式打开入口。基线中央拖动时桌面误导航，手机没有切换预览。 |

参考版的旋转控件支持方向键及 Home。候选的站点可通过键盘选中，地图工具另可俯视、归位和切换目录。自由旋转在本次样本增加了观察角度，选择、阅读完整标题或打开项目都有现有的键盘路径。本轮优先解决会打开错误页面的转盘手势。

## 修复与结果

1366 基线中，一次由中央开始的拖动反向一直停在「项目」，轨迹最后仍在中央按钮内，松手却进入了 `/projects`。390 中相同轨迹保持面板，仍一直停在「项目」。改后中央按下超过 7 CSS px 才进入拖动状态，复用外圈的角度计算、刻度吸附和键盘焦点。即使拖动只经过圆心附近的小范围，松手也保持转盘开启。正常点按、Enter 和无障碍合成点击仍会打开所选工作区。

修复后的 [专项脚本](../../web/tests/visual-comparison.mjs) 在两个宽度均看到「项目 → 阿罗娜 → 笔记」预览，中途和松手后路径始终为 `/`。拖出中央按钮时捕捉仍有效，当前位置更新为「日历」。390 在实际 `touchCancel` 前预览变化，取消后返回「日历」。手指从盘外滑过中央时，选择与地址都维持原值。390×360 中从侧边空白区域纵向滑动了 162 CSS px，中文中心提示和实际滚动均可用。减少动态设置使转子过渡时间为 0。点按、键盘与合成点击分别实际打开项目，Escape 还原触发入口焦点。

修复后日志为 `visual-comparison-candidate-b.log`，包含侧栏焦点修复的组合包复验为 `visual-comparison-candidate-c.log`。证据目录内保留 `1366-dial-centre-drag.png`、`390-dial-centre-drag.png` 和两种尺寸的 `map-drag`、`map-overhead` 对照。候选两端在停止动作后取样的转盘中央栅格均一致。Svelte 检查零错误、零警告，4 项转盘单测通过。触摸与读屏激活分别通过 Chromium CDP 和原生 DOM 合成点击验证，实体触屏和实际读屏器未测。

独立跑既有手机回归时，`pw278` 通过 390 星夜中文及 320 浅色英文。`pw278u`、改动前的地形包和仅修转盘的包均在 390 的同一处失败。项目页从转盘打开全局搜索，再用 Escape 关闭搜索，手机导航按钮未恢复焦点。失败截图为各证据目录内的 `390-failed.png`。日志为 `dial-visual-focus-pw278.log`、`dial-visual-focus-pw278u.log`、`dial-visual-comp-baseline278.log` 和 `dial-visual-comp-278a.log`。另行修复手机侧栏焦点后，组合包 `visual-comparison-build282b-web` 按原断言通过两档，见 `dial-visual-comp-282b.log`。专项中直接用 Escape 退出转盘，桌面和手机焦点都归还入口。

## 复跑

```bash
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n18 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/visual_comparison.py reference visual-comparison-reference-repeat
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n18 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/visual_comparison.py \
  "$ASTERING_LAB_DIR/visual-comparison-build282b-web" visual-comparison-candidate-repeat
flock "$ASTERING_LAB_DIR/interactive.lock" nice -n18 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/workspace_browser.py visual-comp282b dial-visual-phone-repeat chromium --group phone
```

检查已知行为的旧包可加 `--observe` 只记录对照。原样本日志为 `visual-comparison-reference-a.log` 和 `visual-comparison-candidate-a.log`，同名目录内有两种尺寸的本机截图。本轮没有换算真机速率，也未按截图差异推算连续帧数。
