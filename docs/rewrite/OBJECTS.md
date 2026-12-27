# .81 原件与兼容对象存储

`files.type=local` 仍为默认值。选择 `s3` 时，沿用 .81 的数字文件号作为不可变原件键，前缀是旧 `files.basepath` 的原始值。迁移时保留相对路径写法、前导斜杠与旧工作目录语义。账户私有目录、加密记录和运行日志仍由本机保存，不会上传至对象服务。启用对象存储的部署仍须独立备份这些目录、密钥、数据库与桶。

## 部署检查

- 在服务器端配置 `files.s3.endpoint`、`bucket`、`accesskey` 和 `secretkey`。地域默认为 us-east-1。公网使用 HTTPS。IP 地址或明确设置 `usepathstyle` 时按路径寻址。客户端禁用系统代理和重定向。
- 底层使用 [AWS SigV4 Rust](https://docs.rs/aws-sigv4/latest/aws_sigv4/http_request/index.html)。兼容旧 `disablesigning` 选项时，仅将请求体摘要改成 UNSIGNED-PAYLOAD，身份认证仍生效。禁止把密钥放到客户端或输出到日志。
- `tempdir` 指向可写的本机临时目录。进程在这里创建独享的 0700 子目录，暂存上传、预览生成、导出与复制所需内容。普通下载先检验对象与 MIME，按请求范围流式传输，使用 ETag 锁定同一对象版本。进程内并发传输上限为 8。准备容量时要计入在途文件的本地临时空间。
- 新增原件采用 [S3 条件写入](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)。权限和存储服务须支持条件操作，部署前在隔离桶验证拒绝覆盖。元数据事务明确失败时仅尝试按 ETag 撤回本次上传。崩溃、断网或提交结果不确定时可能遗留对象。回收前应对照完整数据库、备份及版本引用，不可按文件年龄批量删除。
- 仅在服务端确认 NoSuchKey 时把文件判为缺失。桶不存在、凭据错误、无法解析的网关错误返回临时不可用，避免将故障误当作可清理空间。

## 隔离证据

执行 `tools/rewrite/lab run python3 -B tools/rewrite/objects_http.py`。测试通过内部网络、临时数据库和一次性内存桶进行，不发布端口。测试镜像默认版本未能从上游拉取，本次显式使用实验机已有 `LAB_MINIO_IMAGE=local-release/minio:20261215-b2`，镜像 SHA256 为 `802d7416f0f5464d0703c26efd9ba3bb913e80b0a34bf98d31341ade1a78d136`。

本机 objects-gate25 八组通过，涵盖 .81 写入后新版读取及反向读取、缩略图、非所有者拒绝、条件请求、范围与越界、回收站与永久清理、同名原件拒绝覆盖、错误凭据、桶丢失和 3 MiB 非签名载荷。前端网盘 14 项用例通过。应用库 132 项通过，20 项依赖独立测试环境而跳过。

本轮未验证公网云厂商、跨地域、超大对象和并发中断恢复。离线 ZIP 备份恢复与 CLI 批量 MIME 修复目前仅支持本地文件，遇到对象存储配置会停止。S3 部署不能据此签署切换验收。
