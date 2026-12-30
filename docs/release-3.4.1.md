# Astering 3.4.1 · 看板上的图片更稳定

[English](#english) · [浏览器缓存与私人图片](browser-cache.md) · [下载与校验](https://github.com/KanameMadoka520/Astering/releases/tag/v3.4.1)

## 使用变化

- **切回项目时背景保持显示。** 页面在后台确认访问权限和图片版本。背景没有变化时，继续显示原来的图片。
- **打开任务也能复用封面。** 收藏项目、勾选清单或编辑正文时，未改动的插图可以留在原位。任务卡片、详情和正文里同时使用的一张附件预览只需读取一次。
- **来回找卡片更顺手。** 看板预估高度时计入封面，保留少量刚看过的卡片和上一个带图的栏目。项目卡片网格也能在短距离滚动后复用图片。
- **星图和休养生息。** 星图正文未变时，更新条目信息可以保留插图。餐食照片有独立的内容标记，修改文字不再让浏览器下载同一张照片。

刷新页面时，浏览器可能仍会发送图片请求。服务器先验证权限，再按内容是否改变决定是否返回图片。撤销共享后，旧的内容标记不能用于读取照片。新版本不需要手动清空缓存。

## 已有站点升级

1. 按[升级说明](upgrade-3.md)停写，备份数据库、文件和配置并验证恢复。3.4.0 和 3.4.1 均使用 16/16 数据库结构。早期版本请先检查待执行的迁移。
2. 核对校验值并一起替换服务和网页。检查 `migrate status`、`migrate audit` 和 `doctor`，再验证项目、附件和共享权限。
3. 从 3.4.0 升级后如需回退，可切回原镜像和网页，继续使用当前数据库与文件。保留上线后的写入。

## 安装包

| 文件 | 用途 |
| --- | --- |
| `astering-v3.4.1-linux-amd64.docker.tar.gz` | 可用 `docker load` 导入的公开镜像 |
| `astering-v3.4.1-compose.tar.gz` | [Docker Compose 首次部署](../deploy/standalone/README.md) |
| `astering-v3.4.1-linux-amd64.tar.gz` | 原生程序、网页及组件清单 |
| `astering-v3.4.1-source.tar.gz` | 对应提交的源码，参见[构建说明](build-3.md) |
| `astering-v3.1.0-aster.83-android.apk` | 原签名 Android 83，已安装的客户端可直接加载更新后的网页 |
| `SHA256SUMS` | 以上文件的 SHA-256 校验值 |

## English

Astering 3.4.1 keeps unchanged project backgrounds and task images in place when you return to a tab, favorite a project, open a task or edit a checklist. The board accounts for cover height and keeps a small number of recent cards for quick return trips. The project grid also retains nearby images.

Compass can reuse illustrations when only entry metadata changes. Editing meal text no longer invalidates the photo. The server verifies access before every conditional response. An old image tag cannot restore revoked access.

Back up the database, files and configuration and verify the restore before switching the server and web client together. Version 3.4.0 already uses schema 16/16. No additional migration or Android update is needed for this patch. Preserve all new writes if you roll back to the previous image.
