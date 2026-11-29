# 本机 Shell 验证记录

2026-11-29，基于 `desktop` 的 `d05c046`，在 `feat/shell` 的 Windows worktree 验证。运行时为 Node.js 22.19、Electron 42.11.18、Git Bash；真实模型测试使用项目已有网关配置，各用独立临时用户目录。

| 验证 | 结果 |
| --- | --- |
| `npm run desktop:build` | 退出码 0；桌面 TypeScript、前端 TypeScript 和 Vite 构建通过 |
| `node --test tests/conversation.test.mjs tests/shell.test.mjs tests/sheet.test.mjs` | 退出码 0；16/16 通过 |
| `node --env-file=.env --test --test-concurrency=1 tests/shell-live.test.mjs` | 退出码 0；3/3 通过 |
| `node --env-file=.env tests/desktop-shell-smoke.mjs` | 退出码 0；Electron 联调通过，无 renderer 异常 |
| `node --env-file=.env tests/desktop-workspace-smoke.mjs` | 退出码 0；工作目录与会话历史的 Electron 联调通过 |

真实模型执行覆盖命令失败、Write 写脚本、Bash 执行、Read 读取中文文件名输出和续接会话。停止测试检查实际子进程 PID 已消失。工作簿测试通过 Python 标准库读取 XLSX 副本，同时调用原有查询与图表 MCP；筛选后的图表销售额合计为 1370，工作簿源文件字节保持一致。

Electron 联调覆盖 IPC 到 SDK 的真实命令链路、Trace 成功和错误展示、展开输出、700px 窄窗口、重启历史恢复、助手面板宽度与选区恢复，以及停止回复和关闭应用时清理命令子进程。截图由测试生成在 `output/shell-smoke/`，该目录不提交。

工作目录联调使用两个带中文名称的临时门店目录，通过真实 Electron IPC 和模型执行命令，验证输出落在所选目录、对话开始后无法通过 IPC 改绑、不同对话的 SDK 会话独立，以及返回历史、重启与侧栏收起后保持绑定。目录临时移走时，应用阻止继续执行；恢复原路径后可继续原对话。测试替换原生目录选择器的返回值，不自动操作系统文件对话框；取消选择与选择后的全部业务逻辑实际运行。截图在 `output/workspace-smoke/`。

会话存储单测覆盖旧版当前及归档历史迁移、原文件保留、中断工具恢复、目录不可用、首条消息与目录选择的并发顺序，以及索引损坏时不覆盖用户数据。

本次验证是开发运行测试，未验证 NSIS 安装包。命令输出在 SDK 工具完成后展示，不是逐字符终端输出；执行期间展示运行状态和 SDK 提供的耗时。构建仍有现有的 bundle 大小提示，不影响构建结果。
