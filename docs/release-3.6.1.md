# Astering 3.6.1 · 从网盘找回餐食照片

## 查看自己保存的图片

- 在「休养生息 → 日常」点「网盘里的餐食照片」，或在「我的网盘」的「上传来源」中选择「休养生息」。从打卡里的任意一张照片也能定位对应文件。
- 在文件详情里打开「餐食打卡」，可返回对应日期的那一餐。记录很多时也能直接定位。
- 既有打卡会自动补齐。手动记录和阿罗娜代记的照片在成功保存后都能从个人网盘找到。日记和网盘共用同一份保存版本，保留当时存下的分辨率、格式和顺序。需要保留手机相机原片时，请单独上传相机原件。
- 移除图片、替换图片或删除打卡后，网盘文件仍在。所有引用解除后，在「未引用」中核对并移入回收站。仍有使用位置时，服务端会阻止回收。好友的打卡权限只允许他们从分享范围内的日记查看照片。
- 有早期加密图片的账号可在网盘打开「早期聊天图片」。这里提供预览、下载和返回原会话。旧图仍随会话管理，删除会话或草稿前请先保存需要留存的图片。

详见[休养生息](wellness.md)、[网盘与项目文件](drive-library.md)和[附件保留规则](attachment-retention.md)。网站更新后，现有 Android 客户端可直接使用。

## 已有站点升级

1. 在 3.6.0 上核对数据库为 18/18。其他版本请先查阅[升级说明](upgrade-3.md)。停写并同时备份数据库、完整文件存储、密钥和配置，验证可以恢复。
2. 先将程序连接到恢复副本和**独立的可写文件目录或对象存储**。预留照片写入、数据库日志及备份所需空间。副本与正式站点不得共用可写目录或对象前缀。
3. 使用 3.6.1 的 `astering migrate up`。迁移 0019 逐张发布并回读打卡图片，核对内容摘要后才提交。未提交的草稿继续按原规则过期。仅运行 SQL 文件不能完成迁移。
4. 确认 `migrate status` 为 19/19，核对 `migrate audit` 和 `doctor`，对照照片内容、顺序及归属。完成演练后，用停写时的最新一致备份执行正式切换。
5. 已存在餐食原件时，直接降级会被拒绝。重新开放前可切回同一停写时点的完整旧环境。开放后须保留新增写入，禁止用旧备份覆盖。

## English

Find saved meal images in **Wellness → Meal photos in Drive** or filter your Drive by upload source. A file’s references take you back to its meal. Existing entries are upgraded automatically. Each meal shares the saved image with the uploader’s Drive. Camera originals may have a different format or resolution. Removing a photo from a meal keeps it in Drive. Once all references are gone, it can be moved to Trash. Journal sharing does not grant access to personal Drive files.

**Earlier chat images** offers read-only access to legacy encrypted attachments from visible messages and drafts. They remain part of the original conversation. Download any you want to keep before removing their last reference.

Upgrade 3.6.0 from schema 18 to 19 with the 3.6.1 executable. Stop writers and verify a matching backup of the database, complete file store, configuration and keys. Rehearse with an independent, writable file store and database. Run `astering migrate up`, then check `migrate status`, `migrate audit` and `doctor`. The migration reads back every saved photo and verifies its digest. Preserve all newer writes after reopening.
