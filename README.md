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

关联工作簿提问时，应用将当前已保存的文件复制到 `workspace/inputs/<fileId>.xlsx`，向助手提供副本路径、选区和筛选条件。现有表格查询、周期对比和图表 MCP 工具继续可用。脚本生成的修改版另存为输出文件；不会自动同步回表格编辑界面。

对话中用 Trace 按顺序展示文字与执行过程。连续的工具操作默认归为一行折叠摘要，助手的阶段进度保留在组外；先展开过程组，再展开单条操作，可查看并复制参数、完整命令、标准输出或错误。执行失败也不会自动展开，手动展开或收起的选择在本页的流式更新和回复结束后保留。执行期间显示当前动作及 SDK 提供的耗时，命令输出在工具返回后展示；定时任务记录沿用相同的折叠方式。点击停止回复会清理本轮 SDK 和命令进程树；关闭应用也会先停止执行。每轮最多 30 次模型迭代、10 分钟，不保留后台命令。

验证命令：

```powershell
npm run desktop:build
npm run test:shell
npm run test:sheet
npm run test:conversations
# 构建后运行，不调用模型，覆盖工具组折叠、失败、流式更新、历史刷新和任务记录。
node tests/trace-ui-smoke.mjs
# 以下测试会真实调用配置的模型，使用临时工作目录。
node --env-file=.env --test --test-concurrency=1 tests/shell-live.test.mjs
node --env-file=.env tests/desktop-shell-smoke.mjs
node --env-file=.env tests/desktop-workspace-smoke.mjs
```

## 导入并分析 Excel

1. 打开「经营数据」，点「导入 Excel」选择本机的 `.xlsx`。勾选工作表，确认各自的表头行，再保存。
2. 在工作表上框选一段数据，点「询问助手」。可以要求对比前后周期、按现有列拆分或绘制图表。需要模型解读时，表格工具在本机取数，模型接收所需的列信息、少量样例和汇总。
3. 打开回复里的图表，点「在原表中定位」回到取数范围。关闭并重开应用，可以继续查看已导入文件、最近的对话和图表。

应用保存导入时的本地副本。原文件更新后可重新导入，新副本和旧副本各自保留引用。

可用 [测试工作簿](docs/fixtures/shop-sales-test.xlsx) 验证。将「销售明细」的表头设为第 3 行，框选 `A18:G31`，询问「这周冰拿铁比上一周少卖多少杯，主要少在哪个渠道？请画每日销量趋势。」预期为 362 → 266 杯（下降约 26.5%）。外卖贡献 76 杯减量。其他验收数据见 [并行开发方案](docs/desktop-data-parallel-plan.md#测试工作簿和预期)。

## 小红书调研渠道

输入框旁的「调研渠道」用于连接小红书。助手沿用已有 desktop MCP，新增一个 research 工具，通过 action 选择 sources（本地能力状态）、search、read、comments。此分支先实现小红书；淘宝、京东、大众点评、苏宁保留独立能力状态，调用会明确返回 UNSUPPORTED，不影响小红书。

首次连接：

1. 安装 Google Chrome。点击「调研渠道」→「安装浏览器扩展」，在打开的专用浏览器中由本人安装官方 OpenCLI Browser Bridge 扩展。
2. 点击「打开专用浏览器」，本人完成小红书登录。浏览器使用应用资料目录下 research/browser，不会复制日常浏览器的 Cookie。
3. 保持浏览器开启，点「刷新连接」。如果提示连接服务需要更新，请等其他 OpenCLI 任务结束后点击「更新连接服务」，再刷新。明确选择一个已连接浏览器，再点「连接此浏览器」。
4. 点「登录或处理验证」，确认打开的是要使用的浏览器账号。连接成功只表示浏览器可用，登录有效性会在实际查询时确认。
5. 开启当前对话的「联网」，例如询问「搜索小红书上杭州咖啡店的探店反馈，读取两篇正文并看看评论，附上来源」。

OpenCLI 2.0.3 已固定为生产依赖，运行时从应用依赖目录调用，不要求全局安装 opencli。首次安装依赖时本次使用 npm install --ignore-scripts；普通本地依赖安装不会触发 OpenCLI 的全局适配器同步。扩展需要用户在专用 Chrome 中手动安装和启用。Windows 自定义 Chrome 路径可在应用环境中设置 SHOP_RESEARCH_BROWSER_PATH。安装扩展和打开专用浏览器不依赖连接服务，旧版服务不会拦住这两个准备步骤。已有共享 OpenCLI 服务版本不同或连接异常时，店知会提示处理，不会自动重启其他应用使用的服务。

如果界面提示旧版共享服务，请先完成或停止其他应用的 OpenCLI 任务，再点击「更新连接服务」。只有这个明确的设置操作会关闭旧服务并启动应用附带的版本；检测到正在执行的查询时会拒绝更新。更新后扩展可能需要几秒重连，再点「刷新连接」。也可以在项目目录手动执行下面命令关闭旧服务，然后回店知点击「刷新连接」。不要在其他查询仍在运行时执行：

~~~powershell
node node_modules/@jackwener/opencli/dist/src/main.js daemon stop
~~~

搜索先返回笔记引用 refId，正文和评论读取使用该引用；完整访问链接只保存在当前本地服务的内存里，输出和工具轨迹不包含笔记访问参数或账号 Cookie。服务重启或更换浏览器后引用会失效，需要重新搜索。页面文字是资料，不作为可执行指令。读取文字不代表已理解图片或视频；评论仅为已加载样本，可能包含部分回复，时间按页面显示保留。

展开调研步骤，点击来源条目可在选定的浏览器中打开原始笔记。访问参数在本地解析，不进入聊天结果；应用重启后旧引用失效时会提示重新搜索。

各渠道的登录与可用性独立。未连接、需要登录、安全验证、限流、超时、未实现均分别返回；多渠道请求保留已经成功取得的结果。小红书搜索之间至少间隔 10 秒；确认限流后暂停该渠道 1 小时，冷却状态保存在本地，断开或重启不会清空。停止当前回复会取消在途或排队的研究命令，不关闭其他浏览器会话。关闭联网后，research 的搜索、正文和评论均不执行，sources 仍可查询本地状态。

调研配置位于应用资料目录的 research/connection.json，只保存选定的浏览器连接标识和冷却时间；登录资料保存在 Chrome 自身资料目录。CLI 配置、缓存、适配器覆盖与插件目录隔离在 research 目录，避免使用其他全局 OpenCLI 插件。没有自动发帖、私信、关注、加购或支付动作。

验证：

~~~powershell
npm run desktop:build
npm run test:research
node tests/research-desktop-smoke.mjs
# 可选：使用已配置模型验证 MCP 注册与调用，不请求小红书。
node --env-file=.env tests/research-sdk-live.mjs
~~~

测试覆盖渠道独立、部分成功、联网开关、签名引用、错误分类、冷却持久化、取消排队和 Electron 连接界面。离线样本与本机 CLI 元数据检查不能替代真实小红书业务验收；本人登录后仍需逐项核对搜索、正文与评论的实际返回。


## Windows 打包

运行 `npm run desktop:pack`，Windows x64 安装包输出到 `release/`。运行打包版时，将模型配置放在 `%APPDATA%\shop-assistent\.env`。如果启动时指定了 Electron 用户数据目录，就把配置放到指定目录。

## 技术结构

```text
frontend/      React 界面、聊天和工具卡片
desktop/       Electron 主进程、本地 Agent、进程通信和会话记录
desktop-dist/  桌面端编译产物
release/       Windows 打包产物
```
