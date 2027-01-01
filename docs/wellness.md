# 休养生息

从侧栏进入「休养生息」（`/wellness`）。这里的饮食、饮水和睡眠打卡独立于项目、团队和公开主页。记录无需配置模型。截图里的账号、餐食和点评都来自隔离测试环境。

## 记录和回看

- 在「日常」轻点 150、250 或 500 mL 记一次饮水，点「自定」可填其他容量。快捷操作可撤销。设置里的每日饮水目标留空时不评判达标情况。
- 选择早餐、午餐、晚餐或加餐，填写食物和大致份量，或选择一张或多张照片。可继续追加、预览、调整顺序并逐张移除。放大已保存的照片后，可以左右滑动、按方向键或点「上一张」「下一张」。可以自行填写千卡数。切换日期可补记过去的餐食。记录按打卡时的本地日期归档。
- Android 客户端建议升级至 `3.5.0-aster.84`，防止一次选取超过 100 张时后面的照片被截掉。如果系统相册本身限制一次选择的数量，回到编辑器继续追加即可。
- 在「趋势」查看近 7 天、近 30 天、月历和过去 365 天。选择某天，再点「查看当天」回到明细。日均饮水量仅按有饮水记录的天数计算，达标天数按当前个人目标计算。未记录的日子留空。
- 热量优先取手填值，否则使用记录本人为这一版餐食取得的最近一条有效估算。同一餐的多次分析不会叠加，好友点评不会改变你的总量。修改原记录后保留历史点评，旧估算不再计入。覆盖率表示有热量信息的餐数占已记录餐数的比例。

## 在对话里打卡

从「日常」点「让阿罗娜帮我记」。选一个能看图的模型，打开后确认文字草稿，附上照片再发送。新建对话只开放本人的休养生息，按次审核新增和修改，不开放删除或其他业务模块，不改变常用模板。普通聊天的「全权限」模板包含本人的休养生息读写权限。也可在「场景与偏好」中把这个模块设为关闭、只读或读写。会话的总权限、审核和删除设置继续生效。

| 想做的事 | 可以这么说 |
| --- | --- |
| 多图记餐 | 「这几张是同一份午餐，第二张是第一张的近照，饮料只喝了半杯。请合成一条记录。」确认时检查照片和顺序。 |
| 照片记餐 | 「把这张照片记作今天午饭，米饭半碗，另外喝了 350 毫升水。」检查照片、日期和两条记录后再确认。 |
| 更正 | 「刚才那杯水其实是 250 毫升。只改那杯。」 |
| 补睡眠 | 「昨晚 23 点 15 到今天 7 点 30 是夜间睡眠，质量 4 分。」 |
| 回顾 | 「比较近四周和之前四周的饮水和睡眠，指出缺少记录的日子。」 |

照片必须来自这个对话中已经发送的图片。餐食单独保存图片副本，原对话删除后仍可查看。聊天和日记的删除操作相互独立。私密聊天不等于私密打卡，写入后的餐食、照片和饮水按日记的分享设置可见。

## 睡眠

在「睡眠」选择夜间、小睡或其他，填写开始和结束的日期、时间，可另填 1 至 5 分的自评和备注。记录按醒来当天归档。每段 1 分钟至 48 小时，可跨日或连续，不能重叠。按账号时区计算实际时长，遇到时钟跳过或重复的时刻需调整时间。趋势图可切换近 7 天或 30 天。日均时长只统计记录过的日期。

## 复盘

「复盘」可选择日、周、月、季度、年或自选日期，最长 3,660 天。周一开始新的一周，本期截至今天。上期是本期开始前等长的连续日期。点击卡片切换指标，滑动图表或用方向键查看数值。没有打卡的日期不会算成零摄入或零睡眠。

选择时段只在本站查询。点击生成后才会把本人两段时间的汇总、本期最多 32 条餐食文字摘录、偏好和本次重点发给默认模型。不会发送照片、评论或睡眠备注。默认不带睡眠，勾选后仅带统计。复盘保存模型名称、时间、建议和当时的数字快照。修改原始记录不会改写旧复盘，想反映新情况可以按同一时段重做。删除复盘不影响打卡。复盘和睡眠均不进入朋友圈。

## 调用阿罗娜

在「设置」确认自己的默认模型。可以选择均衡饮食、热量与份量、蛋白质搭配、食材多样性或自定义。只有选中自定义时才会附上自己的提示词。固定偏好可写「请分开估算主食、配菜和调味料，缺少份量时告诉我还要补充什么」。请避免写入私密资料，结果可能反映你的偏好。

保存记录后点击「阿罗娜分析」。发起人使用自己的默认连接和偏好，使用共享连接时仍需有效的模型授权。请求只包含本次餐食和分析相关信息，不带入聊天历史、其他打卡和工具权限。支持读图的模型可收到处理后的照片，动图只送首帧。仅文字模型需要可用的文字信息。记录未明确给出份量时，估算可能存在较大偏差。分析结果供记录参考。

如果能认出食物，阿罗娜会从碗碟、数量、包装和描述估计常见份量，说明主要假设并给出大致范围。首次读图没有给出区间时，会再尝试一次。确实无法识别的餐食仍标为未估算，可以补充说明再分析。要区分同一道菜的不同角度和不同人吃的份量，可直接在描述里注明。

多张照片尽量一起分析。大批量会按组处理，模型明确拒绝过大的请求时继续平分，最后对照各组内容合并同一道菜的不同视角。每次分析只保存一条完整评论。读图、复核和汇总都可能单独计费。某组失败、内容变化或权限失效时不会发布不完整的结果。页面显示分析阶段和已处理张数，切页后服务器仍可继续完成已发起的分析。

点评显示发起人、实际模型、日期、是否读图、热量区间和建议。请求失败时不会发布一条虚假结果。发起人可直接删除自己的评论，也可在「设置 → 我的评论」中删除。即使已失去原记录的访问权，仍可删除自己发起的评论。

## 可见范围

| 你的操作 | 谁可以看到或使用 |
| --- | --- |
| 尚未添加好友 | 只有你能在应用内查看，项目成员和站点管理员不会自动获得查看资格 |
| 在「设置」按完整登录用户名查找并确认分享 | 对方能按人查看你过去及之后的饮食和饮水打卡、照片和你发布的评论，也可评论。此操作不开放模型密钥、个人目标或提示词 |
| 双方互相添加 | 「朋友圈」默认一起显示自己和互相开放的好友。单向分享仍可在人员列表里单独查看 |
| 额外勾选「允许对方请阿罗娜分析我的餐食」 | 对方主动点击时，相关餐食和照片可能发送给对方的模型服务。此选项默认关闭 |
| 好友对你的记录留言或请阿罗娜分析 | 只有你和该好友可见这条评论。其他好友看不到两人之间的交流 |
| 取消分享 | 立即停止对方后续读取和分析，已有评论保留。反向授权独立，已经查看或发给外部模型的内容无法收回 |

分享保持有效直至手动撤销。删除打卡会解除该记录的照片引用并删除关联评论。自己的网盘保留已保存的图片，分享对象无法再从这条打卡打开图片。服务器备份应同时保管数据库、文件和密钥。

## 在网盘管理餐食照片

- 点「日常 → 网盘里的餐食照片」查看自己的全部餐食图片。每张照片旁也有「在网盘查看」，可单独定位。
- 在「我的网盘」的「上传来源」选「休养生息」。点击文件详情里的「餐食打卡」会打开对应日期和记录。好友可以在分享范围内看图，只有你能使用自己的网盘入口。
- 每张照片成功保存后，日记和网盘共用同一份保存版本。手动记录、手机拍照和阿罗娜代记使用相同的归属规则。原聊天附件独立管理，打卡使用转换后的图片时，两者的分辨率、格式和大小可能不同。
- 换图或删除记录只解除对应引用。如需彻底清理，在「网盘 → 未引用」中核对图片，移入回收站后再确认永久删除。如果还有任务等其他引用，先从使用位置解除关联。

## 照片和动图

手动记录不设每餐固定张数上限。保存时每张单独上传，失败时保留同一草稿中已经上传的照片。未提交的照片仅可由上传者使用，24 小时后失效并由后台清理。聊天使用已有的每轮 16 张附件额度。工具更新用新图依次替换前面的照片，其余旧图仍保留，手动编辑可逐张删除。

单张图片原件上限为 30 MiB（31,457,280 字节），站点可为网盘等文件配置更低限额。常见手机 8 位和 10 位 HEIC / HEIF 静态照片可以直接选取，实际解码依据文件内容。支持旋转信息。服务器限制静图不超过 5,000 万像素且最长边不超过 16,384 像素。多帧 HEIF 序列和实况视频不在此范围。

浏览器能处理时优先本机转换。需要本站协助预览时，通过登录后的 `/api/v2/media/convert-photo` 传输，转换接口不留存原图。手动餐食保留最长边 1600 像素的去元数据 JPEG。超过 2 MiB 的餐食照片会在分析时生成更小的模型副本，打卡里保存的照片保持不变。阿罗娜直接上传的 HEIC 或从网盘选入的 HEIC 使用最长边 4096 像素的 JPEG 聊天副本。要留存相机原件，先传到网盘或作为任务附件，下载时可取回原图。

GIF、APNG 和动画 WebP 在限制内保留原件，不经单帧画布转换。动图可能含有原文件中的元数据，分享前请自行确认。

头像、任务附件、封面和网盘缩略图会保留动画。解码器限制帧数、尺寸和总像素，缩略图还受输出体积限制。超过预览预算的图片可能无法生成预览，小型内嵌审阅图可能使用静帧。已被旧版转换成静态图片的文件需要重新上传原动图。

## 部署与验证

服务端和网页一起更新。先停写并验证可恢复的备份，再用新版本执行 `astering migrate up`。迁移 `0014_wellness` 和 `0015_wellness_rest` 分别建立餐饮及睡眠复盘表，不预置账号关系。`0017_wellness_gallery` 为已有照片分配稳定标识并保留原字节，建立独立的暂存区。`0019_wellness_drive` 将已保存的餐食照片逐张写入上传者的网盘，保留照片标识和顺序并核对摘要。参见[迁移和备份](release-3.6.1.md#已有站点升级)。若有反向代理，需给 30 MiB 的文件预留 multipart 头部空间。兼容旧版 Base64 数据可将请求体上限设为 42 MiB。已有打卡、偏好、分享关系或评论时禁止回退删除这些表。[迁移说明](../server/migrations/README.md) · [浏览器缓存](browser-cache.md)

接口位于 `/api/v2/wellness`。每次向 `POST /photo-uploads` 发送一个 `file`，将返回的 ID 和保留的旧图 ID 按顺序写入 `photo_ids`。更新时省略这个字段可保留所有照片，显式传空数组可清空照片。`DELETE /photo-uploads/{id}` 可取消本人暂存。`GET /entries/{id}/photo?photo_id=…` 按原授权取图，省略 `photo_id` 返回第一张。分析可附带 `follow: true` 和模型绑定，收到 HTTP 202 后用完全相同的正文和 `client_id` 继续等待，直到 201 或明确错误。没有开启跟踪的旧客户端保留原行为。

可在隔离环境运行 `tools/rewrite/wellness_http.py`、`wellness_camera_http.py`、`wellness_agent_http.py --heic`、`wellness_review_http.py`、`wellness_browser.py` 与 `animated_images_browser.py`。浏览器测试需要构建后的站点路径和新的实验输出目录，使用本地模拟模型和临时账号。

## English

Open **Wellness** in the sidebar. Log a drink, add a meal with text or photos, and review the last seven days, 30 days, a calendar month or 365 days. Add and reorder photos before saving. Swipe, use the arrow keys or select **Previous** or **Next** to browse the enlarged photos. The daily water target is optional. Only recorded days count toward average water intake. Manual calories override estimates. Each meal contributes at most one estimate, from its owner's current revision.

Use **Settings** to choose your focus or custom instructions. **Ask Arona** uses the caller's default connection and preferences. An image-capable model can receive the photo or the first frame of an animation. Estimates are approximate. Comments show the initiator, model and time. The initiator can remove a comment, including via **My comments** after access ends.

Your journal is private by default. Share by exact username to grant access to past and future meal and water entries and meal photos. Each person grants access independently. The circle combines mutual friends. One-way shares are available in the person picker. Enabling analysis separately allows the recipient to send a meal to their own provider. A friend's comment is visible only to the author and that friend. Revocation prevents further access but cannot retract data already delivered.

**Log with Arona** opens a draft for a new conversation with journal access only. Pick a vision model for pictures. Review the proposed changes before saving. The Full access profile for ordinary chat includes read and write access to your journal. You can also set the Wellness module to off, read-only or read and write in Scenarios and preferences. A meal keeps its own picture when the conversation is removed.

**Sleep** groups nighttime rest and naps by wake date. **Reviews** compares a day, week, month, quarter, year or custom range of up to 3,660 days to the preceding period of the same length. Only days logged for that metric enter its average. Sleep and reviews remain private. Generation uses your model, both sets of totals, up to 32 short meal samples, preferences and focus. Sleep statistics require an explicit choice. Photos, comments and sleep notes are excluded. Deleting a review keeps the journal.

The meal editor stages pictures separately, then saves the entire ordered gallery atomically. Unused uploads expire after 24 hours. The editor has no fixed per-meal count. Chat follows its 16-attachment limit per turn. Arona uses visible portions or explains a typical-serving assumption. A missing range can trigger one more look. Large batches are split and reconciled as a single meal. Additional model calls may cost extra. A failed group never becomes a partial comment. Progress requests reuse the same request ID.

Images may be up to 30 MiB each. Supported HEIC and HEIF stills become JPEGs for chats and meals. Photos larger than 2 MiB get a smaller copy for analysis without changing the saved journal photo. Use Drive or task attachments for the original camera file. Allow multipart overhead and up to 42 MiB per request for older Base64 uploads at your reverse proxy.

Before upgrading, pause writes, verify a restorable backup, and run `astering migrate up` with the new service. Deploy the matching web client. Migrations `0014_wellness` and `0015_wellness_rest` grant no access and refuse to remove tables containing journal data. Migration `0017_wellness_gallery` keeps the existing bytes as the first image and blocks downgrades that would lose pending or additional images.
