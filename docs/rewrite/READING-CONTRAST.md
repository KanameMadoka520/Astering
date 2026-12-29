# 常用页面的三主题阅读和键盘可辨认度

以 `7e6a4c2f1` 的 `pw317wp` 为冻结对照。单个引擎为一个独立临时库，跨主题、视口和模块使用同一组合成数据。三个引擎写入完全相同的任务时间、优先级、主题文章和正文。主题通过真实账户偏好写入，新的浏览器上下文冷加载后校验生效的 `data-tone`。亮、暗、星辰主题都在 320×768 和 1366×850 检查。账户和浏览器均使用上海时区，Chromium 与 WebKit 窄屏开启触屏仿真。字号使用原产品设置。

| 模块 | 实际打开和检查 |
| --- | --- |
| 笔记 | 空搜索的提示文字、已保存标题的输入框、真实 Markdown 预览及当前页签、笔记信息的次级字、永久删除的说明/计数/危险操作文字，Tab 按钮在操作中可见。危险对话框用取消退出。 |
| 星图 | 真实书库空搜索、文章正文、分类、标签、时间与引用，键盘进入阅读偏好后量测下拉表单与标签，再用 Escape 关闭。 |
| 日历 | 从冷链接打开同项目同日期的真实三日安排，量测时区、选中日期、事件标题及时间、输入日期和项目筛选。根据宽度直接使用工具栏或实际打开筛选面板。 |
| 项目记录 | 从冷链接打开同一项目的十月记录，量测时区、副标签、选中视图、活动日期、空搜索和项目筛选。键盘 Tab 焦点落在选中的日期。 |

## 量测口径

正文、表单值、占位字及状态文字以有效前景与背后的合成背景计算 sRGB 相对亮度比。普通文字门槛为 4.5:1，至少 24px 的普通字或至少 18.67px 的粗体大字为 3:1。占位字读取浏览器的 `::placeholder` 颜色与透明度。半透明的字和底分别按祖先的背景和节点透明度合成。

键盘检查用真实 Tab 从前一站进入目标，核对最终活跃元素和 `:focus-visible`；轮廓和所在背景按 3:1 检查。对比值和截图共同核查焦点所在位置及其是否被视口裁掉。选中提示根据实际底色和变化的边缘记录，表单边框按实际邻底记录。存在另一个空间或形状线索的边框、图像背景、阴影等难以用统一归因的样本标为待核，数值低的可读文字保留失败。

星辰主题露出星空背景的时区文字另用实际截图取色。测量时临时隐藏采样文字和图标，保留其位置和背景，选包围盒内的最低比值作保守量测。正常画面恢复后才留存验收截图。渐变、图片、状态联合线索与边框是否是唯一控件提示需人工看图。该方法覆盖表中采样点，实体 WebView、强制色、辅助功能字号以及显示器端的表现另行验收。

## 冻结版发现

`pw317wp` 的 Vite 清单 SHA-256 为 `72ffa6d9e2d0a7753dd7342bf1613fa15d0816d3b1fa1591c5b8b1a431a35766`，`index.html` SHA-256 为 `169acab45ecfbd69ddadc1c17b4d1294e99687c3d76e3caa3b3013994f0505a3`。`opt304` SHA-256 为 `1480bd37adc66f68d9e84e96f04132cec1d342b1423de98dedc9726076cfd648`。

三个搜索框沿用的浏览器默认颜色在不同主题上出现 24 个普通字号失败。Chromium 暗色和星辰六个点各自失败，WebKit 与 Firefox 均在亮色各有六处失败。两宽的结果一致，三个模块的各主题比值也一致。修复将笔记、星图、项目记录这三处搜索的占位字使用页面已有次级文字色，显式使用不透明的文字。

| 浏览器 | 冻结版亮色 | 冻结版暗色 | 冻结版星辰 | 候选版亮色 | 候选版暗色 | 候选版星辰 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | 4.608 | **3.171** | **3.441** | 7.115 | 8.375 | 9.379 |
| WebKit | **2.350** | 6.216 | 6.745 | 7.115 | 8.375 | 9.379 |
| Firefox | **3.854** | 4.947 | 5.155 | 7.115 | 8.375 | 9.379 |

粗体为低于 4.5:1 的实测。输入框中的实际提示通过截图检查，窄屏相同控件的字段宽度和图标未改变。 [Chromium 笔记暗色修复前](/opt/astering/worklogs/a3/reading-contrast-sol-before-chromium/320-dark-notes-search.png) · [修复后](/opt/astering/worklogs/a3/reading-contrast-sol-repaired-chromium/320-dark-notes-search.png) · [Chromium 项目历史暗色修复前](/opt/astering/worklogs/a3/reading-contrast-sol-before-chromium/320-dark-history-search.png) · [修复后](/opt/astering/worklogs/a3/reading-contrast-sol-repaired-chromium/320-dark-history-search.png)

WebKit 亮色的星图搜索是冻结版最低值。 [修复前](/opt/astering/worklogs/a3/reading-contrast-sol-before-webkit/320-light-compass-search.png) · [修复后](/opt/astering/worklogs/a3/reading-contrast-sol-repaired-webkit/320-light-compass-search.png)

## 修复验收

`reading-contrast-sol-repaired` 在 `7e6a4c2f1` 上仅叠加三处占位字样式，使用相同的 `opt304`。Vite 清单 SHA-256 为 `a5f269ce9f015f941b34a4538826ce0cb6938ee1440f82be23a3056f4c483b09`，`index.html` SHA-256 为 `36087f1baca3204629bc6e3aa9682e7aa79b51e5dbfa8c93ebf0778ede15a478`。

三个引擎各完成 24 个场景，共 72 个场景、54 个占位字样本和 108 个实际 Tab 焦点。占位字最低 7.115:1，键盘轮廓最低 6.491:1。桌面星辰主题下的项目记录时区是测到的最低普通字号文字，Chromium 4.665:1、WebKit 4.719:1、Firefox 4.732:1。候选三组进程均退出 0，无浏览器页面错误或文字、焦点硬失败。隔离源码构建及 Svelte 检查退出 0，Svelte 检查无警告。 [Chromium](/opt/astering/worklogs/a3/reading-contrast-sol-repaired-chromium/verification.json) · [WebKit](/opt/astering/worklogs/a3/reading-contrast-sol-repaired-webkit/verification.json) · [Firefox](/opt/astering/worklogs/a3/reading-contrast-sol-repaired-firefox/verification.json) · [退出码与构建日志](/opt/astering/worklogs/a3/reading-contrast-sol)

### 窄屏搜索提示

对比度修复后的 WebKit 320 英文截图仍有两处截字。笔记完整提示需要 171.5px，可用宽度 171px，画面显示“Search titles and te”。星图需要 122.1px，可用宽度 104px，画面显示“Title or con”。项目记录的“Search projects”需要 123.9px，有 198px 可用。旧提示在 390 和 1366 两种宽度的中英文检查均完整。 [320 笔记截图](/opt/astering/worklogs/a3/reading-contrast-sol-layout-a-webkit/320-light-en-notes-search.png) · [320 星图截图](/opt/astering/worklogs/a3/reading-contrast-sol-layout-a-webkit/320-light-en-compass-search.png) · [18 项初测及宽度](/opt/astering/worklogs/a3/reading-contrast-sol-layout-a-webkit/verification.json)

笔记容器小于 360px 时显示“Search notes / 搜索笔记”，星图搜索框小于 150px 时显示“Find text / 搜索星图”。搜索框的名称保留，完整范围通过提示标题提供给鼠标悬停和辅助技术。测试核对实际提示、无障碍描述和按计算字体测得的字宽，并要求在输入区域为浏览器自带的搜索装饰留出 12px。WebKit 的 320 英文修复后，笔记提示余量为 66.6px，星图为 34.6px。 [笔记修复后](/opt/astering/worklogs/a3/reading-contrast-sol-final-layout-webkit/320-light-en-notes-search.png) · [星图修复后](/opt/astering/worklogs/a3/reading-contrast-sol-final-layout-webkit/320-light-en-compass-search.png) · [320 中文星图](/opt/astering/worklogs/a3/reading-contrast-sol-final-layout-webkit/320-light-zh-CN-compass-search.png) · [390 英文笔记](/opt/astering/worklogs/a3/reading-contrast-sol-final-layout-webkit/390-light-en-notes-search.png)

同一冻结源码上的 `reading-contrast-sol-final` 加上窄屏修改。Vite 清单 SHA-256 为 `1a23672e3e5ad62f739b2148684ce523173e86c66f61aba463773b51652caa46`，`index.html` SHA-256 为 `68ee76c71bbc4378c32f4313132e5b3d324ec439b887e7bf76063da6f5e9ed39`。

三引擎各完成中英三宽的 18 个搜索用例，合计 54 项，均退出 0。下表为 320 英文实测余宽，单位为 CSS px。全组最小余宽是 17.6px。 [Chromium](/opt/astering/worklogs/a3/reading-contrast-sol-final-layout-chromium/verification.json) · [WebKit](/opt/astering/worklogs/a3/reading-contrast-sol-final-layout-webkit/verification.json) · [Firefox](/opt/astering/worklogs/a3/reading-contrast-sol-final-layout-firefox/verification.json)

| 浏览器 | 笔记 | 星图 | 项目记录 |
| --- | ---: | ---: | ---: |
| Chromium | 64.6 | 34.6 | 74.1 |
| WebKit | 66.6 | 34.6 | 74.1 |
| Firefox | 60.6 | 24.6 | 74.1 |

最终包的三主题双宽全流程在 Chromium 和 Firefox 均退出 0。WebKit 的两次同页快速整页导航均完成 24 个场景且无文字或焦点失败，但第一次在 1366 亮色进入日历时收到一个 Fetch 页面错误，第二次在 1366 星辰进入项目记录时收到同类错误，两次均保留退出 1。第二次记录到其他场景的旧页面脚本与通知请求取消，报错场景没有对应的 Playwright 请求失败事件。 [Chromium](/opt/astering/worklogs/a3/reading-contrast-sol-final-full-chromium/verification.json) · [Firefox](/opt/astering/worklogs/a3/reading-contrast-sol-final-full-firefox/verification.json) · [WebKit 首轮](/opt/astering/worklogs/a3/reading-contrast-sol-final-full-webkit/verification.json) · [WebKit 同序复测](/opt/astering/worklogs/a3/reading-contrast-sol-final-recheck-webkit/verification.json)

WebKit 使用同一构建及会话，每个模块从独立标签页冷载时，24 个场景全部完成，退出 0，无页面错误、请求失败或数值失败。最后一次采用原同页顺序也完成 24 项并退出 0，记录到一次公共事件脚本取消且无页面错误。保留之前两次失败，Fetch 错误的具体请求来源尚未确定。隔离源码的最终 Svelte 检查退出 0，0 错误、0 警告。 [WebKit 独立标签页](/opt/astering/worklogs/a3/reading-contrast-sol-webkit-isolated-audit/verification.json) · [WebKit 同序通过](/opt/astering/worklogs/a3/reading-contrast-sol-webkit-shared-audit/verification.json) · [类型检查](/opt/astering/worklogs/a3/reading-contrast-sol/type-final.log)

## 独立研判的控件边缘

项目筛选、日期、星图偏好下拉框的静止边缘常达不到 3:1，亮色星图下拉边缘为 1.682:1，暗色日历项目筛选边缘为 2.238:1，星辰日历日期边缘为 2.096:1。三类控件仍显示当前值及原生箭头或日期格式，键盘聚焦时另有明显轮廓。笔记标题输入框与周围同底，静止边缘可低至 1:1，键盘使用已有聚焦样式。待核样本都留在 JSON；本次统一了搜索提示字，表单边缘保留独立研判。

项目记录的星辰主题页签以选中底色、高亮竖线和 `aria-current="page"` 标明当前视图。相邻页签下方透出星空，边缘比值保留待核。 [1366 星辰项目记录与焦点](/opt/astering/worklogs/a3/reading-contrast-sol-repaired-chromium/1366-stars-history-date-focus.png)

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=opt304
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/reading_contrast.py pw317wp reading-contrast-own-webkit webkit
```

可指定 `--theme light|dark|stars`、`--width 320|390|1366` 或 `--view notes|compass|calendar|history` 复查单项。加上 `--search-layout` 检查三页搜索框，默认使用亮色，覆盖 320、390、1366 的中英文。默认在同一标签页跨文档导航，`--isolated-pages` 为每个模块新开标签页。每次使用未存在的证据名。JSON 区分通过、失败和待核。页面错误、文字、焦点和提示截字检查失败均使进程退出 1。该测试只连接隔离回环服务，页面检查期间不修改业务记录。

## 2026 年 12 月 29 日 · 日期与笔记标题可编辑边缘

WebKit 的原生日历日期输入没有绘出图标。原静态边缘对比度在亮、暗、星辰主题为 1.682、1.957、2.096。笔记标题输入与纸面同色。选择和筛选框保留原生三角箭头等可辨识线索。本轮只调整日期输入边色和可编辑标题的内轮廓，不替换系统强制色或焦点样式。

先在 `pw335aqa` 与 `opt324` 跑 24 组常规检查，再用同一网页注入局部样式作 12 组对照。最终用 `pw336e` 直接加载编译后样式，清单 SHA-256 `6fcd295a9fbcb941da442d89e6db2f345b96f86051fdfc8e71f4f6bec2c9e71a`。320 和 1366 两宽、三主题、两控件 12 组通过。静止时对比度依次为 5.164、6.907、7.495，Tab 聚焦为 7.085、9.275、11.495。日期改动后地址与选中日一致。笔记标题临时编辑再还原，没有向业务端写入。记录 3 次附带请求取消，无页面异常。

私有复验材料位于 `edge335-sol.d/README.md`、`reading-contrast-edge336-compiled/verification.json` 和同目录截图。这里检查的是所述控件，未给全站其他元素作对比度推断。
