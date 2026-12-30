# Linux 发行包的组件与署名

> **3.0.0 公开发行版**使用[项目原创头像](../../frontend/src/assets/arona/README.md)，并随包提供[第三方补充声明和出处](../license-evidence-3.md)。下文的旧图片及开发包摘要仅对应各自的历史演练。正式下载见 [Releases](https://github.com/KanameMadoka520/Astering/releases/tag/v3.0.0)。

发行包在 `site/credits/` 保留已有的单独署名，并生成 `COMPONENTS.json` 和 `THIRD-PARTY-NOTICES.txt`。后者按全文 SHA-256 合并重复字节。组件清单记录锁文件或本地上游来源、版本、作用范围、已知匹配的交付路径和署名引用。每条署名引用指向同目录的原始文件，或合并文件中以 SHA-256 标记的小节。没有取得的版本和许可全文显式列在 `issues`。Rust 工具链有标准库版权文档时，另按原字节随包提供 `RUST-STD-COPYRIGHT.html.txt`，通过纯文本读取。

| 证据 | 归入清单的范围 |
| --- | --- |
| Cargo 离线锁定解析图 | 从实际服务二进制所在 crate 开始，选定 Linux 平台后追踪普通、构建和过程宏依赖。普通路径标为 `rust-runtime`，构建和宏路径标为 `rust-build`。一项可以同时具有两种范围。开发依赖以及仅在其他平台可达的依赖不纳入。这里的范围按解析图的可达性确定。 |
| Vite 交付后 JS 和 Rollup 模块记录 | 检查每一个 JS 文件及 SHA-256，依据实际保留的模块识别直接和传递 npm 依赖。单独识别 Vite 和 Rolldown 生成的浏览器辅助片段。PDF worker 的 npm 解析、原样复制的 AudioWorklet 与应用生成的 Service Worker 均在范围内。 |
| 上游独立脚本和嵌入包 | 对照服务端内置 ReDoc 和 Scalar 的已核验上游脚本。PDF worker 中的 pdfmake 包含独立发布的预打包代码，按官方 source map 列出实际包实例。映射源码、上游发布归档的完整性值和已知打包变换共同支撑版本归属。保留无法区分的版本。 |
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

## PDF 和表情数据的上游复验

官方 pdfmake 0.3.13 的 npm 归档经过 SHA-512 SRI 校验。官方 source map 的 SHA-256 为 `c652f2d1cb1a1c0b4aa673012187c80ac7eef897b7afcd1ddfe6f437a7192096`，和本地锁定补丁安装后的 map 完全相同。官方发布动作从标签源码执行 `npm install` 后构建。对应源码树和 npm 归档均没有依赖锁定清单，也没有汇总预打包依赖的上游 NOTICE。Npm tar 的主 MIT 和 SVG-to-PDFKit 的独立许可均已保留。[npm 发布元数据](https://registry.npmjs.org/pdfmake/0.3.13) · [上游发布流程](https://github.com/bpampuch/pdfmake/blob/e412891dcb09516fc2536a0f02186bdfa2525784/.github/workflows/npm-publish.yml)

补查 15 个 PDF 包实例，其中 14 个确定版本。顶层 `base64-js@1.5.1` 与 `linebreak` 下的 `base64-js@0.0.8` 均逐字节匹配。SAX 下的忽略项是 Webpack 为 Node stream 生成的空占位。PDFKit 0.20.2 的已发布浏览器代码应用上游配置中明确记录的一处 ICC 路径替换后完全匹配。DFA 1.2.0 通过该版本 npm 包内的 `index.js.map` 交叉核对。Brotli 1.3.3 的 11 个源码文件全部匹配，保留其内嵌 Google Apache-2.0 版权标注与 ASF 官方许可全文。[上游 Webpack 配置](https://github.com/bpampuch/pdfmake/blob/e412891dcb09516fc2536a0f02186bdfa2525784/webpack.config.js) · [Apache 2.0 官方文本](https://www.apache.org/licenses/LICENSE-2.0.txt)

冻结站点表情数据是 `emoji-picker-element-data@1.6.0` 的 `en/emojibase/data.json`，源码中仅追加一个 LF。独立复验根据固定版本的公开变换，用 `emojibase-data@15.3.0` 的英文数据和 Emojibase shortcodes 重放后，1,907 条记录的全部字段相等。清单分别记录输入 MIT 和外层 Apache-2.0，原署名并列收录。[外层 npm 发布元数据](https://registry.npmjs.org/emoji-picker-element-data/1.6.0) · [Emojibase npm 发布元数据](https://registry.npmjs.org/emojibase-data/15.3.0) · [上游数据变换](https://github.com/nolanlawson/emoji-picker-element-data/blob/faa4e500cb3e8a2e0e95433ce3176740ad5072ef/build.js)

冻结输入 `web/credits-provenance.json` 记录归档的 SRI、文件指纹、证据来源及所比对的包路径。归档可从对应 npm 官方版本的 `dist.tarball` 地址取得，复验所需的原样文件按清单中的名称存入专用缓存。Scoped npm 包的本地归档名把斜杠替换为两个连字符，例如 `@swc--helpers-0.5.23.tgz`。源码树外的归档缓存可完全离线复验。生成站点清单时，只需要冻结输入和已存在的构建材料。

~~~bash
python3 -B tools/rewrite/distribution/upstream_credits.py "$SOURCE" "$UPSTREAM_CACHE"
~~~

`credits-web-build-d.log` 和 `credits-generation-d.log` 记录真实 Vite 构建和两次独立 AMD64 暂存复验。159 个 JS 文件逐一核对，表情来源行及两个 base64 实例均进入清单，原 PNG 仍保留原来源标记。站点多出两份纯文本署名，未交付原始取证 JSON 和上游归档。两份新署名共 70,185 B，分别 gzip 后合计 14,295 B。连同组件清单、合并署名、Rust 标准库版权文档，五份文件逐字节一致。11 项 Python 单测全通过。

## 内置 API 文档查看器

- **ReDoc 2.5.2**。官方发布归档中的脚本与服务端内置脚本逐字节相同。归档中的 source map 包含 435 个来源记录，282 个记录属于依赖，涉及 58 个物理包实例。把映射路径与发布提交中由 `npm ci` 使用的锁文件对应，57 个 npm 实例有确定版本。锁定的 `workerize-loader` Git fork 的 `dist/rpc-wrapper.js` 与映射片段逐字节相同，归档原有 ReDoc MIT 和 Webpack notices 继续随包分发。[npm 版本元数据](https://registry.npmjs.org/redoc/2.5.2) · [发布工作流](https://github.com/Redocly/redoc/blob/34623575ce4741280df4c960f926c3751022b026/.github/workflows/publish.yml) · [锁文件](https://github.com/Redocly/redoc/blob/34623575ce4741280df4c960f926c3751022b026/package-lock.json)
- **Scalar 1.44.20**。官方 npm 归档的脚本与服务端内置脚本逐字节相同。同一归档的模块统计记录 2,117 个来源，同一入口分块内的 pnpm 路径给出 189 个具体 npm 版本。归档 SHA-512 与 npm 发布来源声明中的 subject 摘要相符，声明指向上游提交 `f450c21cc78b1bcbb08ea9d4a4e88ef0c1022eed`。另外 20 个 Scalar 工作区目录与该提交各自包清单匹配，根 MIT 和现有署名字节相同。统计在样式注入和许可横幅的最终处理前记录资源大小，模块列表为 JS 分块的来源证据。[npm 版本元数据](https://registry.npmjs.org/@scalar%2fapi-reference/1.44.20) · [npm 来源声明](https://registry.npmjs.org/-/npm/v1/attestations/@scalar%2fapi-reference@1.44.20) · [上游构建配置](https://github.com/scalar/scalar/blob/f450c21cc78b1bcbb08ea9d4a4e88ef0c1022eed/packages/api-reference/vite.standalone.config.ts) · [上游根许可](https://github.com/scalar/scalar/blob/f450c21cc78b1bcbb08ea9d4a4e88ef0c1022eed/LICENSE)

两个查看器共涉及 245 个去重的 npm 发布归档，全部经 SRI 校验，从 221 个归档取得许可或署名文件，另为 21 个缺正文的包从各自的发布提交或版本标签取得原文。相同文本在新 NOTICE 中合并索引。归档、源脚本和许可原文先按原始字节校验，再生成仅调整换行与行尾空白的展示文档。组件清单分别保留来源、版本、声明和原文指纹。原上游归档、锁文件、模块统计、来源声明与证明文件只用于复验，归档仅携带所需署名和清单。

```bash
python3 -B -m unittest discover -s tools/rewrite/distribution
python3 -B tools/rewrite/distribution/upstream_credits.py "$SOURCE" "$UPSTREAM_CACHE" --viewers
```

离线复验读取 [取证清单](../../web/viewer-provenance.json) 指定的包归档和原样输入。缓存中的 npm 归档以 `<包名>-<版本>.tgz` 保存，作用域包名中的斜杠替换为两个连字符。其余输入由清单明确文件名、地址和 SHA-256。部署时从站点 `credits/COMPONENTS.json` 和 `credits/embedded-api-viewers-NOTICE.txt` 查看上述信息。

## 待补的上游证据

- 初次核查 AMD64 冻结图时，九个 Rust 包有许可声明，包内未找到独立许可全文，包括 MPL-2.0 的 `selectors` 以及 `asn1-rs-impl`、`base64-simd`、`jsonschema-graph`、`jsonschema-regex`、`jsonschema-value`、`qrcodegen`、`uuid-simd`、`vsimd`。随后已补齐并核对，来源及复验见下方 Rust 工作区记录。
- `@swc/helpers` 的十个可匹配发布版包含相同的已交付函数，精确版本仍未知。各候选版的两种真实许可文本均已收录。DFA 和 Brotli 的包清单明确声明 MIT，在各自发布归档和对应源码提交未找到单独的项目 MIT 全文。Brotli 的嵌入源文件另含已附的 Apache-2.0 版权头与全文。pdfmake 上游发布记录的构建时间晚于全部十个匹配的 SWC 发布版，仍无证据缩小范围。[pdfmake 归档发布声明](https://registry.npmjs.org/-/npm/v1/attestations/pdfmake@0.3.13) · [DFA 固定提交](https://github.com/foliojs/dfa/tree/3f5e603e5082caedabefefdf53e8a6ca3111e966) · [Brotli 固定提交](https://github.com/foliojs/brotli.js/tree/e36051345f6d27a56e5f39ea70d2f789b8574046)
- ReDoc 的 Git fork `workerize-loader@1.3.0` 保留明确署名和 MIT 声明。该提交无独立许可全文，README 的许可链接当前转向域名根页。Scalar 收录的 `@replit/codemirror-css-color-picker@6.3.0` 和 `packrup@0.1.2` 声明 MIT，仍待确认独立许可正文。实收的 `neverpanic@0.0.5` 在发布归档和相应源码提交中缺声明及正文。[workerize-loader 原署名](https://github.com/Redocly/workerize-loader/blob/6897b3fa5784c8f4970c81e04dbc8025f3c60938/README.md#license) · [Replit 发行源码](https://github.com/replit/Codemirror-CSS-color-picker/tree/2eb228cdf8140b0bb586f5c561cf5347d05d4cc6) · [Packrup 发行源码](https://github.com/harlan-zw/packrup/tree/0185f9a29923c5e4e2a098c7547dfa9c5617e249) · [Neverpanic 发行源码](https://github.com/bgrcs/neverpanic/tree/5dd16b45143edd8901da1c42b7ecaf336a6fc87f)
- 自用构建所含 Arona PNG 的本地说明标注来源和权属。发现同字节 PNG 时，清单附该说明并标记缺单独可分发授权文本。YHMX 程序几何和视觉素材分别按归档的原通知记录，来源和使用说明见 [ARTWORK.md](ARTWORK.md) 与 [NOTES.md](NOTES.md)。

发行包的归档、复验和系统范围见 [DISTRIBUTION.md](DISTRIBUTION.md)。

## Rust 工作区内单独缺少的文本

根据已锁定的包，在 [cargo.json](../../server/notices/cargo.json) 保存九个包的版本、归档 SHA-256、来源地址及文本 SHA-256。只在该归档缺少独立文本时才使用补充资料。包版本改变后不会沿用已有记录，归档或文本与记录不符时构建直接失败。清单的 `notice_sources` 标明匹配文本的来源。实际生成离线执行。

- `asn1-rs-impl`、`base64-simd`、`uuid-simd`、`vsimd` 和三项 `jsonschema` 组件用发行包内 `.cargo_vcs_info.json` 给出的提交，逐一核对对应仓库根许可与该提交树中的文件对象。见 [asn1-rs](https://github.com/rusticata/asn1-rs/tree/a20e5f7319c896737ad0f2557037817b91ad854f)、[simd](https://github.com/Nugine/simd/tree/d74c030d9dc4f3cae02146d1f497ff62726ef09a)、[jsonschema](https://github.com/Stranger6667/jsonschema/tree/fbaca1d845dd9a5e74c61c6c87546c6fbe01bc0b)。
- [qrcodegen 1.8.0](https://docs.rs/crate/qrcodegen/1.8.0/source/src/lib.rs) 从该版 crate 的源文件头提取原有声明、许可和免责文本，去掉注释边框。[selectors 0.37.0](https://docs.rs/crate/selectors/0.37.0/source/lib.rs) 的源码头指定 [Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/)，收录 Mozilla 提供的纯文本，仅清理第 38 行末的空格。
- 2026-12-29 本机 `cargo metadata --offline --locked --filter-platform` 配合 `credits.add_rust` 核对两个依赖图，GNU Linux x86_64 的 440 个、aarch64 的 438 个包均有许可声明与文本，两个图各命中 9 项补录。该计数包括工具辅助组件，不能用来代表链接进二进制的数量。ARM64 仅验证依赖图。12 项生成器测试包含文本变化、版本漂移、摘要错误和路径越界拒绝。
