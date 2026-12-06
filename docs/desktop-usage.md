# Lantern 桌面使用与验证

[返回项目首页](../README.md) · [调研渠道接入](research-channels.md)

本文整理桌面交互、本机文件与 Excel 的操作细节，以及相关验证命令。命令在仓库根目录执行。

## 桌面使用与运行中引导

「闲鱼托管」使用固定版本的 [GuDong2003/xianyu-auto-reply-fix](https://github.com/GuDong2003/xianyu-auto-reply-fix) 本地后端与原生管理界面，统一负责账号、消息、AI 回复、订单与自动发货。Lantern管理服务的准备、启动、停止和工作台会话，不再运行原来的闲鱼托管执行器。首次使用请在工作区准备服务，或运行 `npm run gudong:setup`；具体配置、许可证和验证说明见 [接入说明](../integrations/gudong/README.md)。

桌面版在本机解析 Excel、保存会话和运行表格工具，并通过配置的模型网关获取助手回复。

开发运行需要 Node.js 22.12+ 和 pnpm。在仓库根目录执行：

```powershell
npm ci --include=optional
pnpm --dir frontend install --frozen-lockfile
npm run desktop:start
```

开发版支持读取仓库根目录的 `.env`。首次配置可复制根目录的 `.env.example` 为 `.env`，再填入模型网关配置和凭据。修改配置后重新打开应用。

助手运行期间仍可输入补充要求。按 Enter 或点「暂存引导」，内容进入输入框上方的待发送区，可编辑或删除；点击「引导」才会送入当前任务。界面先显示「等待接入」，收到 SDK 对应消息的消费回执后显示「已接入」。接入时机由 SDK 决定，不强制停止正在执行的工具。当前版本的引导支持文字，沿用本轮已授权的工具和资料。

如果本轮在点击引导前结束，待发送内容保留，按钮变成「发送」，可作为下一轮继续。停止回复会关闭本轮输入流，未确认接入的消息标记为「未接入」；已接入的引导随对话历史保存。

调研遇到未连接、需要登录或安全验证时，对话中显示非阻塞登录卡片，每轮每渠道一张。助手继续处理原任务允许的其他来源；限定只查某渠道时不擅自替代。卡片提供打开绑定浏览器、检查状态，以及「我已登录，请检查」「这次跳过」「补充说明」三种回复。点击「发送」并被程序接收后，原卡片立即关闭，不等待登录检查成功或助手回复结束；检查失败由助手说明，需要再次操作时可展示新卡片。程序检查结果与用户说明通过插话通道交给当前任务；任务已结束时由这次明确发送启动接续回复，停止或登录成功本身不会自动重启任务。检查期间原任务结束时保留结果，提示再次发送。

从卡片打开登录后，返回应用会自动检查，最多触发三次且间隔至少5秒。检查仅使用当前绑定的浏览器：B站读取登录接口的布尔状态，其他渠道使用固定的可见登录/验证标记；公开首页、缺失标记、超时都不会当成登录成功。未知结果显示「暂时无法确认」，可以重试或尝试查询。检测只返回状态，不导出 Cookie、账号名称或凭据。查询成功时间保存为历史信息，重启后仍需确认当前登录。

「调研渠道」中将「刷新浏览器连接」与「检查登录状态」区分，已绑定时只有一个登录入口，使用相同浏览器。浏览器选择、更换及断开收在「管理连接」。限流冷却不会因检查或重新登录被清除。

渠道恢复验证：构建后运行 `npm run test:channel-ux`、`npm run test:channel-ux:ui` 与 `node tests/research-desktop-smoke.mjs`。配置模型后运行 `node tests/channel-recovery-desktop-live.mjs` 验证真实工具失败、卡片生成、非阻塞继续、运行中插话与结束后接续；使用临时应用资料，不需要真实平台账号。截图位于 `output/channel-ux/`。

插话验证：`npm run test:steering`（队列和状态）、`npm run test:steering:ui`（界面）；配置模型后可运行 `node --env-file=.env --test tests/steering-live.test.mjs` 和 `node tests/steering-desktop-live.mjs`，验证真实 SDK 与桌面完整链路。UI 截图位于 `output/steering/`。

## 本机 Shell 与文件工具

助手通过 Claude Agent SDK 的内置 `Bash`、`Read`、`Write`、`Edit`、`Glob`、`Grep` 工具直接处理本机任务。Windows 需要安装 [Git for Windows](https://gitforwindows.org/)。应用会从 Git 安装位置和 PATH 查找 Git Bash；自定义安装位置可以在 `.env` 配置：

```dotenv
CLAUDE_CODE_GIT_BASH_PATH=F:\Git\bin\bash.exe
```

点击左侧「新对话」，在输入框上方选择本机工作文件夹，也可从最近使用的目录中选择。未指定时使用 `%APPDATA%\shop-assistent\workspace`。第一条消息发出后，该对话与目录固定绑定；聊天页不再显示目录选择、路径或锁定提示，左侧按工作文件夹组织历史对话。停止回复也不会解锁目录，使用其他目录需要新建对话。

Shell 在所选目录中执行，生成文件默认放到其 `outputs`。这是工作目录，不是文件系统沙箱；命令使用启动应用的 Windows 用户权限。Node.js、Python 和第三方库由本机提供，安装包不会自动附带 Python。助手执行前会检查实际可用环境。工作文件夹失效时阻止执行，恢复原路径后可点「重新检查」继续，不会替用户重建目录或切换到其他位置。

工作目录选择和历史索引保存在应用数据目录的 `chat-state.json`，每段对话及其独立模型会话保存在 `chat-sessions/<id>.json`。旧版 `conversation.json` 和 `conversations/*.json` 会在首次启动时导入默认目录，原文件保留。重启会恢复上次打开的对话或尚未发送的新对话目录。

关联工作簿提问时，应用将当前已保存的文件复制到 `workspace/inputs/<fileId>.xlsx`，向助手提供副本路径、选区和筛选条件。现有表格查询、周期对比和图表 MCP 工具继续可用。脚本生成的修改版另存为输出文件；不会自动同步回表格编辑界面。

对话中用 Trace 按顺序展示文字与执行过程。连续的工具操作默认归为一行折叠摘要，助手的阶段进度保留在组外；先展开过程组，再展开单条操作，可查看并复制参数、完整命令、标准输出或错误。执行失败也不会自动展开，手动展开或收起的选择在本页的流式更新和回复结束后保留。执行期间显示当前动作及 SDK 提供的耗时，命令输出在工具返回后展示；定时任务记录沿用相同的折叠方式。点击停止回复会清理本轮 SDK 和命令进程树；关闭应用也会先停止执行。对话和定时任务默认不限制总执行时长，每轮最多 30 次模型迭代，不保留后台命令。

包含渠道调研、经营数据查询或网页查询的回复会显示「查看调研流程」。打开后可在画布中查看渠道、实际操作与资料关系，点击节点查看参数、返回资料、样本局限和完整结果。小红书、京东、苏宁易购等渠道按实际调用识别；分支表示资料关系，不表示多 Agent 并发。正文、原有 Trace 和查询逻辑保持原有行为。历史流程从已保存的调用记录恢复；缺少返回的历史操作显示「未完成」，已记录取消的操作显示「已停止」。来源引用可能随浏览器连接变更或应用重启失效，此时需重新查询，已保存的结果仍可查看。

流程图验证：先运行 `npm run desktop:build`，再运行 `npm run test:workflow` 和 `npm run test:workflow:ui`。UI 测试使用受控调用事件，不访问真实渠道或模型；截图保存到 `output/workflow-smoke/`。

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

可用 [测试工作簿](fixtures/shop-sales-test.xlsx) 验证。将「销售明细」的表头设为第 3 行，框选 `A18:G31`，询问「这周冰拿铁比上一周少卖多少杯，主要少在哪个渠道？请画每日销量趋势。」预期为 362 → 266 杯（下降约 26.5%）。外卖贡献 76 杯减量。其他验收数据见 [并行开发方案](desktop-data-parallel-plan.md#测试工作簿和预期)。

