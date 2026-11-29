# 附件、多模态与 Excel 处理方案

## 1. 结论

图片和 Excel 可以共用选择、粘贴、拖入和附件状态组件，但进入 Agent 后走不同链路。

- 图片需要把实际图片内容交给支持视觉的模型。
- Excel 需要本机解析、保存来源并提供可查询工具，不能只发送文件名，也不能默认模型能读取任意文件路径。
- 当前项目已具备 ExcelJS 解析、工作簿存储和 MCP 查询工具，优先复用。
- 根据用户最新决定，本轮不增加 skill，继续使用现有数据工具和提示词。

## 2. 别人的几类实现

| 实现 | 已核查来源与做法 | 对店知的适用性 |
| --- | --- | --- |
| Anthropic 官方 `xlsx` skill | `openpyxl` 读写结构和样式，`pandas` 批量分析，`markitdown` 快速预览，LibreOffice 重算公式 | 适合完整的 Excel 创建、编辑和导出；Windows 桌面首版整套引入依赖较多 |
| Claude Agent SDK + 本机工具 | SDK 提供执行与工具编排；读取 xlsx 仍依赖解析库、脚本或自建工具，不能把 SDK 的普通 `Read` 等同于 Excel 引擎 | 与现有应用相符，可通过 MCP 封装限定的读取、汇总与图表能力 |
| Node ExcelJS / SheetJS | 应用解析工作簿，保留工作表、单元格、日期、公式与结果等结构，再按需提供给模型 | 店知已有 ExcelJS 4.4.0，无需为了聊天附件另选解析框架 |
| MarkItDown 转 Markdown | 方便模型浏览表格文本；Anthropic skill 也将它列为 quick look | 适合预览，不替代保留 A1 坐标、筛选范围和多工作表关系的查询模型 |
| Mate Work 附件 | 上传到 `/upload/agent-input` 后在消息中传 `key/name/mime/size` | 可以参考上传与引用分离；该前端代码不能证明上游的 Excel 解析方式 |

官方 xlsx skill 当前源码明确指出：`openpyxl` 不计算公式，`data_only=True` 读取的是缓存值；使用 pandas/Markdown 也可能失去公式或精确单元格语义。仅仅“装上 skill”不会解决这些问题。

本轮仅把公开 SKILL.md 当作调研材料，没有安装或执行它。查询到的官方 xlsx 目录许可证为 Apache-2.0，实际复用时仍应保留对应版本的许可证文件。

## 3. 店知现有能力

- `desktop/data/workbook-reader.mts` 使用 ExcelJS，处理日期、富文本和公式缓存结果，并保留 Excel 行号。
- `desktop/data/workbook-store.mts` 保存本地副本与 manifest，并按文件内容生成版本；当前单个 Excel 输入上限为 32 MB。
- `desktop/data-tools.mts` 已有 `describe_workbook`、`read_range`、`query_table`、`compare_periods`、`create_chart`。
- 工具返回受限样例、聚合结果与 resultId，不要求把整个工作簿塞入提示词。
- `ContextReference[]` 支持多个表格与图表片段；`ConversationResources` 保存当前会话已接收的附件、工作簿与历史引用。

聊天 Excel 使用私有只读适配器复用读取和查询能力，不加入经营数据文件库。正式导入只保留在“经营数据 → 导入 Excel”。

## 4. 推荐的附件流程

```text
选择 / 粘贴 / 拖入
        ↓
文件校验与本地副本 → AttachmentRecord
        ├─ image → 真实图片内容 → 模型视觉输入
        └─ xlsx → 自动识别表头的只读工作簿适配器
                                              ↓
                                  describe / read / query / compare / chart
```

### 附件状态

`preparing → ready`；失败进入 `failed` 并提供重试或移除。旧版待确认附件可直接恢复为可发送状态。

图片和 Excel 都能直接发送。Excel 自动识别表头用于便捷取数，模型也可读取实际附件并用脚本选择表头；旧版曾确认的表头继续保留。发送不会触发 `commitImport`。消息收到 `message_accepted` 后，只清空该次提交的待发送项，历史附件仍可查看，后续轮次仍可访问已接收的资料。

桌面 IPC 使用附件 ID 和工作簿 ID，渲染进程不能传入任意原生文件路径。Agent 的资料发现工具提供已关联附件的真实路径、正式工作簿的本轮输入副本，供模型自主选择业务 MCP 或 Shell/脚本。

### 图片

通过 SDK 结构化用户消息传实际 image content，而不是在字符串里写一个路径。图片类型、大小、分辨率和数量按模型网关的实际限制校验；独立验证模型真的看到了像素。

真实 SDK 验收已用随机四位数字图片检查视觉输入，并验证无新附件的下一轮仍能回忆图像内容；记录见 `evidence/backend-sdk-live-verification.json`。

### Excel

复用现有 `.xlsx` 解析。模型根据工具描述和参数 schema 自主决定发现、取数、聚合、比较、脚本及绘图。工具持续注册到 SDK 的应用 MCP；没有新选区时仍可发现当前会话已关联资料，历史片段可通过 `referenceId` 重新选用，新会话不会继承其他会话的资料。

`.csv` 可作为下一步，需明确编码、分隔符、日期及数值格式。`.xls`、带密码文件和宏工作簿不自动宣称支持。

### 数据语义

- 明确区分空值、真正的 0、公式无缓存、错误值与不参与统计的文本。
- ExcelJS 不是公式计算引擎；缺少缓存结果时标记未计算，不能当成 0。
- 隐藏行、筛选行、合并单元格与多表头要在导入/查询范围中明确处理。
- 日期按业务日历读取；不要因为时区转换偏移一天。
- 保留原文件与版本，分析和生成图表使用可追溯的 resultId。

脚本继续使用现有 Shell 环境和已安装的库。ExcelJS 不提供公式重算或宏执行；生成图片通过 `show_image` 展示，文件通过 `publish_file` 发布，脚本数据可登记为交互图表。

## 5. 本轮不增加 skill

用户已明确决定暂不增加 skill。本轮删除新建 `shop-sheet-analysis`、安装通用 xlsx skill、打包插件和技能加载接线等工作，亦不为此修改 `settingSources`。

现有 `desktop/agent.mts` 的提示词和 MCP 工具描述继续承担来源、日期、空值、版本和真实结果的分析约定，不规定每次必须按固定顺序调用工具。

前文对官方 xlsx skill 的介绍只作为调研参考，不构成安装或开发计划。附件功能仍由本机文件处理、ExcelJS、工作簿存储、查询工具与聊天组件完成。

## 6. 验收

- 在聊天中粘贴一张没有文字说明的图片，验证回答与实际画面相关。
- 从聊天直接发送已有测试工作簿，自动识别销售明细第 3 行表头，并确认正式数据文件库仍为空。
- 使用现有夹具核验 362 → 266 杯和外卖减量 76 杯，答案附范围与单位。
- 同一条消息可同时携带图片、Excel 和多段引用；失败附件可独立重试/移除。
- 重启可恢复附件与工作簿引用；来源失效时明确说明，不能静默使用错误文件。
- 对空值、公式无缓存、筛选后的不连续行进行针对性回归。

## 7. 来源

- [Anthropic 官方 xlsx skill](https://github.com/anthropics/skills/blob/main/skills/xlsx/SKILL.md)
- [Anthropic skills 仓库与使用说明](https://github.com/anthropics/skills)
- [Claude Agent SDK skills](https://platform.claude.com/docs/en/agent-sdk/skills)
- [ExcelJS 文档与 Formula Value](https://github.com/exceljs/exceljs#formula-value)
- [Microsoft MarkItDown](https://github.com/microsoft/markitdown)
- 本地：`desktop/data/workbook-reader.mts`、`desktop/data/workbook-store.mts`、`desktop/data-tools.mts`、`desktop/agent.mts`。
