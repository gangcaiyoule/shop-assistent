# Lantern

**面向小店经营者的 AI 经营助手**

Lantern 将经营数据分析、市场调研和店铺日常工作放进一个 Windows 桌面工作台。店主可以导入 Excel，用自然语言追问经营变化，结合外部渠道资料形成判断，并查看助手的取数依据与执行过程。

项目从一个具体问题出发：**「这周冰拿铁比上一周少卖多少杯，主要少在哪个渠道，下周该怎么办？」** 围绕这个问题，Lantern 帮助店主定位变化、核对证据、形成建议，并在数据更新后重新计算。

[演示视频](https://hdu-help.feishu.cn/wiki/MvnNwOUUKiTCdLkz2EJcXHCqnRb) · [参赛说明](docs/submission/说明文档.md) · [测试与优化记录](docs/submission/evidence/) · [快速开始](#快速开始)

## 演示与参赛材料

本项目参加「字节跳动新生意创造者 AI 挑战赛」初赛，选择「为小店经营者设计一个 AI 经营助手」赛题。

| 材料 | 内容 |
| --- | --- |
| [演示视频](https://hdu-help.feishu.cn/wiki/MvnNwOUUKiTCdLkz2EJcXHCqnRb) | 通过飞书云文档查看演示视频「字节初赛 lantern.mp4」 |
| [参赛说明文档](docs/submission/说明文档.md) | 产品价值、核心流程、Demo 场景、测试与优化 |
| [测试证据](docs/submission/evidence/) | 5 条用例在优化前后的真实模型与工具运行记录 |

参赛材料中的部分历史名称仍为「店知」，对应同一项目，当前产品名称为 **Lantern**。材料中的测试结论以各自记录的场景与版本为准。

## 核心能力

| 场景 | 可以怎样使用 | 可以检查什么 |
| --- | --- | --- |
| 经营数据分析 | 导入 Excel，选中数据，询问周期变化、渠道差异并绘制图表 | 取数范围、工具返回、图表来源，可从图表定位回原表 |
| 多渠道调研 | 查询小红书笔记、电商商品和 B站视频，读取详情、评论样本或可用字幕 | 来源条目、实际取得的字段、样本限制与调研流程 |
| 内容与店铺运营 | 在明确授权后发布小红书内容或回复评论；在闲鱼托管工作台配置接待与交付规则 | 操作过程、平台返回，以及工作台内的账号、订单和交付状态 |
| 本机文件处理 | 选择工作文件夹，让助手读取资料、执行脚本并生成报告或处理后的文件 | 完整命令、输出或错误，以及保存在本地的生成文件 |

对话期间可以补充要求，也可以停止执行。工具过程以可展开的 Trace 展示；包含调研或数据查询的回复还可打开「查看调研流程」，检查操作与资料之间的关系。具体交互见 [桌面使用说明](docs/desktop-usage.md)。

## 试一次经营诊断

使用仓库中的 [测试工作簿](docs/fixtures/shop-sales-test.xlsx)，可以复现一个明确的分析场景：

1. 打开「经营数据」，点击「导入 Excel」，选择测试工作簿。
2. 勾选「销售明细」，将表头设为第 **3** 行并保存。
3. 在表格中框选 `A18:G31`，点击「询问助手」。
4. 输入：「这周冰拿铁比上一周少卖多少杯，主要少在哪个渠道？请画每日销量趋势。」
5. 检查回答与图表，并通过「在原表中定位」回查取数范围。

测试数据的预期结果为：销量从 **362 杯降至 266 杯**，减少 **96 杯，约 26.5%**；其中外卖渠道贡献 **76 杯**减量。这里能确认销量变化及其渠道分布；解释变化原因，还需要缺货、促销等其他证据。

随后可以连接调研渠道，继续查询竞品或原料价格。外部资料的展示价格、评论样本和发布时间需要单独核对，不能直接作为本店销量变化的原因。更多测试数据见 [工作簿与预期结果](docs/desktop-data-parallel-plan.md#测试工作簿和预期)。

## 快速开始

### 环境要求

- **Windows x64**：当前桌面打包与小红书兼容程序面向此平台。
- **Node.js 22.12+、pnpm**：安装依赖与运行开发版。
- **Git for Windows**：本机 Shell 工具需要 [Git Bash](https://gitforwindows.org/)。
- **可用的模型网关与凭据**：用于助手回复和模型驱动的工具调用。

### 安装与配置

在仓库根目录执行：

```powershell
npm ci --include=optional
pnpm --dir frontend install --frozen-lockfile
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

编辑根目录的 `.env`，按 [.env.example](.env.example) 配置以下项目：

| 配置项 | 用途 |
| --- | --- |
| `ANTHROPIC_BASE_URL` | 模型网关地址 |
| `ANTHROPIC_AUTH_TOKEN` | 网关访问凭据 |
| `CLAUDE_MODEL` | 网关支持的模型名称 |
| `CLAUDE_CODE_GIT_BASH_PATH` | 可选；无法自动找到 Git Bash 时指定其可执行文件路径 |

`.env` 只保存在本机，不要提交凭据。完成配置后启动应用：

```powershell
npm run desktop:start
```

修改模型配置后，重新打开应用。调研渠道与闲鱼托管按需准备，各自的浏览器或服务要求见下一节。

### 本地数据与工作目录

新建对话时可以选择本机工作文件夹，第一条消息发出后，该对话与目录绑定；生成文件默认写入其中的 `outputs/`。未选择时使用 `%APPDATA%\shop-assistent\workspace`。

Excel 在本机解析，会话与导入副本保存在本地；模型仍会接收完成任务所需的上下文、数据或工具结果。Shell 使用启动应用的 Windows 用户权限，所选目录是工作目录，不是文件系统沙箱。Python 与额外第三方库需由本机提供。

## 平台支持与当前状态

在输入框的「对话工具 → 调研渠道」中连接所需渠道，再开启联网。各渠道的登录、引用与限流状态独立管理；需要登录或安全验证时，由本人在对应浏览器中处理。

| 渠道 / 模块 | 当前能力 | 接入与验证范围 |
| --- | --- | --- |
| 小红书 | 笔记搜索、详情与评论样本；明确授权后的内容发布与评论回复 | 独立 MCP 服务，扫码登录；首次需下载专用浏览器。发布返回成功不等于审核通过或公开展示。[接入说明](docs/research-channels.md) |
| 京东 | 商品搜索、详情、展示价格与评论样本 | Chrome + OpenCLI 扩展；完整真实业务及安装包查询尚未通过验收，页面适配和限流仍需核对。[记录与限制](docs/research-channels.md) |
| 苏宁易购 | 商品搜索、规格与评论样本 | 独立 Playwright 浏览器；已有单商品在线验收记录，不能据此推断全部商品或近期评价均可取得。[接入与记录](docs/research-channels.md) |
| B站 | 视频搜索、简介、评论与可用字幕 | Chrome + OpenCLI 扩展；已有搜索、简介与评论在线记录，登录后字幕等流程尚未验收。[能力与限制](BILIBILI.md) |
| 闲鱼商品调研 | 商品搜索与详情 | 独立 Playwright 浏览器；登录后的完整在线流程待补充验收，不支持评价或留言。[使用与验证](tests/README-xianyu.md) |
| 闲鱼托管 | 账号、消息、AI 回复、订单与自动发货工作台 | 接入固定版本的 GuDong2003 本地服务；需 Python 3.12 或 uv，服务内另行配置模型和规则。真实接待与交付需账号及测试买家验收。[接入说明](integrations/gudong/README.md) |

商品展示价不等于实际采购成本或成交价；评论仅代表已取得的样本。视频简介和字幕不代表已理解画面。渠道不可用、需要登录、限流或查询失败会分别展示，已有成功结果可以保留。

普通调研与文案创作不授权对外发布。闲鱼托管需在工作台中核对规则并启用账号；本地服务启动成功不代表账号已连接或自动回复已开启。

## 技术结构与开发

桌面外壳使用 **Electron**，界面使用 **React**；本地 Agent 通过 **Claude Agent SDK** 连接配置的模型网关，调用表格、文件、Shell 与渠道工具。Excel 处理使用 ExcelJS，渠道接入按平台使用独立 MCP、OpenCLI 或 Playwright。

```text
frontend/              React 界面、经营数据、聊天与工具卡片
desktop/               Electron 主进程、本地 Agent、IPC 与会话管理
integrations/gudong/   闲鱼托管服务接入与嵌入工作台
resources/xiaohongshu/ 小红书 MCP 兼容程序说明与许可证
vendor/gudong-xianyu/  固定版本的闲鱼服务源码
tests/                 自动化测试与联调脚本
docs/                  使用说明、设计材料与参赛证据
```

### 构建与验证

在仓库根目录执行：

```powershell
npm run desktop:build
npm run test:sheet
npm run test:shell
npm run test:conversations
npm run test:research
```

`desktop:build` 同时验证桌面端 TypeScript 编译和前端生产打包。上述测试不能替代真实模型、平台账号或安装包验收；UI 与在线验证命令见 [桌面使用与验证](docs/desktop-usage.md)、[渠道接入与验证](docs/research-channels.md) 和各平台专题文档。

### Windows 打包

```powershell
npm run desktop:pack
```

Windows x64 安装包输出到 `release/`。打包会准备固定版本的小红书兼容程序，开发机缺少该程序时需要 Go 和 Git 从固定源码构建，详见 [兼容程序说明](resources/xiaohongshu/README.md)。

打包版的模型配置放在 `%APPDATA%\shop-assistent\.env`；指定了 Electron 用户数据目录时，放入指定目录。当前内部目录、包名与部分安装配置仍沿用旧名称，排查时请以仓库实际配置为准。

## 文档与第三方说明

- [桌面使用与验证](docs/desktop-usage.md)：运行中补充要求、登录恢复、本机文件、会话、Excel 与 Trace。
- [调研渠道接入与验证](docs/research-channels.md)：浏览器连接、平台限制、故障处理与历史在线验收。
- [B站接入](BILIBILI.md) · [闲鱼商品调研](tests/README-xianyu.md) · [闲鱼托管](integrations/gudong/README.md)。
- [本机 Shell 验证记录](docs/shell-validation.md) · [参赛说明](docs/submission/说明文档.md) · [测试与优化证据](docs/submission/evidence/)。
- [第三方来源与许可证](THIRD_PARTY_NOTICES.md)：闲鱼集成包含 AGPL-3.0 组件，分发时须保留对应源码与许可说明；根 `package.json` 的 ISC 字段不代表整个集成发行物的许可证。
