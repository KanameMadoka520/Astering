# 阿罗娜隔离模型联测

实验使用普通 gate123 Rust 进程、独立临时 PostgreSQL 库和文件目录。合成 OpenAI Chat 服务仅在隔离网络监听。正常的私网模型路由将临时账户、模型连接、HTTPS 路径和证书绑定到该服务。工具发现、审核、调用、状态变化及 SSE 走应用原有入口。

## 审核、后台回执和未读

Chromium 390 像素从笔记打开浮窗。合成模型先调用 `find_tools`，再使用返回的 `update_note` 定义提出修改。真实审核状态出现时，笔记内容和版本仍保持原样。批准后只增加一个版本，工具返回经核验的笔记编号及版本，正文未在工具结果中回送。保持模型最终回复等待时，缩小浮窗后已能在笔记页比较到刚保存的版本。浏览器只在准备本地草稿时中断一次笔记保存请求，应用保留草稿，模型和服务端接口的审批及写入正常运行。

回到仍在工作的会话时可继续看到停止操作。另一个会话的草稿在切换与最小化后仍可继续编辑。最终回复在后台到达后，目录显示未读，真正打开并浏览回复后由服务端清除。另一合成账户访问笔记和会话被拒绝。全程无整页重载。见 `${ASTERING_LAB_DIR}/arona-live-tools-chromium-5.log` 和同名目录内三张截图。

## 复跑

使用实验室里包含对话改动的预构建 Svelte 文件。脚本自行建立并清理数据库、文件和隔离服务，浏览器只访问回环站点。

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate123
source "$ASTERING_LAB_DIR/pw-env"
export A3_WEB="$ASTERING_LAB_DIR/pw120-web"
export ARONA_EVIDENCE="$ASTERING_LAB_DIR/arona-live-recheck" ENGINE=chromium
flock "$ASTERING_LAB_DIR/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu tools/rewrite/arona_live.py tools
```
