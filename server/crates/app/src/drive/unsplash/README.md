# Unsplash 项目背景

对应 SDK 065–067、167。关闭提供商时，已有项目背景沿用本地图片和作者信息。服务端不会因为查看一张旧背景而开启外部连接。所有旧版配置键保留 VIKUNJA_ 前缀兼容，优先使用 ASTERING_。

| 配置 | 作用 |
|---|---|
| `ASTERING_BACKGROUNDS_ENABLED` | 项目背景总开关，默认 true |
| `ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_ENABLED` | 外部图库开关，默认 false。启用时须同时设置以下两项 |
| `ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_ACCESSTOKEN` | 只在服务端向 API 主机提交的 Client-ID |
| `ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_APPLICATIONID` | 查看图片时随照片编号发送的应用标识 |

## 客户端契约

- 检查 `/api/v2/info` 的 `enabled_background_providers`。以 `unsplash` 为准，上传开关相互独立。
- 搜索、原始预览和缩略图只接受有效个人会话。默认壁纸目录一页 25 项，指定 q 时将搜索词送往提供商。分页总数沿用 .81，total 是本页行数。空查询只缓存最近 4 页公共目录一小时，不缓存关键词或个人信息。最近 256 条公共图片资料缓存 10 分钟。
- 预览经同站代理，路径使用条目的 id。代理在重新验证会话后才返回个人缓存响应和 ETag，保留 .81 的 image/jpg 媒体类型。只对 api.unsplash.com 发送 Client-ID，图片固定使用 images.unsplash.com。浏览回执使用 views.unsplash.com，异步发送、最多 16 个并发，失败不阻塞本地已存图片。仅传应用标识和照片编号。
- PUT `/api/v2/projects/{project}/backgrounds/unsplash` 仅信任选定的照片 id。忽略客户端给出的来源、作者和模糊图。图片、下载回执及作者信息来自核准的服务地址。上传、图库与网盘设置沿用 [If-Match 约定](../README.md)。获取图片前及提交前均复核项目写权限和版本，冲突返回 412。
- 项目使用独立原件，不在个人网盘制造重复上传。切换或解除背景后，只在提交后尝试回收。仍由另一个项目、任务、历史快照等引用的图和作者信息保留。最后一份历史快照删除时重新核验引用。
- 外部请求最多等待 3 秒进入 6 个处理槽，含域名解析在内每次请求限时 10 秒，无代理、自动重试或重定向。元数据最多 1 MiB，缩略图最多 2 MiB，原图最多 32 MiB，设为项目背景时同时遵守服务器上传上限。背景以 JPEG 请求，保存前使用现有解析器完整解码，并限制像素及内存。发生下载回执、图片处理或复核错误会撤销临时文件，不更改项目。

## 复跑与合成数据

在[身份测试库](../../../../../../docs/rewrite/IDENTITY.md)中运行。仅允许隔离 PostgreSQL 的 lab 用户和 identity 库，测试建立独立 schema、序列和临时文件目录。所有图片和作者都由测试生成，测试进程不会调用真实提供商，不需要外部密钥，没有可由环境变量替换的远程地址。生产二进制不包含测试传输实现。

```bash
cd server
cargo test --locked -p astering --lib drive::unsplash:: -- --include-ignored --test-threads=1
cargo build --locked -p astering
cd ..
tools/rewrite/lab run python3 -Bu server/crates/app/src/drive/interop.py
```

[隔离测试](tests.rs)检查协议和授权、来源约束、分页、请求预算、缓存复核、无权限和并发变更、下载失败回滚、真实项目背景与历史图片收回。真实提供商的服务可用性、当期署名和回执政策、限额及跨地域请求时间仍需发布前由运营方以获准的测试应用核验。尚未将 API 令牌或分享会话开放给第三方图片库。
