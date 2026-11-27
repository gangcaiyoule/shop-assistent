import { useMemo, useRef, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DiagnosisChat } from '@/components/workspace/diagnosis-chat'
import { SimulatedDataBadge, WorkspaceHeader, WorkspaceSidebar } from '@/components/workspace/navigation'
import { SalesPanel, StockoutPanel } from '@/components/workspace/sales-panel'
import { useConversation } from '@/hooks/use-conversation'
import { useResource } from '@/hooks/use-resource'
import { errorMessage, postJSON, readJSON } from '@/lib/api'
import { readActiveConversation } from '@/lib/conversation'
import { demoProduct, periodEnd, periodStart, summarizeSales, type Sale, type Scenario } from '@/lib/diagnosis'

const correctionURL = '/api/scenarios/promo/stockout-correction'
const recheckQuestion = '请沿用上一轮诊断的商品和对比周期，重新查询库存及相关证据，再和上一轮结论比较，说明判断是否变化。'

function App() {
  const [initialConversation] = useState(readActiveConversation)
  const [scenarioID, setScenarioID] = useState(initialConversation?.scenario_id ?? 'promo')
  const [correcting, setCorrecting] = useState(false)
  const [correctionError, setCorrectionError] = useState<string | null>(null)
  const pendingCorrection = useRef(false)
  const chat = useConversation(initialConversation)

  const scenarios = useResource<Scenario[]>('/api/scenarios')
  const hasScenario = scenarios.data?.some((scenario) => scenario.id === scenarioID) ?? false
  const salesQuery = new URLSearchParams({
    scenario_id: scenarioID, product: demoProduct, start_date: periodStart, end_date: periodEnd,
  })
  const sales = useResource<Sale[]>(hasScenario ? '/api/series?' + salesQuery.toString() : null)
  const overview = useMemo(() => sales.data === null ? null : summarizeSales(sales.data ?? []), [sales.data])
  const canCorrect = hasScenario && scenarioID === 'promo'
  const correction = useResource<{ enabled: boolean }>(canCorrect ? correctionURL : null)
  const chatDisabled = !hasScenario || chat.restoring || !!chat.historyError || chat.sending || correcting

  function selectScenario(id: string) {
    if (id === scenarioID || pendingCorrection.current) return
    chat.reset()
    setCorrectionError(null)
    setScenarioID(id)
  }

  function send(question: string) {
    if (!chatDisabled && !pendingCorrection.current) void chat.send(scenarioID, question)
  }

  async function changeCorrection() {
    if (!canCorrect || !correction.data || chat.sending || pendingCorrection.current) return
    pendingCorrection.current = true
    setCorrecting(true)
    setCorrectionError(null)
    try {
      const updated = await fetch(correctionURL, postJSON({ enabled: !correction.data.enabled }))
        .then(readJSON<{ enabled: boolean }>)
      correction.setData(updated)
    } catch (error) {
      setCorrectionError(errorMessage(error, '库存记录更新失败'))
    } finally {
      pendingCorrection.current = false
      setCorrecting(false)
    }
  }

  const navigation = { scenarios: scenarios.data ?? [], scenarioID, onChange: selectScenario, disabled: correcting }
  const salesProps = { data: overview, loading: scenarios.loading || sales.loading, error: sales.error, onRetry: sales.reload }
  const stockoutProps = {
    enabled: correction.data?.enabled ?? null,
    updating: correcting,
    disabled: chat.sending,
    readFailed: correction.error !== null,
    error: correctionError ?? correction.error,
    onChange: changeCorrection,
    onRetry: correction.reload,
  }

  let scenarioIssue = null
  if (scenarios.error) {
    scenarioIssue = <div className="welcome-error" role="alert">
      <CircleAlert size={24} aria-hidden="true" />
      <h2>演示场景加载失败</h2>
      <p>{scenarios.error}</p>
      <Button variant="outline" size="sm" onClick={scenarios.reload}>重新加载</Button>
    </div>
  } else if (!scenarios.loading && !hasScenario) {
    scenarioIssue = <div className="welcome-error" role="status">
      <h2>{scenarios.data?.length ? '请选择一个可用场景' : '暂无可用场景'}</h2>
    </div>
  }

  return <div className="workspace">
    <WorkspaceSidebar {...navigation} loading={scenarios.loading} error={scenarios.error} onRetry={scenarios.reload} />
    <WorkspaceHeader {...navigation} canReset={chat.canReset} onReset={chat.reset} />
    <DiagnosisChat
      messages={chat.messages}
      draft={chat.draft}
      onDraft={chat.setDraft}
      onSend={send}
      onRecheck={() => send(recheckQuestion)}
      onRestore={chat.retryHistory}
      sending={chat.sending}
      restoring={chat.restoring}
      disabled={chatDisabled}
      historyError={chat.historyError}
      scenarioIssue={scenarioIssue}
      compactOverview={<>
        <div className="compact-overview-heading"><h1>{demoProduct}销量诊断</h1><SimulatedDataBadge /></div>
        <SalesPanel {...salesProps} compact />
      </>}
      compactStockout={canCorrect && <StockoutPanel {...stockoutProps} compact />}
    />
    <aside className="evidence-sidebar" aria-label="经营数据">
      <SalesPanel {...salesProps} />
      {canCorrect && <StockoutPanel {...stockoutProps} />}
    </aside>
  </div>
}

export default App
