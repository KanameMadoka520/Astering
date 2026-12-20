# 语音导航

从 Astering v2.7.1-aster.76 开始，登录后点击工作台的「语音导航」或页头带星号的麦克风。手机上的阿罗娜对话也有这个入口。电脑上可以按 **Alt + J**，按 **Esc** 关闭。

第一次点面板中间的麦克风并允许使用，说完稍停，或再点一次立即识别。也可以直接打字，按回车或点箭头。没有麦克风权限时，点输入框，用手机或电脑输入法的听写键也可以。点「换一组」可以浏览三组可直接点击的示例。

## 试着说一句

| 说法 | 到达位置 |
|---|---|
| 今天的待办、逾期任务、近期 | 工作台相应筛选，或近期列表。保留平时的首页偏好。 |
| 明天有什么安排、下周的日历、周五下午三点半的日程 | 按账户时区打开日历。指定时刻时，日视图滚到该时刻，蓝线标出时间。 |
| 打开研究计划的看板 | 从当前账户可访问的项目和实际存在的视图里找。把“研究计划”换成自己的项目名即可。 |
| 打开看板 → 研究计划 | 先确定视图，再补充项目。身处项目内时可以直接说“当前项目的甘特图”。 |
| 研究计划项目里的任务整理数据、任务编号三十二 | 打开匹配的任务。指明了项目时，匹配失败仍保留范围。 |
| 打开当前项目的历史版本、去年完成的项目 | 分别查看项目保存点、上一年的完成与归档记录。 |
| 星图里的原则、星图里的行动纲领 | 进入空间的对应栏目。有多个空间时可以选。 |
| 打开我的笔记、打开笔记课堂记录、我的网盘 | 进入笔记、按标题查找文章或打开网盘。 |
| 打开阿罗娜、场景与偏好、自动化 | 进入对话、打开现有偏好面板或查看自动化。 |
| 语音识别设置、模型设置、模型分工、MCP、存储空间 | 直接进入设置的相应页签。MCP 只打开连接设置。 |
| 往下翻一屏、回到顶部、回上一页 | 滚动当前内容，或返回本次登录中最近的可返回页面。 |

同名、有多个视图或只匹配了部分名称时，先看候选列表。可以点选、用上下箭头和回车，也可以说“第二个”。只列出前 12 项，匹配过多请补充更完整的名称。项目名、任务名或日期识别不准时可以直接修改输入框。跳转后的短提示提供「返回」。离开编辑页仍遵守该页面的草稿保护。

在「识别与隐私」中打开 **下次打开时直接听** 后，主动打开导航即开始站内录音，出现多个候选时还会再听一次序号。只在本浏览器中按服务器和账户记住这个偏好。锁屏、切到后台、关闭页面或换号时结束本轮。没有后台唤醒词。录音期间不会占用已有的笔记听写或阿罗娜语音会话。

## 识别与隐私

- **站内识别**由本站服务器处理短音频。浏览器按 16 kHz、单声道 PCM16 采集，最多 15 秒，约 0.8 秒尾部停顿自动停止，等待约 6 秒仍未检测到说话会退出。始终可手动结束。到达时限后先让本人核对文字。主程序与识别进程均不建立录音、笔记或会话记录。
- **个人语音连接**由本人在本次面板中主动选择。录音会发送给「AI 与语音」里指定的转写服务。站内服务不可用时不会偷偷改用个人服务。键盘听写由使用者的操作系统或输入法处理。
- **目的地判断**优先在浏览器处理日期、明确说法和项目名称。可选的站内语义模型用本句与内置例句比较，无法确定时先给候选。例句索引只包含公开的页面描述，模型接触不到个人内容库。
- **让阿罗娜帮助理解**默认关闭，可只问一次，或在本次面板中为难以理解的命令启用。仅本句文字与分类规则发给自己的对话模型。语音和对话是两个独立选择。外部识别或理解可能产生费用，数据保留以各自服务商为准。
- 本次指令最长 240 个字符。服务器只接受预定义页面、可选时间范围、视图及原话中出现的名称。模型没有工具，不读取当前页面、历史聊天、项目清单或 MCP 配置。浏览器按站内允许列表解析目的地，使用当前会话原有查询和权限检查。指令不能指定任意 URL 或执行编辑、删除、发信及工具调用。
- 变更输入、关闭面板、切页或切换账户后，迟到的结果不能改变新页面。音频和原句不写入导航历史、离线队列或查询缓存。常规页面读取仍使用该账户现有缓存。请让反向代理、诊断和监控也避免留存请求体，并按需要对搜索查询参数脱敏。

## 可选的站内识别服务

只安装主程序即可使用文字导航、系统输入法听写和账户自己的可用连接。启用下列独立服务后，未配置任何个人模型的用户也能使用站内语音与语义匹配。手机浏览器和 Android WebView 访问升级后的网站即可，安装包和浏览器都无需下载这两个模型。站内识别需要连接站点，设备完全断网时无法从服务器读取页面。

当前提供 Linux amd64 的 CPU 镜像构建。使用 [X-ASR](https://github.com/Gilgamesh-J/X-ASR) 的[中英量化模型](https://huggingface.co/csukuangfj2/sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03)和 [BGE-small-zh-v1.5](https://huggingface.co/BAAI/bge-small-zh-v1.5) 的 [ONNX 量化版](https://huggingface.co/Xenova/bge-small-zh-v1.5)。构建阶段下载模型并校验固定版本、文件大小和 SHA-256。具体来源见 [models.py](../deploy/navigation/models.py) 和 [依赖锁定文件](../deploy/navigation/requirements.lock)。模型及依赖遵循各自许可。

识别组件独立版本为 **2**，兼容 Astering v2.7.1-aster.76。可以只替换识别组件，不重新启动主程序和数据库。以下假定在源码根目录运行，已有主程序 Compose 服务名为 `astering`，主程序以 UID 1000 运行。将 `STACK` 改为实际 Compose 目录。先检查组合配置，确保服务名、挂载和用户与部署一致，勿把包含密钥的配置输出复制到公开日志。

```sh
STACK=/path/to/your/stack
docker build --tag astering-navigation:2 deploy/navigation
install -d -o 1000 -g 1000 -m 0700 "$STACK/navigation-run"
cp deploy/compose.navigation.yml "$STACK/compose.navigation.yml"
cd "$STACK"
docker compose -f compose.yml -f compose.navigation.yml config --quiet
docker compose -f compose.yml -f compose.navigation.yml up -d --no-deps navigation
docker compose -f compose.yml -f compose.navigation.yml exec -T navigation python worker.py --check
```

等待服务启动并确认上面的检测成功。已备份并确认可切换服务时，重新创建主程序以应用只读挂载和 `ASTERING_NAVIGATION_SOCKET`。以后操作这个栈也要保留同一组 Compose 文件，或将覆盖配置合并到现有文件。

```sh
docker compose -f compose.yml -f compose.navigation.yml up -d --no-deps astering
```

识别服务以普通用户运行，文件系统只读，禁用网络、宿主特权及对外端口。共享的目录只放 Unix 套接字，不挂载数据库或用户文件。默认最多 2 个逻辑 CPU、850 MiB 内存与 48 个进程或线程。只加载一套模型，推理串行执行。站内最多 4 个识别请求在途，另留 2 个连接供应用及 Docker 检查健康状态。健康检查无需等待录音解码，单次推理卡住超过 5 秒时仍会报告未就绪。

每账户同一时间只有一次识别或分类请求，语音导航的两个 POST 接口合计每分钟最多 60 次。服务暂时忙时可打字继续。要停用它，先移除主程序的套接字变量和挂载并按常规切换，然后仅停止 `navigation` 服务。

## 排查与回归

1. 用 HTTPS 访问，检查浏览器与系统的麦克风权限。WebView 也需要宿主的录音授权和支持 AudioWorklet 的浏览器内核。没有音量反馈时可点停后重试，或直接用输入法听写。
2. 确认上面的 `--check` 成功，主程序可访问同一个套接字。登录后 `GET /api/v2/ai/navigation` 只返回站内、本人转写连接和本人对话连接的可用性。未登录时拒绝访问。模型调用失败后按本人选择重试，不自动重放音频。
3. `POST /api/v2/ai/navigation/transcribe` 接收来源及短 WAV 的 Base64，`POST /api/v2/ai/navigation/intent` 接收理解方式和文本。反代要允许此路径的 JSON 请求体，最大约 644 KiB。遇到拦截先查看站点和实际请求路径，避免放开整个 API。
4. 新增目的地时同步维护后端 `NavigationIntent` 枚举与提示词、前端 `helpers/navigation` 的识别和路由、简中和英文文案，按需更新 `anchors.json`。重新生成客户端，验证同名、无权限、弱网、关闭面板与换号时的行为。不要把模型输出拼成地址或脚本。

```sh
mage generate:frontend-client
mage check:frontend-client
mage test:filter TestNavigation
(cd deploy/navigation && python3 -B -m unittest -v test_worker.py)
(cd frontend && pnpm exec vitest run src/helpers/navigation)
mage test:e2e 'tests/e2e/misc/voice-navigation.spec.ts'
```

端到端用例默认在隔离测试实例运行。其中使用实际本站推理的测试需要为测试进程单独配置可读写的测试套接字 `ASTERING_NAVIGATION_SOCKET` 和合成语音样本目录 `ASTERING_NAV_SPEECH`。样本约定见测试文件。不要在公开仓库里提交真实用户录音。
