import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, ChartNoAxesCombined, CircleAlert, FileSpreadsheet, Info, MessageCircle, Table2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { GeneratedArtifacts } from '@/components/workspace/generated-artifacts'
import type { DesktopArtifacts, OutputArtifact } from '../../../../desktop/artifact-contract'
import type { ChartComparison, ChartPayload, Period, RangeRef } from '../../../../desktop/data-contract'
import {
  buildChartModel, chartPanelModels, formatChange, formatPercentChange, formatValue, isFiniteNumber, periodDates, type ChartModel,
} from './chart-model'
import { ChartPlot } from './chart-plot'
import { chartReference, type ChartSelection } from './chart-selection'
import type { ChartReference } from '../../../../desktop/context-contract'
import './chart-workspace.css'

export type ChartWorkspaceProps = {
  payload: ChartPayload | null
  isStale?: boolean
  sourceQuestion?: string
  resolveSource: (ref: RangeRef) => { fileName: string; sheetName: string } | undefined
  onLocateSource: (ref: RangeRef) => void
  onGoToData: () => void
  headerActions?: ReactNode
  onAskAssistant?: (reference: ChartReference) => void
  charts?: { chart: ChartPayload; question?: string }[]
  onChooseChart?: (chartId: string) => void
  artifacts?: OutputArtifact[]
  artifactApi?: DesktopArtifacts
}

function PlotCard({ model, comparison, selection, onSelect, reference, onAskAssistant }: {
  model: ChartModel; comparison?: ChartComparison; selection: ChartSelection | null
  onSelect: (selection: ChartSelection | null) => void; reference: ChartReference | null
  onAskAssistant?: ChartWorkspaceProps['onAskAssistant']
}) {
  const first = model.categories[0]
  const last = model.categories.at(-1)
  let coordinates = `按${model.xLabel}查看`
  if (model.dateAxis) coordinates = first === last ? first : `${first} 至 ${last}`
  return <figure className="dianzhi-chart-card dianzhi-chart-figure">
    <div className="dianzhi-chart-figure-heading">
      <div>
        <h2>{model.panels.length > 1 && model.panelId ? model.panels.find((panel) => panel.id === model.panelId)?.title || model.yLabel : model.yLabel}</h2>
        <p>{coordinates}</p>
      </div>
      {model.series.length > 1 && <ul className="dianzhi-chart-legend" aria-label="图例">
        {model.series.map((series, index) => <li key={index}>
          <span aria-hidden="true" style={{ backgroundColor: series.color }} />
          {series.name}{series.unit ? `（${series.unit}）` : ''}{model.series.some((entry) => entry.axis === 'right') ? series.axis === 'right' ? ' · 右轴' : ' · 左轴' : ''}
        </li>)}
      </ul>}
    </div>
    <ChartPlot model={model} comparison={comparison} selection={selection} onSelect={onSelect} />
    {selection && (!selection.panelId || selection.panelId === model.panelId) && <div className="dianzhi-chart-selection" role="status">
      <span>{reference?.label ?? '该选区没有可引用的数据，或已超过 2,000 条；请缩小范围。'}</span>
      <Button type="button" variant="outline" size="sm" disabled={!reference} onClick={() => reference && onAskAssistant?.(reference)}><MessageCircle data-icon="inline-start" />询问助手</Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="清除图表选区" onClick={() => onSelect(null)}><X /></Button>
    </div>}
    <figcaption className="dianzhi-chart-caption">
      <span><Info size={14} aria-hidden="true" />按{model.xLabel}展示{model.yLabel}</span>
      {model.hasGaps && <span>缺少数值的位置留空</span>}
      <span>点击数据点或拖选区间；方向键选择，Shift 扩选</span>
    </figcaption>
  </figure>
}

function PeriodSummary({ period, name, unit, scale, current }: {
  period: Period
  name: string
  unit: string
  scale: number | null
  current?: boolean
}) {
  const ratio = scale !== null && isFiniteNumber(period.total) ? period.total / (scale || 1) : null
  return <div className="dianzhi-chart-period">
    <div className="dianzhi-chart-period-row">
      <span>{name} · {periodDates(period)}</span>
      <strong>{isFiniteNumber(period.total) ? formatValue(period.total, unit) : '无数值'}</strong>
    </div>
    {ratio !== null && <div className="dianzhi-chart-period-track" aria-hidden="true">
      <div className={current ? 'is-current' : undefined} style={{ width: `${ratio * 100}%` }} />
    </div>}
    <p className="dianzhi-chart-coverage">覆盖 {period.daysPresent}/{period.daysExpected} 天</p>
  </div>
}

function ComparisonCard({ comparison, unit }: { comparison: ChartComparison; unit: string }) {
  const { baseline, current, absoluteChange, percentChange } = comparison
  const scale = isFiniteNumber(baseline.total) && isFiniteNumber(current.total)
    && baseline.total >= 0 && current.total >= 0 ? Math.max(baseline.total, current.total) : null
  const change = isFiniteNumber(absoluteChange) ? absoluteChange : isFiniteNumber(percentChange) ? percentChange : null
  const tone = change === null || change === 0 ? 'neutral' : change < 0 ? 'down' : 'up'
  const ChangeIcon = tone === 'down' ? ArrowDown : tone === 'up' ? ArrowUp : null
  const parts = [
    isFiniteNumber(absoluteChange) ? formatChange(absoluteChange, unit) : '',
    isFiniteNumber(percentChange) ? formatPercentChange(percentChange) : '',
  ].filter(Boolean)
  return <section className="dianzhi-chart-card dianzhi-chart-sidecard" aria-label="周期对比">
    <h2>周期对比</h2>
    <PeriodSummary period={baseline} name={`前 ${baseline.daysExpected} 天`} unit={unit} scale={scale} />
    <PeriodSummary period={current} name={`后 ${current.daysExpected} 天`} unit={unit} scale={scale} current />
    <div className="dianzhi-chart-delta">
      <span>较前期</span>
      <strong data-tone={tone}>
        {ChangeIcon && <ChangeIcon size={14} aria-hidden="true" />}
        {parts.length ? parts.join(' · ') : '暂无完整周期差异'}
      </strong>
    </div>
    {parts.length === 0 && <p className="dianzhi-chart-comparison-note">上方数值为现有记录小计。</p>}
    {absoluteChange !== null && percentChange === null && <p className="dianzhi-chart-comparison-note">
      {baseline.total === 0 ? '前期为 0，无法计算变化率。' : '变化率不可用。'}
    </p>}
  </section>
}

function SourceCard({ sources, metricLabel, scope, resolveSource, onLocateSource }: {
  scope?: string
  sources: RangeRef[]
  metricLabel?: string
  resolveSource: ChartWorkspaceProps['resolveSource']
  onLocateSource: ChartWorkspaceProps['onLocateSource']
}) {
  return <section className="dianzhi-chart-card dianzhi-chart-sidecard" aria-label="数据来源">
    <h2>数据来源</h2>
    <p className="dianzhi-chart-source-detail">统计范围：{scope || '历史图表未记录筛选条件，请重新生成以确认范围。'}</p>
    {sources.length === 0 ? <p className="dianzhi-chart-source-empty">暂无可回查的数据范围。</p>
      : <ul className="dianzhi-chart-sources">
        {sources.map((ref, index) => {
          const source = resolveSource(ref)
          return <li key={index}>
            <span className="dianzhi-chart-source-name"><FileSpreadsheet size={16} aria-hidden="true" /><strong>{source?.fileName || '原工作簿'}</strong></span>
            <span className="dianzhi-chart-source-detail">{source?.sheetName ? `${source.sheetName} · ` : ''}{ref.range}</span>
            {metricLabel && <span className="dianzhi-chart-source-detail">指标列：{metricLabel}</span>}
            <Button type="button" variant="outline" className="dianzhi-chart-locate"
              aria-label={sources.length > 1 ? `在原表中定位 ${source?.sheetName || ''} ${ref.range}` : undefined}
              onClick={() => onLocateSource(ref)}>
              <Table2 aria-hidden="true" />
              <span>在原表中定位</span>
              <ArrowRight aria-hidden="true" />
            </Button>
          </li>
        })}
      </ul>}
  </section>
}

export function ChartWorkspace({ payload: initialPayload, sourceQuestion: initialQuestion, isStale, resolveSource, onLocateSource, onGoToData, headerActions, onAskAssistant, charts = [], onChooseChart, artifacts = [], artifactApi }: ChartWorkspaceProps) {
  const [chosenId, setChosenId] = useState<string | null>(null)
  useEffect(() => { setChosenId(null) }, [initialPayload?.chartId])
  const library = [...new Map([...charts, ...(initialPayload ? [{ chart: initialPayload, question: initialQuestion }] : [])].map((entry) => [entry.chart.chartId, entry])).values()]
  const chosen = chosenId ? library.find((entry) => entry.chart.chartId === chosenId) : undefined
  const payload = chosen?.chart ?? initialPayload ?? library.at(-1)?.chart ?? null
  const sourceQuestion = chosen?.question ?? initialQuestion ?? library.at(-1)?.question
  const savedFiles = artifacts.filter((artifact) => artifact.kind !== 'chart')
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => { scroll.current?.scrollTo({ top: 0 }) }, [payload?.chartId])
  const model = useMemo(() => payload ? buildChartModel(payload) : null, [payload])
  const [selected, setSelected] = useState<{ chartId: string; value: ChartSelection | null } | null>(null)
  const selection = selected?.chartId === payload?.chartId ? selected?.value ?? null : null
  const reference = useMemo(() => payload && model && typeof model !== 'string' && selection ? chartReference(payload, model, selection) : null, [payload, model, selection])
  return <section className="dianzhi-chart-workspace" aria-label="分析图表">
    <header className="dianzhi-chart-header"><span><ChartNoAxesCombined size={18} aria-hidden="true" />分析图表</span>{headerActions}</header>
    <div className="dianzhi-chart-scroll" ref={scroll}>
      {!payload && !(artifactApi && savedFiles.length)
        ? <div className="dianzhi-chart-empty">
          <div className="dianzhi-chart-empty-icon"><ChartNoAxesCombined size={24} aria-hidden="true" /></div>
          <h1>还没有分析图表</h1>
          <p>在经营数据中选一段表格，再请助手绘制图表。</p>
          <Button type="button" variant="outline" onClick={onGoToData}>前往经营数据<ArrowRight aria-hidden="true" /></Button>
        </div>
        : <div className="dianzhi-chart-content">
          {library.length > 1 && <div className="dianzhi-chart-library"><label htmlFor="saved-chart-select">会话图表 · {library.length} 张</label><Select value={payload?.chartId} onValueChange={(id) => { setChosenId(id); onChooseChart?.(id) }}><SelectTrigger id="saved-chart-select" className="w-full"><SelectValue placeholder="选择图表" /></SelectTrigger><SelectContent><SelectGroup>{library.map(({ chart }, index) => <SelectItem key={chart.chartId} value={chart.chartId}>{index + 1}. {chart.spec.title}</SelectItem>)}</SelectGroup></SelectContent></Select></div>}
          {payload && <>
          <div className="dianzhi-chart-intro">
            <h1>{model && typeof model !== 'string' ? model.title : payload.spec.title.trim() || '查询图表'}</h1>
            {sourceQuestion && <p><MessageCircle size={15} aria-hidden="true" /><span>来自提问「{sourceQuestion}」</span></p>}
          </div>
          {isStale && <p className="sheet-stale-notice" role="status">源数据已更新，当前图表为历史结果。请返回经营数据重新生成图表和分析。</p>}
          <div className="dianzhi-chart-grid">
            {model && typeof model !== 'string' ? <div className="dianzhi-chart-panels">{chartPanelModels(model).map((panel) => <PlotCard key={panel.panelId} model={panel} comparison={payload.comparison} selection={selection}
              onSelect={(value) => setSelected({ chartId: payload.chartId, value })} reference={reference} onAskAssistant={onAskAssistant} />)}</div>
              : <div className="dianzhi-chart-card dianzhi-chart-empty dianzhi-chart-invalid" role="status">
                <div className="dianzhi-chart-empty-icon"><CircleAlert size={23} aria-hidden="true" /></div>
                <h2>无法显示图表</h2>
                <p>{model || '暂时没有可绘制的数据。'}</p>
              </div>}
            <aside className="dianzhi-chart-aside">
              {payload.comparison && <ComparisonCard comparison={payload.comparison}
                unit={payload.comparison.unit || (model && typeof model !== 'string' ? model.unit : '')} />}
              <SourceCard sources={payload.result.sources} scope={payload.result.scope}
                metricLabel={model && typeof model !== 'string' ? model.yLabel : undefined}
                resolveSource={resolveSource} onLocateSource={onLocateSource} />
            </aside>
          </div>
          </>}
          {artifactApi && savedFiles.length > 0 && <section className="dianzhi-chart-files" aria-label="本次会话生成的图片和文件"><h2>生成的图片与文件</h2><GeneratedArtifacts artifacts={savedFiles} api={artifactApi} /></section>}
        </div>}
    </div>
  </section>
}
