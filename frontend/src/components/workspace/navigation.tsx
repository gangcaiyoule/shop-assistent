import { Check, ChevronDown, MessageCircle, SquarePen, Store } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { scenarioName, type Scenario } from '@/lib/diagnosis'

type ScenarioPickerProps = {
  scenarios: Scenario[]
  scenarioID: string
  disabled: boolean
  onChange: (id: string) => void
}

export function Brand() {
  return <div className="shop-brand">
    <span className="shop-mark"><Store size={19} aria-hidden="true" /></span>
    <span>店知</span>
  </div>
}

export function WorkspaceSidebar({
  scenarios, scenarioID, disabled, onChange, loading, error, onRetry,
}: ScenarioPickerProps & { loading: boolean; error: string | null; onRetry: () => void }) {
  return <aside className="workspace-sidebar">
    <Brand />
    <nav className="scene-nav" aria-label="演示场景">
      <h2>演示场景</h2>
      {loading && <div className="scene-loading" role="status">正在加载场景…</div>}
      {error && <div className="scene-loading">
        <p>场景加载失败</p>
        <Button variant="outline" size="sm" onClick={onRetry}>重新加载</Button>
      </div>}
      {!loading && !error && !scenarios.length && <p className="scene-loading">暂无可用场景</p>}
      {scenarios.map((scenario) => {
        const { letter, title } = scenarioName(scenario)
        const active = scenario.id === scenarioID
        return <button
          key={scenario.id}
          type="button"
          className="scene-button"
          aria-pressed={active}
          aria-label={scenario.name}
          disabled={disabled}
          onClick={() => onChange(scenario.id)}
        >
          <span className="scene-letter">{letter}</span>
          <span>{title}</span>
          {active && <Check size={14} className="scene-check" aria-hidden="true" />}
        </button>
      })}
    </nav>
    <footer className="sidebar-footer">杭州咖啡店</footer>
  </aside>
}

export function SimulatedDataBadge() {
  return <span className="simulation-badge">模拟数据</span>
}

export function WorkspaceHeader({
  scenarios, scenarioID, disabled, onChange, canReset, onReset,
}: ScenarioPickerProps & { canReset: boolean; onReset: () => void }) {
  return <header className="workspace-header">
    <h1 className="workspace-title"><MessageCircle size={16} aria-hidden="true" />诊断对话</h1>
    <div className="compact-brand"><Brand /></div>
    <div className="header-actions">
      {canReset && <Button className="new-chat" type="button" size="sm" variant="ghost" onClick={onReset} aria-label="新对话" title="新对话">
        <SquarePen size={16} aria-hidden="true" /><span>新对话</span>
      </Button>}
      <div className="header-data-status"><SimulatedDataBadge /></div>
      <div className="compact-scene">
        <select aria-label="演示场景" value={scenarioID} disabled={disabled || !scenarios.length} onChange={(event) => onChange(event.target.value)}>
          {!scenarios.length && <option value={scenarioID}>选择场景</option>}
          {scenarios.map((scenario) => <option key={scenario.id} value={scenario.id}>{scenarioName(scenario).label}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </div>
    </div>
  </header>
}
