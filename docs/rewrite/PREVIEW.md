# 本机封闭容器验证

资源使用独立 Compose 项目 `astering3-preview`。只有内网，未映射端口。数据库和文件各自使用专用卷，与原站、API 参考库和开发库分开。候选容器以 10001 身份运行，仅文件卷和 64 MiB 临时目录可写，无附加能力。脚本使用本地镜像，不尝试发布或连接外部邮件、模型及存储。

## 准备和复验

本机先在 web 目录执行 `pnpm build`，在 server 目录执行 `cargo build --locked --release -p astering`。须预先存在锁定的 Debian 基础镜像与 PostgreSQL 18.7 Alpine 镜像。返回工作区根目录执行以下命令。

```sh
tools/rewrite/preview/image.sh release
tools/rewrite/preview/run up
tools/rewrite/preview/run test
tools/rewrite/preview/run status
```

不传 `PREVIEW_PROFILE` 表示 release。调试时打包参数和环境变量都设为 debug。凭据保存在仓库外的 `$ASTERING_LAB_DIR/preview` 下，默认使用个人状态目录，禁止复制进镜像或日志。首次启动在空卷初始化，后续只运行增量迁移。重跑 test 复用合成普通账号，交叉检查 v1/v2 任务、附件和网盘原始字节。更换构建后检查结尾为 `reused`。`run stop` 仅停止此项目并保留卷。

## 混合负载

`PREVIEW_SOAK_MINUTES=2 tools/rewrite/preview/run soak` 用于短测。省略时长运行 24 小时，允许 1 分钟至 72 小时。先执行 test。锁只允许一个负载进程，容器需维持原进程。使用一组轮换令牌、每五秒三条并发读取、每分钟写入及旧端回读，循环验证项目、笔记、通知、自动化、会话目录和原件。遇到错误就停止，完整运行、终止和失败分别标记。结果保存到私有状态目录下各次独立的 `soak-*/stats.json` 与 `resources.jsonl`。采集 RSS、描述符数和请求延迟，不保存响应体和密钥。仅读服务进程状态，不改变宿主机器带宽。

2026-12-27，调试构建两次独立打包均通过健康检查。第二次重建后复用任务和文件。两分钟短测共计 83 次 HTTP 请求，含 24 轮并发读取、两次修改及旧版回读和一次令牌续期，退出码 0。该数据仅验证运行流程。正式验收还需要冻结候选构建、完成持续负载、客户端和外部依赖联调并复核资源曲线。
