# 休养生息

从侧栏进入「休养生息」（`/wellness`）。这里的饮食和饮水打卡独立于项目、团队和公开主页。记录无需配置模型。截图里的账号、餐食和点评都来自隔离测试环境。

## 记录和回看

- 在「日常」轻点 150、250 或 500 mL 记一次饮水，点「自定」可填其他容量。快捷操作可撤销。设置里的每日饮水目标留空时不评判达标情况。
- 选择早餐、午餐、晚餐或加餐，填写食物和大致份量，或附一张照片。可以自行填写千卡数。切换日期可补记过去的餐食。记录按打卡时的本地日期归档。
- 在「趋势」查看近 7 天、近 30 天、月历和过去 365 天。选择某天，再点「查看当天」回到明细。日均饮水量仅按有饮水记录的天数计算，达标天数按当前个人目标计算。未记录的日子留空。
- 热量优先取手填值，否则使用记录本人为这一版餐食取得的最近一条有效估算。同一餐的多次分析不会叠加，好友点评不会改变你的总量。修改原记录后保留历史点评，旧估算不再计入。覆盖率表示有热量信息的餐数占已记录餐数的比例。

## 调用阿罗娜

在「设置」确认自己的默认模型。可以选择均衡饮食、热量与份量、蛋白质搭配、食材多样性或自定义。只有选中自定义时才会附上自己的提示词。固定偏好可写「请分开估算主食、配菜和调味料，缺少份量时告诉我还要补充什么」。请避免写入私密资料，结果可能反映你的偏好。

保存记录后点击「阿罗娜分析」。发起人使用自己的默认连接和偏好，使用共享连接时仍需有效的模型授权。请求只包含本次餐食和分析相关信息，不带入聊天历史、其他打卡和工具权限。支持读图的模型可收到处理后的照片，动图只送首帧。仅文字模型需要可用的文字信息。记录未明确给出份量时，估算可能存在较大偏差。分析结果供记录参考。

点评显示发起人、实际模型、日期、是否读图、热量区间和建议。请求失败时不会发布一条虚假结果。发起人可直接删除自己的评论，也可在「设置 → 我的评论」中删除。即使已失去原记录的访问权，仍可删除自己发起的评论。

## 可见范围

| 你的操作 | 谁可以看到或使用 |
| --- | --- |
| 尚未添加好友 | 只有你能在应用内查看，项目成员和站点管理员不会自动获得查看资格 |
| 在「设置」按完整登录用户名查找并确认分享 | 对方能按人查看你过去及之后的全部打卡、照片和你发布的评论，也可评论。此操作不开放模型密钥、个人目标或提示词 |
| 双方互相添加 | 「朋友圈」默认一起显示自己和互相开放的好友。单向分享仍可在人员列表里单独查看 |
| 额外勾选「允许对方请阿罗娜分析我的餐食」 | 对方主动点击时，相关餐食和照片可能发送给对方的模型服务。此选项默认关闭 |
| 好友对你的记录留言或请阿罗娜分析 | 只有你和该好友可见这条评论。其他好友看不到两人之间的交流 |
| 取消分享 | 立即停止对方后续读取和分析，已有评论保留。反向授权独立，已经查看或发给外部模型的内容无法收回 |

分享保持有效直至手动撤销。删除打卡会同时删除关联照片和评论。个人记录存放于自托管数据库。服务器和数据库备份仍须由可信人员管理。

## 照片和动图

静态餐食照片在上传前缩放，原图最大 24 MiB，每条记录的图片存储上限为 2 MiB。GIF、APNG 和动画 WebP 在限制内保留原件，不经单帧画布转换。动图可能含有原文件中的元数据，分享前请自行确认。

头像、任务附件、封面和网盘缩略图会保留动画。解码器限制帧数、尺寸和总像素，缩略图还受输出体积限制。超过预览预算的图片可能无法生成预览，小型内嵌审阅图可能使用静帧。已被旧版转换成静态图片的文件需要重新上传原动图。

## 部署与验证

服务端和网页一起更新。先停写并验证可恢复的备份，再用新版本执行 `astering migrate up`。迁移 `0014_wellness` 新增五张表和两条序列，不预置任何生产账号关系。已有打卡、偏好、分享关系或评论时禁止回退删除这些表。[迁移说明](../server/migrations/README.md) · [浏览器缓存](browser-cache.md)

接口位于 `/api/v2/wellness`。可在隔离环境运行 `tools/rewrite/wellness_http.py`、`tools/rewrite/wellness_browser.py` 与 `tools/rewrite/animated_images_browser.py`。浏览器测试需要构建后的站点路径和新的实验输出目录，使用本地模拟模型和临时账号。

## English

Open **Wellness** in the sidebar. Log a drink, add a meal with text or a photo, and review the last seven days, 30 days, a calendar month or 365 days. The daily water target is optional. Only recorded days count toward average water intake. Manual calories override estimates. Each meal contributes at most one estimate, from its owner's current revision.

Use **Settings** to choose your focus or custom instructions. **Ask Arona** uses the caller's default connection and preferences. An image-capable model can receive the photo or the first frame of an animation. Estimates are approximate. Comments show the initiator, model and time. The initiator can remove a comment, including via **My comments** after access ends.

Your journal is private by default. Share by exact username to grant access to past and future entries and photos. Each person grants access independently. The circle combines mutual friends. One-way shares are available in the person picker. Enabling analysis separately allows the recipient to send a meal to their own provider. A friend's comment is visible only to the author and that friend. Revocation prevents further access but cannot retract data already delivered.

Before upgrading, pause writes, verify a restorable backup, and run `astering migrate up` with the new service. Deploy the matching web client. Migration `0014_wellness` creates no grants. It refuses to remove tables that contain journal data.
