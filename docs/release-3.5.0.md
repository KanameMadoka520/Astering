# Astering 3.5.0 · 一餐多图与共享模型同步

[English](#english) · [餐食记录指南](wellness.md) · [共享连接](ai-connection-sharing.md) · [下载与校验](https://github.com/KanameMadoka520/Astering/releases/tag/v3.5.0)

## 使用变化

- **一顿饭可以有多张照片。** 在「休养生息」里一次多选或分次追加，用箭头调整顺序，也能单独移除。第一张是旧客户端读到的照片。单张原图上限为 30 MiB。保存时逐张上传，失败重试复用已经传好的图片，最后一次性保存整条打卡。
- **整餐只显示一份分析。** 选择「阿罗娜分析」后，支持图片的默认模型会结合描述、数量和常见份量估算。可辨认食物但缺少克重时，说明假设并给出大致范围。首次读图没有区间时再复核一次。无法辨认时保留未估算状态，手填热量始终优先。
- **照片较多也可以分析。** 系统根据模型窗口、照片张数和请求体积平衡分组。服务商明确提示超限时，只拆分超限的部分。汇总会比对不同角度拍到的同一道菜。能看到正在读图、估算、复核或汇总。分批、复核与汇总可能产生多次模型费用。任一组失败都不会发布半份结果。
- **可以从对话直接记餐。** 同一餐可附多张已发到该对话的图片。餐食独立保存照片，删除原会话后仍可查看。普通聊天仍有单次消息的附件限制。
- **共享跟随连接卡片。** 修改模型名称、模型 ID、同一服务的密钥或能力参数后，接收者沿用原有授权、默认连接和模板。正在编辑的连接如果需要改用其他服务地址或协议，可另建连接，或先手动撤销现有授权。删除连接、手动撤销和到期仍然有效。本版不会恢复已撤销的授权。

## 已有站点升级

1. 按[升级说明](upgrade-3.md)停写并备份数据库、配置、密钥和文件，在独立数据库恢复验证。3.4.x 的数据库版本为 16/16。
2. 在副本验证 3.5.0 的 `migrate up`。确认 17/17、`migrate audit` 和 `doctor` 通过，核对既有照片归属、数量和内容，再对生产库执行相同步骤。服务与网页一起更新。
3. 原有照片保留全部字节并排在第一位。不要用 3.4.x 写入新结构。存在已暂存的图片或多图餐食时，0017 会拒绝回退。保留现有数据，使用兼容版本修复。恢复开放后切勿用升级前的备份覆盖新写入。

Android `3.5.0-aster.84` 修复了系统一次返回超过 100 个文件时列表被截断的问题。后台逐个核验读取权限，切换账号或站点时取消尚未完成的选择。已有客户端可在「客户端设置 → 检查更新」中覆盖升级。

## English

**Log several photos per meal.** Pick or append photos, change the order and remove individual shots before saving. Each image can be up to 30 MiB. A retry reuses staged photos, and the journal changes in a single transaction. Arona can also attach multiple photos from the current chat to a meal.

**Get a single estimate.** Arona uses visible portions and typical servings, explains assumptions and takes a second look if the initial image analysis lacks a range. Unrecognizable meals can remain unestimated. Manual calories take precedence. Large sets are processed in balanced groups. A size rejection subdivides the affected group. The final pass compares overlapping views. Multiple model requests may incur additional charges. A failed group never leaves a partial comment.

**Keep model shares in sync.** Changing a model on the same connection preserves grants and template references. To change the service endpoint or protocol, use a separate connection or revoke the shares first. Expiration, explicit revocation and connection removal still apply.

**Upgrade.** Stop writes, back up PostgreSQL, files, configuration and keys, and rehearse recovery and migration on an isolated copy. Apply migration 0017 with `migrate up`, check 17/17, run `migrate audit` and `doctor`, verify the existing photos and update both the service and the web client. Staged uploads or multi-photo entries block a downgrade. Never overwrite new writes with an earlier backup. Android build 84 keeps the full file selection, checks access in the background and cancels pending selections when you switch accounts or servers.
