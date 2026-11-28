# 店知桌面端数据功能并行开发

这一轮交付「导入 Excel → 查看和框选数据 → 询问助手 → 看图 → 回查原表」。三组从同一个 `desktop` 基线开始，给用户的诊断对话入口继续使用现有界面。工作簿、会话中的选区和图表取数记录保存在本机。首版输入格式为 `.xlsx`。

- **设计稿** [经营数据](desktop-data-assets/01-data-workspace.png) · [导入预览](desktop-data-assets/02-import-preview.png) · [分析图表](desktop-data-assets/03-analysis-charts.png)
- **共享测试文件** [shop-sales-test.xlsx](fixtures/shop-sales-test.xlsx)。设计稿上的单元格地址用于示意，验收以本文列出的实际地址为准。

## 分工

| 负责人 | 任务分支 | 负责目录 | 交给其他人的东西 |
| --- | --- | --- | --- |
| **Agent A · 导入和本地文件** | `feat/desktop-data-import` | `desktop/data/` | 可由 Electron 和本地 Agent 共用的工作簿服务 |
| **Agent B · 数据页和导入交互** | `feat/desktop-data-ui` | `frontend/src/desktop/data/` | 工作簿列表、导入预览、表格选区、原表定位和侧栏容器 |
| **Agent C · 图表页** | `feat/desktop-charts` | `frontend/src/desktop/charts/` | 根据真实查询结果渲染的图表页，以及回查数据的回调 |
| **主任务 · 公共接线** | `desktop` | 公共协议、Electron 宿主、Agent 和应用入口 | 冻结共享类型，接上 IPC、表格工具、会话记录和导航，负责集成验证 |

### Agent A · 导入和本地文件

- 用 ExcelJS 打开选中的文件，列出工作表，按指定表头行返回预览。服务接收由 Electron 主进程选出的路径。Renderer 经 IPC 只接收 `previewId` 或 `fileId`。
- 确认后把导入时的文件副本和索引保存到 Electron 的 `userData`。以预览时的文件内容为准。取消或保存失败时，文件列表应保持原样。索引至少保留文件名、导入时间、所选工作表和各自的表头行。
- 提供列表、分页和 A1 读取方法。用测试工作簿核对真实日期、原始行号、`0` 和空值。新的导入使用新的 `fileId`，已有会话和图仍能引用旧副本。
- 验收时选择两张表，分别设表头为第 3 行和第 1 行。关闭应用或重启本地服务后，文件、工作表和表头仍能读出。

### Agent B · 数据页和导入交互

- 按两张设计稿实现文件列表、空态导入入口、工作表切换、表头选择、预览及确认。处理文件选择取消、读取失败和确认保存中的状态。切换预览有并发请求时，以最后一次实际选择为准。
- 表格显示原始 Excel 行列号。框选后把 `RangeRef` 交给现有聊天侧栏。发送时固定选区，后来换页、切表或重新框选只影响下一条消息。
- 接收主任务传来的 `locateRange`，切换到目标文件和工作表，滚动到范围并高亮。范围跨分页时，页码和高亮都从原始行号计算。
- 验收时用真实夹具定位 `销售明细!A18:G31`，从表格打开助手，再切到「商品清单」，确认已发消息仍标注原选区。

### Agent C · 图表页

- 按设计稿用现有 ECharts 呈现折线或柱状图，展示可用的周期对比、数据覆盖和来源。图表输入通过 props 传入，便于在 Agent 接线完成前验证。
- 图中的点、周期总量和变化率来自本机查询结果。图表层负责格式和交互。日期按时间排序，缺失点留空，实际的 `0` 正常显示。缺少字段或结果无法读取时给出可读的空态或错误。
- 「在原表中定位」调用 `onLocateSource(ref: RangeRef)`。如果有多个来源范围，提供各范围的入口，由应用导航交给数据页。
- 验收时用共享夹具的预期值测试。趋势图有 14 个日期点，对比区显示 362 杯、266 杯和 −26.5%，定位参数指向生成结果的工作簿和工作表。

### 主任务 · 公共接线

由主任务统一修改 `desktop/main.mts`、`desktop/preload.cts`、`desktop/protocol.ts`、`desktop/worker.mts`、`desktop/agent.mts`、桌面应用入口、共用聊天组件及依赖锁文件。公共类型开工时放到 `desktop/data-contract.ts`。三组如需增加共用依赖，先说明包名和用途，由主任务统一更新，避免三份锁文件冲突。

Agent 读取当前授权工作簿，使用 `describe_workbook`、`read_range`、`query_table`、`compare_periods`。筛选、分组和聚合使用当前工作表的列 ID。选区确定用户指的是哪段，Agent 可以读取同一工作簿中的参考数据。会话记录保存发送时的选区和已生成的图表，重开后仍能回看。使用远程模型时，表格工具在本机取数，模型收到回答所需的字段信息和有限的样例或汇总。

## 共享契约

### 工作簿与选区

```ts
type CellValue = string | number | boolean | null
type CellKind = 'text' | 'number' | 'date' | 'boolean' | 'mixed' | 'empty'

type SheetRef = { fileId: string; sheetId: string }
type RangeRef = SheetRef & { range: string }
type DataContext = SheetRef & { range?: string }

type Column = { id: string; label: string; kind: CellKind }
type DataRow = { excelRow: number; values: Record<string, CellValue> }

type SheetSummary = {
  sheetId: string
  name: string
  headerRow: number
  rowCount: number
  columnCount: number
}
type WorkbookSummary = {
  fileId: string
  fileName: string
  importedAt: string
  sheets: SheetSummary[]
}
type ImportPreview = {
  previewId: string
  fileName: string
  sizeBytes: number
  sheets: SheetSummary[]
}
type SheetPage = {
  sheet: SheetSummary
  columns: Column[]
  rows: DataRow[]
}
```

- `fileId` 指向一次导入的副本。 `sheetId` 在同一个工作簿内稳定，和用于展示的 `name` 分开。A1 地址只存 `A18:G31`，界面用工作表名拼接显示。
- `headerRow` 和 `excelRow` 从 1 开始。分页 `offset` 从 0 开始，从表头下一行计算，保留表中的空行位置，以最后一个有内容的行为结束。这个夹具的「销售明细」第一个数据行是 Excel 第 4 行，`offset: 14` 对应第 18 行。
- 表格列的 `id` 为 Excel 列字母，`label` 为原表头文字。按列 ID 读取和聚合，重复列名也能区分。数值保留为数字，日期单元格按 `YYYY-MM-DD` 传输，空值为 `null`。格式化文本只用于显示。
- 按下发送时，将 `DataContext` 固定在该轮。现有聊天调用扩展为 `send(runId, message, context?)`。普通对话仍可省略 `context`，表格侧栏有选区时给完整引用。

### 本地接口

沿用 Electron `preload` 的桥接方式。下表是 `shopDesktop.data` 应用接口，不需要另开 HTTP 服务。A 提供对应的本地服务方法，主任务负责原生文件选择和消息注册。

| 方法 | 参数 | 成功值 |
| --- | --- | --- |
| `pickWorkbook` | 无 | `ImportPreview \| null`。用户关掉原生选择器时返回 `null` |
| `previewSheet` | `{ previewId, sheetId, headerRow }` | `SheetPage`。返回指定表头及开头 8 条数据 |
| `commitImport` | `{ previewId, sheets: [{ sheetId, headerRow }] }` | `WorkbookSummary`。只登记选中的表 |
| `discardPreview` | `{ previewId }` | `null`。取消或换文件时释放旧预览 |
| `listWorkbooks` | 无 | `WorkbookSummary[]`，按导入时间降序 |
| `readSheetPage` | `{ fileId, sheetId, offset, limit }` | `SheetPage`，每次只返回请求的页 |
| `readRange` | `RangeRef` | `SheetPage`，包含范围内的列和原始行号。供本地 Agent 复用 |

前端通过 `{ ok: true, data }` 或 `{ ok: false, error: { code, message } }` 接收结果。建议沿用的错误码为 `INVALID_FILE`、`PREVIEW_EXPIRED`、`NOT_FOUND`、`INVALID_RANGE`、`READ_FAILED`、`WRITE_FAILED`。空工作表用可读状态呈现。应用只接受已确认导入或当前预览中的 ID，输入页大小和范围由本地服务校验。

### 查询结果与图表

```ts
type QueryResult = {
  resultId: string
  columns: { key: string; label: string; kind: CellKind; unit?: string }[]
  rows: Record<string, CellValue>[]
  sources: RangeRef[]
}

type ChartSpec = {
  resultId: string
  type: 'line' | 'bar'
  title: string
  xKey: string
  yKey: string
  seriesKey?: string
}

type Period = {
  from: string
  to: string
  total: number | null
  daysPresent: number
  daysExpected: number
}

type ChartPayload = {
  chartId: string
  spec: ChartSpec
  result: QueryResult
  comparison?: {
    baseline: Period
    current: Period
    absoluteChange: number | null
    percentChange: number | null
    unit?: string
  }
}
```

- 本机工具产出 `QueryResult`，并从实际取数行生成 `sources`。Agent 选择图型、结果列和标题。应用核对 `resultId` 和字段存在后，以 `chart_ready` 事件交给对应聊天轮次，图表页消费校验后的 `ChartPayload`。
- 比较窗口的起止日期都包含在内。`daysPresent` 统计指定商品或筛选条件下实际有记录的不同日期，有零销量记录的日期也算有记录。`total` 汇总有效数值，无有效值返回 `null`。
- `percentChange` 是百分数，比如 `-26.519...` 在界面显示为「−26.5%」。两段日期未覆盖完整、所选指标有空值，或基期为零时，完整周期的变化率用 `null`。覆盖或指标不完整时，`absoluteChange` 也用 `null`，界面可同时显示现有记录小计和覆盖提示。
- 明细只证明销售如何变化。缺货、促销等原因需额外证据。图表来源使用实际查询的工作簿副本、工作表和范围。

## 测试工作簿和预期

这份文件使用合成记录。销售明细按「营业日期 × 品项 × 门店 × 点单渠道」汇总。同一天有多条渠道记录是正常的，比较按日期做汇总。

| 检查项 | 输入 | 预期 |
| --- | --- | --- |
| 导入设置 | 「销售明细」第 3 行作表头，「商品清单」第 1 行作表头 | 前者 41 行 × 7 列，后者 2 行 × 3 列。标题、说明不进入销售数据 |
| 选区 | 「销售明细」`A18:G31` | 14 行，对应冰拿铁 11 月 20 日至 26 日的两种渠道 |
| 销量对比 | `品项 = 冰拿铁`，日期列 `营业日期`，指标列 `售出杯数` | 前期 `A4:G17` 362 杯，本期 `A18:G31` 266 杯，两个周期均覆盖 7 天，少 96 杯（−26.5%） |
| 按渠道分析 | 上一行的条件，按 `点单渠道` 拆分 | 堂食 216 → 196（少 20 杯），外卖 146 → 70（少 76 杯），外卖贡献约 79.2% 的减量 |
| 缺失与实际零 | `品项 = 美式咖啡`。看 `D40`、11 月 23 日和 `F43` | 11 月 21 日的销量确实为 0，11 月 23 日无记录，11 月 25 日金额为空。本期销量小计 102 杯，覆盖 6/7 天，完整周期变化率未提供 |
| 原表追溯 | 打开冰拿铁 14 天趋势图并定位原表 | 跳到同一份文件的「销售明细」`A4:G31`，或列出对应的前后两段并分别定位 |

可用的联调问题「我选中的这周，冰拿铁比上一周少卖多少杯？主要少在哪个渠道？画出每日销量趋势。」观察结果以实际工具返回为准，不要求模型逐字匹配样例话术。

## Worktree 与 GitHub 合并

1. 主任务先把当前桌面迁移、本文档、设计图和夹具纳入一个可共享的基线提交，确定共享类型后记录基线 SHA。目前 `desktop` 工作区的桌面迁移还有未提交文件。直接从当前 `desktop` 引用开 worktree，只会拿到已提交的内容。
2. 从同一个基线为 A、B、C 分别建 worktree 和任务分支。Worktree 隔离目录和分支，子 Agent 负责执行。推荐给每个子 Agent 分配一个 worktree，由主任务负责接线与同步。
3. B 和 C 可先用符合契约的本地测试响应开发，A 同时实现真实导入和读写。临时响应留在测试或开发入口，最终使用同一份真实 Excel 的本机查询结果。并行启动 Electron 时，每个 worktree 用独立的 `--user-data-dir`，让单实例锁和本地会话互不干扰。
4. 各自提交自己的文件并 push 到表中的任务分支。由主任务审阅后合入 `desktop`，顺序为 A 的数据服务、B 和 C 的界面、主任务接线。需要 GitHub PR 时，三条 PR 的目标分支都选 `desktop`。共享分支由主任务统一推送。
5. 集成后用 `npm run desktop:build` 检查构建，并在 Windows 客户端验证导入、重启恢复、框选提问、出图、回到原表。每组交接时附上分支名、改动文件和已跑过的验证步骤。
