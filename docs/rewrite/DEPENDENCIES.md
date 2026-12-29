# Linux 发行包的组件与署名

发行包在 `site/credits/` 保留已有的单独署名，并生成 `COMPONENTS.json` 和 `THIRD-PARTY-NOTICES.txt`。后者按全文 SHA-256 合并重复字节。组件清单记录锁文件或本地上游来源、版本、作用范围、已知匹配的交付路径和署名引用。每条署名引用指向同目录的原始文件，或合并文件中以 SHA-256 标记的小节。没有取得的版本和许可全文显式列在 `issues`。Rust 工具链有标准库版权文档时，另按原字节随包提供 `RUST-STD-COPYRIGHT.html.txt`，通过纯文本读取。

| 证据 | 归入清单的范围 |
| --- | --- |
| Cargo 离线锁定解析图 | 从实际服务二进制所在 crate 开始，选定 Linux 平台后追踪普通、构建和过程宏依赖。普通路径标为 `rust-runtime`，构建和宏路径标为 `rust-build`。一项可以同时具有两种范围。开发依赖以及仅在其他平台可达的依赖不纳入。这里的范围按解析图的可达性确定。 |
| Vite 交付后 JS 和 Rollup 模块记录 | 检查每一个 JS 文件及 SHA-256，依据实际保留的模块识别直接和传递 npm 依赖。单独识别 Vite 和 Rolldown 生成的浏览器辅助片段。PDF worker 的 npm 解析、原样复制的 AudioWorklet 与应用生成的 Service Worker 均在范围内。 |
| 上游独立脚本和嵌入包 | 对照服务端内置 ReDoc 和 Scalar 的已核验上游脚本。PDF worker 内的 pdfmake 自带上游预打包代码，本地 source map 显示的模块在其下单列。只有该包所有映射源码与唯一一个本地安装版本逐字节一致时才填入版本。 |
| 独立静态素材 | 对照冻结的字体、WebP 插画、地形、安装图标、站点品牌、头像和表情索引原文件。保留 YHMX 代码、渲染图和字体的各自署名。自用部署沿用阿罗娜原有 PNG，核对旧版图片字节并保留原来源说明。 |

`COMPONENTS.json` 的格式记为 `astering.components.1`。应用自己的根许可随包放在顶层 `LICENSE`。构建器、测试应用以及仅用于工作台和录音仪渲染的工具没有作为运行时组件写入。Debian 基础镜像、宿主动态库、移动端 APK 和操作系统服务的供货清单按其各自交付物核对。例如 AMD64 隔离二进制 opt289 的 ELF 动态依赖是宿主的 `libgcc_s.so.1`、`libm.so.6`、`libc.so.6` 和动态加载器。Rust 工具链极简安装缺标准库文档时，生成器保留该组件及 `license-text-unavailable`。

## 离线复现

打包器在已准备好原有依赖的冻结源码中调用。Vite 附加记录通过绝对路径 `ASTERING_CREDITS_MODULES` 启用，该路径必须在产物目录之外且此前不存在。日常构建默认关闭附加记录。生成器检查交付 JS 与旁路清单一一对应且摘要相同，之后在尚未归档的站点副本中写入署名文件。旁路原始模块信息和 Cargo metadata 均留在构建目录，最终包的完整性仍由发行打包器的清单与验证流程覆盖。

~~~bash
mkdir -p "$WORK/staging"
(
  cd "$SOURCE/web"
  ASTERING_CREDITS_MODULES="$WORK/web-modules.json" \
    ./node_modules/.bin/vite build --outDir "$WORK/staging/site"
)
CARGO_NET_OFFLINE=true python3 -B tools/rewrite/distribution/credits.py \
  "$SOURCE" "$WORK/staging/site" "$WORK/web-modules.json" \
  --target x86_64-unknown-linux-gnu
python3 -B -m unittest discover -s tools/rewrite/distribution -p test_credits.py
~~~

Python 接入点是 `cargo_metadata(src / "server", target, env=env)` 和 `generate(src, staged_site, module_sidecar, cargo)`。应在生成完整性清单和归档之前调用后者。调用方传入构建时的工具链环境，Cargo 使用 `--offline --locked --filter-platform`。重复复验使用独立的站点副本，防止把上次生成文件带入下一次发行。新增其他独立 JS 脚本资产时需记录其来源。

## 隔离复验结果

2026-12-29 的 `credits-web-build-c.log` 和 `credits-generation-c.log` 使用同一份试验时的 SVG 头像构建（仅供生成器回归，已按自用要求恢复原 PNG），逐一核对 159 个 JS 文件。主清单列出独立的地形和 PDF worker、AudioWorklet 与 SW。AMD64 两份独立站点副本生成的三个文件 SHA-256 均相同。ARM64 实际运行了目标平台 Cargo 解析和清单生成，在 AMD64 主机上使用同一份静态网页进行验证。九项离线单测另见 `credits-unit.log`。

| 口径 | AMD64 | ARM64 |
| --- | ---: | ---: |
| 组件记录 | 532 | 530 |
| Cargo 普通路径可达 | 389 | 388 |
| 仅 Cargo 构建路径可达 | 51 | 50 |
| 实际进入 JS 的 npm 包 | 47 | 47 |
| Vite 和 Rolldown 运行时辅助片段来源 | 2 | 2 |
| 带未决事项的组件 | 26 | 26 |

AMD64 增量为 4,184,719 B 原字节，其中组件清单 424,149 B、合并署名 1,160,968 B、Rust 标准库版权文档 2,599,602 B。分别以固定时间戳 gzip 后合计 267,665 B。这是三个新增文件的压缩量，最终 tar 的增量按发行验证结果计算。

## 待补的上游证据

- AMD64 冻结图中有九个 Rust 包有许可声明，包内未找到独立许可全文，包括 MPL-2.0 的 `selectors` 以及 `asn1-rs-impl`、`base64-simd`、`jsonschema-graph`、`jsonschema-regex`、`jsonschema-value`、`qrcodegen`、`uuid-simd`、`vsimd`。清单保留锁定版本，对上游文件需另核对。
- pdfmake 内嵌依赖有 13 项未确认精确版本，13 项缺可与该交付代码绑定的许可全文。pdfkit 的现有单独署名仍保留，并保留版本未确认标记。ReDoc 2.5.2 有 MIT 和其附带的独立 JS notices，Scalar 1.44.20 有源码头指向的 MIT。两份完整独立包的逐模块版本清单没有随其上游脚本取得。
- 表情数据可复核本地输入摘要 `1bbaaf9c84d64c7ca3b27890fc79bf85d08db4c2a35bedf72dd272e52654553f`。字段与旧 picker 指向的 `emoji-picker-element-data` 相符，精确数据版本、生成步骤和许可文本仍缺可核对来源。
- 既有 Arona PNG 的本地说明标注来源和权属。旧构建中若出现同字节 PNG，清单会附该说明并标记缺单独可分发授权文本。C 构建验证实际产物及其清单只有原创 SVG。YHMX 程序几何和视觉素材分别按归档的原通知记录，来源和使用说明见 [ARTWORK.md](ARTWORK.md) 与 [NOTES.md](NOTES.md)。

发行包的归档、复验和系统范围见 [DISTRIBUTION.md](DISTRIBUTION.md)。
