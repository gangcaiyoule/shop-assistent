# 店知 · 小店经营诊断助手

## Windows 桌面版

桌面版在本机解析 Excel、保存会话和运行表格工具，并通过配置的模型网关获取助手回复。

开发运行需要 Node.js 22.12+ 和 pnpm。在仓库根目录执行：

```powershell
npm ci --include=optional
pnpm --dir frontend install --frozen-lockfile
npm run desktop:start
```

开发版支持读取仓库根目录的 `.env`。首次配置可复制根目录的 `.env.example` 为 `.env`，再填入模型网关配置和凭据。修改配置后重新打开应用。

## 本机 Shell 与文件工具

助手通过 Claude Agent SDK 的内置 `Bash`、`Read`、`Write`、`Edit`、`Glob`、`Grep` 工具直接处理本机任务。Windows 需要安装 [Git for Windows](https://gitforwindows.org/)。应用会从 Git 安装位置和 PATH 查找 Git Bash；自定义安装位置可以在 `.env` 配置：

```dotenv
CLAUDE_CODE_GIT_BASH_PATH=F:\Git\bin\bash.exe
```

点击左侧「新对话」，在输入框上方选择本机工作文件夹，也可从最近使用的目录中选择。未指定时使用 `%APPDATA%\shop-assistent\workspace`。第一条消息发出后，该对话与目录固定绑定；聊天页不再显示目录选择、路径或锁定提示，左侧按工作文件夹组织历史对话。停止回复也不会解锁目录，使用其他目录需要新建对话。

Shell 在所选目录中执行，生成文件默认放到其 `outputs`。这是工作目录，不是文件系统沙箱；命令使用启动应用的 Windows 用户权限。Node.js、Python 和第三方库由本机提供，安装包不会自动附带 Python。助手执行前会检查实际可用环境。工作文件夹失效时阻止执行，恢复原路径后可点「重新检查」继续，不会替用户重建目录或切换到其他位置。

工作目录选择和历史索引保存在应用数据目录的 `chat-state.json`，每段对话及其独立模型会话保存在 `chat-sessions/<id>.json`。旧版 `conversation.json` 和 `conversations/*.json` 会在首次启动时导入默认目录，原文件保留。重启会恢复上次打开的对话或尚未发送的新对话目录。

关联工作簿提问时，应用将当前已保存的文件复制到 `workspace/inputs/<本轮 UUID>/<fileId>.xlsx`，向助手提供副本路径、选区和筛选条件。现有表格查询、周期对比和图表 MCP 工具继续可用。脚本生成的修改版另存为输出文件；不会自动同步回表格编辑界面。

对话中用 Trace 按顺序展示文字、文件操作和命令。展开步骤可查看参数、标准输出或错误，并复制内容；执行期间显示状态及 SDK 提供的耗时，命令输出在工具返回后展示。点击停止回复会清理本轮 SDK 和命令进程树；关闭应用也会先停止执行。每轮最多 30 次模型迭代、10 分钟，不保留后台命令。

验证命令：

```powershell
npm run desktop:build
npm run test:shell
npm run test:sheet
npm run test:conversations
# 以下测试会真实调用配置的模型，使用临时工作目录。
node --env-file=.env --test --test-concurrency=1 tests/shell-live.test.mjs
node --env-file=.env tests/desktop-shell-smoke.mjs
node --env-file=.env tests/desktop-workspace-smoke.mjs
# 新功能的本地回归与真实模型验收：
node --test tests/attachments.test.mjs tests/data-references.test.mjs tests/tasks.test.mjs tests/run-context.test.mjs tests/network-environment.test.mjs tests/worker-tasks.test.mjs
node tests/desktop-sidebar-smoke.mjs
node tests/desktop-features-smoke.mjs
node --env-file=.env tests/desktop-agent-live.mjs
```

## 导入并分析 Excel

1. 打开「经营数据」，点「导入 Excel」选择本机的 `.xlsx`。勾选工作表，确认各自的表头行，再保存。
2. 在工作表上框选一段数据，点「询问助手」。可以要求对比前后周期、按现有列拆分或绘制图表。需要模型解读时，表格工具在本机取数，模型接收所需的列信息、少量样例和汇总。
3. 打开回复里的图表，点「在原表中定位」回到取数范围。关闭并重开应用，可以继续查看已导入文件、最近的对话和图表。

应用保存导入时的本地副本。原文件更新后可重新导入，新副本和旧副本各自保留引用。

## 公共助手、联网与聊天附件

「经营数据」「分析图表」「定时任务」右上角都有助手开关。关闭重开或切换模块会保留当前对话、草稿、待发送引用和面板宽度；窄窗口使用抽屉。框选表格后出现「询问助手 / 复制」，跨页 Shift 选择、键盘扩选和边缘拖选都沿用工作表坐标。点「询问助手」会追加引用并聚焦输入框，用户确认问题后再发送。图表也可点选数据点、拖选区间或通过键盘选择，再把实际数据行加入同一引用篮子。

聊天输入框支持图片粘贴、文件拖放和原生附件选择。图片支持 PNG、JPEG、WebP、GIF，单张不超过 5 MB，一条消息图片总量不超过 20 MB，每条消息最多 12 个附件；模型收到实际图像内容，需要当前模型具备视觉能力。Excel 支持不超过 32 MB 的 `.xlsx`，先在聊天中确认工作表和表头，再沿用本机查询和图表工具分析，不需要额外的文件解析 API 或运行时 Skill。

联网开关控制 SDK 原生 `WebSearch` / `WebFetch`，沿用当前模型配置，无需独立搜索服务 Key。原生网页读取会先访问 `api.anthropic.com` 做域名安全预检，模型网关地址不会替代该地址。桌面版会将可用且路由一致的 Windows 固定 HTTP/HTTPS 系统代理传给 SDK 子进程；已有 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 配置优先，复杂的代理路由需按实际网络显式配置。工具活动保留真实结果、来源和错误。

## 通用定时任务

在「定时任务」填写任务内容、工作目录、执行时间和时区，可选择单次、每天、每周或固定分钟间隔，并设置联网与完成通知。支持暂停、启用、立即运行、取消和执行记录。任务只在应用运行时执行；休眠或关闭应用后错过的计划，下次启动最多补最近一次。聊天正在运行时，后台任务等待空闲。

每次后台执行使用独立 Agent 会话、配置目录和 `<所选工作目录>/.shop-assistant/tasks/<taskId>/<runId>` 目录。结果与工具过程保存在应用数据目录的 `scheduled-tasks/state.json`，默认保留最近 200 次，执行最长 10 分钟。取消或关闭应用会停止任务进程；通知失败单独记录，结果仍可回看。任务结果的「询问助手」只生成短草稿，并使用这次任务原先的工作目录。

本轮实现说明与验收记录见 [11.29 开发交付](docs/11.29/06-开发交付与验收.md)。

可用 [测试工作簿](docs/fixtures/shop-sales-test.xlsx) 验证。将「销售明细」的表头设为第 3 行，框选 `A18:G31`，询问「这周冰拿铁比上一周少卖多少杯，主要少在哪个渠道？请画每日销量趋势。」预期为 362 → 266 杯（下降约 26.5%）。外卖贡献 76 杯减量。其他验收数据见 [并行开发方案](docs/desktop-data-parallel-plan.md#测试工作簿和预期)。

## Windows 打包

运行 `npm run desktop:pack`，Windows x64 安装包输出到 `release/`。运行打包版时，将模型配置放在 `%APPDATA%\shop-assistent\.env`。如果启动时指定了 Electron 用户数据目录，就把配置放到指定目录。

## 技术结构

```text
frontend/      React 界面、聊天和工具卡片
desktop/       Electron 主进程、本地 Agent、进程通信和会话记录
desktop-dist/  桌面端编译产物
release/       Windows 打包产物
```
