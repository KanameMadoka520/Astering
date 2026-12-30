# 旧版 2.7.1-aster.81 兼容资料

完整的旧应用保存在 [`legacy/v2.7.1-aster.81`](https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81)。归档分支从原 [`v2.7.1-aster.81` 标签](https://github.com/KanameMadoka520/Astering/releases/tag/v2.7.1-aster.81) 建立，指向提交 [`e85623b711d4`](https://github.com/KanameMadoka520/Astering/commit/e85623b711d479b37246e5506ee29a90e5fa9dee)。需要旧版的 Go 服务、Vue 网页、Electron 客户端或构建说明时，请在独立目录检出归档。

~~~sh
git clone --branch legacy/v2.7.1-aster.81 --single-branch https://github.com/KanameMadoka520/Astering.git Astering-2.7.1-aster.81
git -C Astering-2.7.1-aster.81 rev-parse HEAD
~~~

归档记录的是源码。切换 Git 分支不会回滚数据库或用户文件。运行旧版时应使用独立的数据库、配置、文件目录和端口。生产迁移和回退见[升级与恢复](../../docs/upgrade-3.md)。

## 主分支保留的内容

| 路径 | 用途 |
| --- | --- |
| [`pkg/swagger/`](pkg/swagger/) 和 [`pkg/routes/api/`](pkg/routes/api/) | Rust 内嵌的 v1 规范、ReDoc 和 Scalar。查看器原始路径、版本和校验值见[来源记录](../../web/viewer-provenance.json)。 |
| [`pkg/modules/mcp/`](pkg/modules/mcp/) | MCP 过滤语法说明。 |
| [`pkg/modules/migration/`](pkg/modules/migration/) 和 [`pkg/webtests/`](pkg/webtests/) | 导入和附件测试使用的样本。 |
| [`frontend/src/`](frontend/src/) | 两份只读文本样本，检查旧路由和语言选项。Svelte 不加载这些模块。 |

3.x 直接使用 [TypeScript SDK](../../sdk/)、[静态资源和翻译](../../assets/)以及 [Rust 接口契约](../../server/contracts/sdk-v81.json)。常规的服务端和网页构建无需检出旧分支，见[源码构建](../../docs/build-3.md)。

## 可选的历史对照

[对照工具](../../tools/rewrite/legacy_source.py)从固定提交读取原文件。需要执行原 Go 程序的检查会将源码解包到一次性目录。请在拥有 Git 历史的开发仓库中运行。浅克隆缺少旧提交时，先取回归档，无需切换分支。

~~~sh
git fetch origin refs/heads/legacy/v2.7.1-aster.81
git cat-file -e 'e85623b711d479b37246e5506ee29a90e5fa9dee^{commit}'
python3 -B tools/rewrite/audit_catalog.py
python3 -B tools/rewrite/config_keys.py
~~~

重新核对旧协议和工具时，还需要匹配的 Go 工具链、离线依赖和专用测试环境。参见[接口对照](../../docs/rewrite/SCHEMA-NATIVE.md)和[会话测试](../../server/crates/conversations/tests/legacy/)。
