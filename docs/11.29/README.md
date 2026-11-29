# 11.29 方案：联网、多模态、定时任务与公共助手

调研与开发日期：2026-11-29。当前实现已汇总到 `11-29/main`。首版交付见 [06-开发交付与验收.md](06-开发交付与验收.md)，本次问题修复、产物回传及最新验证以 [07-问题修复与回归验收.md](07-问题修复与回归验收.md) 为准。

## 当前结论

1. **联网优先启用现有 Claude Agent SDK 的 `WebSearch` 和 `WebFetch`。** 已核查 `hduhelp-neo/agent-executor`：Neo 保留 SDK 默认内置工具，两项能力均为 SDK 原生工具，未另写对应的搜索/抓取 MCP。
2. **原生抓取链路已完成诊断和成功验证。** 首次 WebFetch 直连未通过域名安全预检；随后定位为 SDK 未继承本机系统代理，桌面进程补齐继承后已真实读取网页。保留首次失败记录和后续证据，没有另建抓取 MCP。
3. **Excel 复用现有 ExcelJS、本机工作簿存储和 MCP 数据工具，本轮不增加 skill。** 聊天附件只是新增入口；分析约定继续使用现有工具描述和提示词，不新增 skill、插件或其加载机制。
4. **定时任务先做通用模块。** 用户填写任务说明与时间，调度器启动独立 Agent 执行；暂不开发新闻、营收、异常阈值或商机的专用展示。
5. **按用户确认的三条子 agent 工作线并行。** A 负责公共侧栏、表格、图表及前端交互；B 负责联网、多模态及附件；C 负责通用定时任务及其界面；主 agent 负责共享协议、IPC、进程接入、会话隔离和整体验收。四个 worktree 已按此分工开发。

当前方案已根据用户补充核查 Neo 的实际执行器，并更新为优先使用两项原生联网工具；自定义搜索或抓取后端只保留为可选扩展。Neo 的源码核验与之前的 Windows 最小验证分别保留，不混淆为同一次验证。

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [01-联网能力调研与方案.md](01-联网能力调研与方案.md) | hdu-mate、Claude SDK、DeepSeek harness、Codex 的实现；实际验证；配置需求与选型 |
| [02-附件与Excel处理方案.md](02-附件与Excel处理方案.md) | 图片与 Excel 的不同链路、常见实现、现有能力复用；本轮不加 skill |
| [03-通用定时任务方案.md](03-通用定时任务方案.md) | 任务定义、调度、独立执行、记录、通知与本机生命周期 |
| [04-并行开发拆分与验收.md](04-并行开发拆分与验收.md) | 三条子 agent 工作线、共享文件所有权与验收要求 |
| [05-页面交互设计.md](05-页面交互设计.md) | 已确认的页面范围、选区交互、公共侧栏与 shadcn 组件选型 |
| [06-开发交付与验收.md](06-开发交付与验收.md) | 最终实现、四个 worktree、配置方式、自动测试与真实模型验收 |
| [07-问题修复与回归验收.md](07-问题修复与回归验收.md) | 附件直发、发送清空、稳定 MCP、跨轮取数、复杂图表、文件回传、日历及旧产物恢复 |
| [designs/index.html](designs/index.html) | 五页独立交互设计稿，可直接用浏览器打开 |
| [designs/00-overview.png](designs/00-overview.png) | 五页设计总览 |
| [evidence/native-search-probe.json](evidence/native-search-probe.json) | 原生 WebSearch 最小验证记录，无凭据 |
| [evidence/native-fetch-probe.json](evidence/native-fetch-probe.json) | 原生 WebFetch 工具失败记录，无凭据 |
| [evidence/neo-native-web-source-review.json](evidence/neo-native-web-source-review.json) | Neo 执行器原生联网工具的源码核验 |
| [evidence/source-manifest.json](evidence/source-manifest.json) | 调研来源、源码版本及公开链接 |

## 这轮需要用户配置什么

| 能力 | 当前配置要求 |
| --- | --- |
| SDK 原生搜索与网页读取 | 沿用现有模型网关和凭据；本机已验证搜索与网页读取，桌面继承可用固定 HTTP/HTTPS 系统代理，无需独立搜索密钥 |
| 本机 HTTP 网页读取（备选） | 暂不纳入默认开发；仅在确认需要后另行评估 |
| 图片输入 | 复用现有模型网关；已用随机生成的四位数字图片完成真实视觉验证 |
| Excel 本机分析 | 已有 ExcelJS，不需要第三方解析 API 或 Office 账号 |
| DeepSeek 独立 Search/Fetch API | 仅在选择该可选后端时，需要可用的 DeepSeek API 凭据及正确接口地址 |
| 通用定时任务 | 本机版无新增云服务；依赖任务实际要调用的工具是否已配置 |

## 当前阶段边界

设计稿是开工前的交互方案。真实表格 Bug、附件通路、网页读取和任务调度的交付结果见 06 文档。`native-fetch-probe.json` 保留首次直连失败的历史证据；后续已定位系统代理继承问题并完成原生 WebFetch 的真实成功验证，详见 [联网与附件实现及验证](联网与附件实现及验证.md)。

业务仓库开始本轮调研时已有 `.gitignore` 的未提交改动，已保留，不由本轮修改。
