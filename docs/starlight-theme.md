# 星辰主题

从 `v2.7.1-aster.53` 起，Astering 提供独立的 **星辰（Starlight）** 深色主题。它在近黑色背景上放置稀疏星点与淡星座线，保留正文、任务卡片、表单及弹窗的实色表面。星空属于背景，不能妨碍阅读、点击或任务状态的辨认。

## 开启与保存

在 3.3 中进入 **设置 → 通用设置**，选择 **星辰** 并保存。头像菜单的快捷切换也使用同一份账号设置。选「跟随系统」后，各设备按自己的浅色或深色设置显示。项目和星图自定义背景依然优先。

浏览器仅在登录信息加载前使用启动提示。读取账号后，已保存的账号设置优先。旧版本地记录只有在能确定所属账号，且账号没有设置过配色时才会补入。详见[偏好云同步](preference-sync.md)。

## 视觉与已有页面

- **底色与文字**：近黑夜色、蓝灰表面与浅灰文字。边框、次要说明和控件沿用共享 token，避免每个页面另造一套主题。
- **背景**：本地原创 SVG 中的静态星点、淡星座线及少量暖黄／浅青光点，叠加两层很淡的径向光晕。手机使用更疏的图案比例；背景没有鼠标跟踪、闪烁或持续动画。
- **任务与记录**：既有项目背景、星图空间图片仍在自己的层级显示，不被全站星空覆盖。图片上原有的遮罩和内容表面继续决定可读性。
- **阿罗娜**：完整对话页仅在阅读区外侧留出星空，正文、输入区和悬浮窗口保持实色，不让图案穿过长篇内容。
- **打印与快速添加**：全站星辰 token 和背景仅用于屏幕；打印沿用现有打印配色。桌面快速添加窗口保留透明背景，不被全局星空填满。
- **强制颜色**：系统强制颜色模式下去掉全局和对话页的装饰背景，由系统的高对比显示规则处理内容。

星辰主题不改变用户的品牌头像、阿罗娜角色图或个人账户头像。小星版品牌的设计、深浅色和平台图标规则见[品牌素材](brand-identity.md)。

## 实现与性能边界

入口在 [GeneralSettingsForm.vue](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/views/user/settings/GeneralSettingsForm.vue)，账户设置类型在 [userSettings.ts](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/helpers/userSettings.ts)。[useColorScheme.ts](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/composables/useColorScheme.ts) 只计算共享状态，[App.vue](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/App.vue) 负责统一应用主题和更新外观提示；[index.html](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/index.html) 的启动脚本只负责尽早恢复提示，不产生第二套持续主题状态。

样式位于 [starlight.scss](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/styles/theme/starlight.scss)，星点为 [starlight-stars.svg](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/assets/starlight-stars.svg)。素材随构建产生内容哈希资源，使用现有[静态缓存策略](browser-cache.md)，不从外站获取背景、不增加新的运行服务或依赖。

静态 SVG 与渐变仍需浏览器绘制，不应声称“零成本”或保证所有设备的帧率。这里避免的是常驻 Canvas、逐帧遍历星点、动画循环和重复请求；验收应查看实际构建体积、桌面与小屏渲染、滚动及交互，而非只确认 CSS 类存在。

## 设计参考与维护

背景层次参考了 [docs.bulai.app](https://docs.bulai.app/) 的实际暗色页面：近黑底、稀疏光点、细淡连线与克制光晕。Astering 的 SVG 图案与主题实现为本项目重新制作，没有复制该站素材、脚本或品牌。参考站的动态效果没有作为本站运行时依赖。

维护主题时验证保存与重新加载、原有浅色／深色／跟随系统的恢复、首次路由加载竞态、中英文和手机布局，以及项目／星图自定义背景、打印和快速添加窗口。涉及共享控件说明时同时检查 `aria-describedby` 能关联帮助与错误信息。真实测试结果按发布记录保存，本文不代表未来改动已经通过验收。
