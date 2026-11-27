# 店知 · 小店经营诊断助手

一个使用模拟咖啡店数据的比赛 Demo。店主提出销量问题，Claude Agent SDK 选择工具；Go 服务从 PostgreSQL 查询销售、促销、库存和模拟天气，并计算周期变化。前端展示对话、销量趋势、工具调用参数与返回结果。

## 技术结构

```text
frontend/  React + TypeScript + Vite + shadcn AI Elements + Tailwind + ECharts
agent/     TypeScript + Claude Agent SDK；把 Go 工具注册为 MCP 工具并输出 SSE
backend/   Go；api/http → application/diagnosis → domain/operation ← infra/postgres
compose.yaml  PostgreSQL 16 开发容器
```

所有经营、天气和事件数据均为**模拟数据**。当前固定数据日期为 2026-11-01 至 2026-11-26；诊断默认对比 11-13～11-19 和 11-20～11-26 两个完整七日周期。场景 A 为促销线索，场景 B 为库存线索，场景 C 为多因素线索；界面不直接公布答案。

## 本地启动

需要 Docker、Go 1.25+、Node.js 22.12+ 和 pnpm。将 `agent/.env.example` 复制成 `agent/.env`，在本地填入网关凭据 `ANTHROPIC_AUTH_TOKEN`。以下命令分别在独立终端运行：

```powershell
cd 'E:\Project\字节跳动新生意创造者 AI 挑战赛\初赛\shop-assistent'
docker compose up -d --wait

cd backend
go run ./cmd/server

cd ../agent
pnpm install
pnpm dev

cd ../frontend
pnpm install
pnpm dev
```

打开 <http://127.0.0.1:5173>。前端经 Vite 代理访问 Go 的 `127.0.0.1:8088`，Go 转发对话给 Agent 的 `127.0.0.1:8787`。PostgreSQL 绑定在 `127.0.0.1:55432`。可用 `DATABASE_URL`、`LISTEN_ADDR`、`AGENT_URL`、`BACKEND_URL`、`AGENT_PORT`、`CLAUDE_MODEL` 覆盖默认值。

Agent 的 `pnpm dev` 和 `pnpm start` 会读取 `agent/.env`。模板通过网关的 Anthropic Messages 接口使用 `gpt-6.1-sol`，并沿用 Claude Agent SDK 的工具调用和会话续接。`ANTHROPIC_BASE_URL` 填网关根地址，SDK 会请求 `/v1/messages`。`.env` 由 Git 忽略。普通数据接口和图表可以独立于模型使用。Docker 数据保存在命名卷中，停止容器用 `docker compose down`。

## 演示路径

1. 选场景 A，发送“冰拿铁最近销量下降了，帮我看看可能是什么原因？”
2. 展开对话中的工具卡片，核对调用参数和返回结果。
3. 点击“补充记录”，加入当前七日每天 3 小时缺货记录。
4. 点击“基于最新证据重新判断”，查看 Agent 是否调整原因排序。完成后可“撤销修正”。

同一标签页刷新后会恢复当前对话和工具记录。切换场景或点击「新对话」会开始独立的对话。更改库存记录会保存在开发数据库中，直到手动撤销。

前端通过 `POST /api/conversations` 创建会话，使用 `POST /api/conversations/{id}/messages` 逐轮发送问题，刷新时通过 `GET /api/conversations/{id}` 恢复最近 50 轮。原有 `POST /api/chat` 仍可以发起一次独立的诊断。

Go 将问答和工具记录保存在 PostgreSQL。Agent 通过 Claude Agent SDK 的 `SessionStore` 同步会话记录，确认落库后，下一轮才使用 SDK 的 `resume`。会话记录缺失时，后端会回填近期问答。有可续接记录时，只补上次 SDK 尚未收到的消息。

## 已验证与待验证

- `backend/go test ./...`、`agent/pnpm typecheck`、`frontend/pnpm build` 通过。
- PostgreSQL 健康检查通过；`/health`、`/api/scenarios`、销售周期对比接口有返回。
- 场景 A 的当前七日库存记录修正前合计 0 小时、修正后合计 21 小时，随后已撤销；非法日期参数返回 400。
- 会话续接的 PostgreSQL 集成测试需要设置 `SHOP_TEST_DATABASE_URL` 指向测试库，再在 `backend` 运行 `go test ./infra/postgres -run TestConversationResumesOnlyMirroredTurns -count=1`。
- 使用网关的 `gpt-6.1-sol` 完成了场景 A 的三轮接口验收。模型先追问商品，收到「冰拿铁」后查销量、促销、库存和天气。补记录后，同一会话重新查到本期缺货由 0 小时变为 21 小时，模型将库存影响由低调为中，仍保留促销结束为主要可能原因。测试完成后已撤销库存修正。
- 按根目录 `MVP-方案.md` 第 10 节逐项记录 5 条赛题测试的预期、实际、优化和重测结果。

目前新闻和天气只是模拟线索，没有接真实新闻或气象 API。不能据此宣称系统已经能识别真实历史事件。
