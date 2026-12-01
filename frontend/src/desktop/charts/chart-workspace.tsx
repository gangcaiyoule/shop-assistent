import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, ChartBar, ChartLine, ChartNoAxesCombined, Check, ChevronDown, CircleAlert, Copy, FileSpreadsheet, Info, MessageCircle, MousePointer2, Table2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { errorMessage } from '@/lib/errors'
import type { ChartComparison, ChartPayload, Period, RangeRef } from '../../../../desktop/data-contract'
import {
  buildChartModel, chartPanelModels, formatChange, formatPercentChange, formatValue, isFiniteNumber, periodDates, type ChartModel,
} from './chart-model'
import { ChartPlot, type ChartSelectionAnchor } from './chart-plot'
import { chartReference, chartReferenceTsv, type ChartSelection, type SeriesVisibility } from './chart-selection'
import { ChartLegend } from './chart-legend'
import type { ChartReference } from '../../../../desktop/context-contract'
import './chart-workspace.css'

export type ChartWorkspaceProps = {
  payload: ChartPayload | null
  active?: boolean
  isStale?: boolean
  sourceQuestion?: string
  resolveSource: (ref: RangeRef) => { fileName: string; sheetName: string } | undefined
  onLocateSource: (ref: RangeRef) => void
  onGoToData: () => void
  headerActions?: ReactNode
  onAskAssistant?: (reference: ChartReference) => void
  charts?: { chart: ChartPayload; question?: string }[]
  onChooseChart?: (chartId: string) => void
}
const allVisible: SeriesVisibility = {}
type ChartStageMotion = 'none' | 'forward' | 'backward'
const stageOrder = (order: number) => ({ '--stage-order': order }) as CSSProperties

function unitLabel(model: ChartModel) {
  const units = (axis: 'left' | 'right') => [...new Set(model.series.filter((series) => series.axis === axis).map((series) => series.unit).filter(Boolean))]
  const left = units('left'), right = units('right')
  if (right.length) return `左轴 ${left.join(' / ') || '—'} · 右轴 ${right.join(' / ')}`
  return left.length ? `单位：${left.join(' / ')}` : '单位见坐标轴'
}

function PlotCard({ model, comparison, selection, onSelect, reference, onAskAssistant, visibility, onVisibilityChange, active }: {
  model: ChartModel; comparison?: ChartComparison; selection: ChartSelection | null
  onSelect: (selection: ChartSelection | null) => void; reference: ChartReference | null
  onAskAssistant?: ChartWorkspaceProps['onAskAssistant']
  visibility: SeriesVisibility; onVisibilityChange: (visibility: SeriesVisibility) => void
  active: boolean
}) {
  const frame = useRef<HTMLDivElement>(null)
  const openedOffset = useRef(0)
  const [anchor, setAnchor] = useState<ChartSelectionAnchor | null>(null)
  const [actionsOpen, setActionsOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [copying, setCopying] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const ownSelection = selection && (!selection.panelId || selection.panelId === model.panelId)
  const hasVisibleSeries = model.series.some((series) => visibility[series.index] !== false)
  useEffect(() => { if (!active) { setActionsOpen(false); setHelpOpen(false) } }, [active])
  useEffect(() => {
    const scroll = frame.current?.closest('.dianzhi-chart-scroll')
    if (!scroll) return
    // Scroll events also fire when the pane merely nudges its own offset (chart switch resets
    // the scroll to top), so dismiss only once the reader has scrolled away from the selection.
    const dismiss = () => {
      if (Math.abs(scroll.scrollTop - openedOffset.current) < 2) return
      setActionsOpen(false)
    }
    scroll.addEventListener('scroll', dismiss, { passive: true })
    return () => scroll.removeEventListener('scroll', dismiss)
  }, [])
  function select(value: ChartSelection | null) {
    openedOffset.current = frame.current?.closest('.dianzhi-chart-scroll')?.scrollTop ?? 0
    setActionsOpen(Boolean(value)); setNotice(null); onSelect(value)
  }
  async function copySelection() {
    if (!reference || copying) return
    setCopying(true)
    try {
      await navigator.clipboard.writeText(chartReferenceTsv(reference))
      setNotice({ text: `已复制 ${reference.rows.length} 行 × ${reference.columns.length} 列` })
      setActionsOpen(false)
    } catch (error) { setNotice({ text: errorMessage(error, '复制失败，请重试。'), error: true }) }
    finally { setCopying(false) }
  }
  return <figure className="dianzhi-chart-card dianzhi-chart-figure">
    {model.panels.length > 1 && <h2 className="dianzhi-chart-panel-title">{model.panels.find((panel) => panel.id === model.panelId)?.title || model.yLabel}</h2>}
    <div className="dianzhi-chart-tools">
      <ChartLegend model={model} visibility={visibility} onChange={onVisibilityChange} />
      <span className="dianzhi-chart-unit">{unitLabel(model)}</span>
    </div>
    {!hasVisibleSeries && <p className="chart-hidden-note" role="status">所有系列已隐藏，点击“显示全部”恢复。</p>}
    <div className="dianzhi-chart-plot-frame" ref={frame}>
      <ChartPlot model={model} comparison={comparison} selection={selection} onSelect={select} visibility={visibility}
        onSelectionAnchorChange={(next) => setAnchor((previous) => previous?.x === next?.x && previous?.y === next?.y ? previous : next)} />
      <Popover open={Boolean(active && actionsOpen && ownSelection && anchor && hasVisibleSeries)} onOpenChange={setActionsOpen}>
        <PopoverAnchor virtualRef={{ current: { getBoundingClientRect: () => {
          const bounds = frame.current?.getBoundingClientRect()
          return new DOMRect((bounds?.left ?? 0) + (anchor?.x ?? 0), (bounds?.top ?? 0) + (anchor?.y ?? 0), 0, 0)
        } } }} />
        <PopoverContent className="chart-selection-actions" role="toolbar" aria-label="图表选区操作" side="top" align="end" sideOffset={12}
          collisionBoundary={frame.current} collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={() => select(null)}
          onInteractOutside={(event) => { if (frame.current?.contains(event.target as Node)) event.preventDefault() }}>
          {onAskAssistant && <Button type="button" variant="ghost" size="sm" disabled={!reference} onClick={() => {
            if (reference) { onAskAssistant(reference); setActionsOpen(false) }
          }}><MessageCircle data-icon="inline-start" />询问助手</Button>}
          {onAskAssistant && <Separator orientation="vertical" className="h-4" />}
          <Button type="button" variant="ghost" size="sm" disabled={!reference || copying} onClick={() => void copySelection()}><Copy data-icon="inline-start" />{copying ? '复制中…' : '复制'}</Button>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="清除图表选区" onClick={() => select(null)}><X /></Button>
        </PopoverContent>
      </Popover>
    </div>
    <figcaption className="dianzhi-chart-caption">
      <span className="dianzhi-chart-status" role={notice?.error ? 'alert' : 'status'} data-error={notice?.error || undefined}>
        {notice && !notice.error ? <Check size={14} aria-hidden="true" /> : <MousePointer2 size={14} aria-hidden="true" />}
        <span>{notice?.text ?? (ownSelection ? reference?.label ?? '该选区没有可引用的可见数据，或已超过 2,000 条；请调整系列或缩小范围。' : model.hasGaps ? '缺少数值的位置留空，点击数据点或拖选区间' : '点击数据点或拖选区间')}</span>
        {ownSelection && <Button type="button" variant="ghost" size="icon-xs" aria-label="取消图表选择" onClick={() => select(null)}><X /></Button>}
      </span>
      <Popover open={active && helpOpen} onOpenChange={setHelpOpen}><PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="图表操作说明"><Info /></Button></PopoverTrigger>
        <PopoverContent align="end" aria-label="图表操作说明"><PopoverHeader><PopoverTitle>选择图表数据</PopoverTitle></PopoverHeader>
          <p>点击图例可隐藏或恢复系列；点击数据点或拖选区间后，可询问助手或复制数据。</p><p>方向键选择，Shift 扩选，Esc 取消选择。</p>
        </PopoverContent></Popover>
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

function SourcePopover({ sources, metricLabel, scope, resolveSource, onLocateSource, active }: {
  scope?: string
  sources: RangeRef[]
  metricLabel?: string
  resolveSource: ChartWorkspaceProps['resolveSource']
  onLocateSource: ChartWorkspaceProps['onLocateSource']
  active: boolean
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!active) setOpen(false) }, [active])
  return <Popover open={active && open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button type="button" variant="ghost" size="sm"><FileSpreadsheet data-icon="inline-start" />数据来源<ChevronDown data-icon="inline-end" /></Button></PopoverTrigger>
    <PopoverContent className="dianzhi-chart-source-popover" align="end" sideOffset={8} aria-label="数据来源详情">
    <PopoverHeader><PopoverTitle>数据来源</PopoverTitle></PopoverHeader>
    <p className="dianzhi-chart-source-detail">统计口径：{scope || '历史图表未记录筛选条件，请重新生成以确认范围。'}</p>
    {sources.length === 0 ? <p className="dianzhi-chart-source-empty">暂无可回查的数据范围。</p>
      : <ul className="dianzhi-chart-sources">
        {sources.map((ref, index) => {
          const source = resolveSource(ref)
          return <li key={index}>
            <span className="dianzhi-chart-source-name"><FileSpreadsheet size={16} aria-hidden="true" /><strong>{source?.fileName || '原工作簿'}</strong></span>
            <span className="dianzhi-chart-source-detail">{source?.sheetName ? `${source.sheetName} · ` : ''}{ref.range || '整张工作表'}</span>
            <Button type="button" variant="ghost" size="sm" className="dianzhi-chart-locate"
              aria-label={sources.length > 1 ? `在原表中定位 ${source?.sheetName || ''} ${ref.range}` : undefined}
              onClick={() => { setOpen(false); onLocateSource(ref) }}>
              <Table2 data-icon="inline-start" />
              <span>在原表中定位</span>
              <ArrowRight data-icon="inline-end" />
            </Button>
          </li>
        })}
      </ul>}
    {metricLabel && <p className="dianzhi-chart-source-detail">指标：{metricLabel}</p>}
    </PopoverContent>
  </Popover>
}

export function ChartWorkspace({ payload: initialPayload, active = true, sourceQuestion: initialQuestion, isStale, resolveSource, onLocateSource, onGoToData, headerActions, onAskAssistant, charts = [], onChooseChart }: ChartWorkspaceProps) {
  const chartSelectId = useId()
  const [chosenId, setChosenId] = useState<string | null>(null)
  useEffect(() => { setChosenId(null) }, [initialPayload?.chartId])
  const library = [...new Map([...charts, ...(initialPayload ? [{ chart: initialPayload, question: initialQuestion }] : [])].map((entry) => [entry.chart.chartId, entry])).values()]
  const chosen = chosenId ? library.find((entry) => entry.chart.chartId === chosenId) : undefined
  const payload = chosen?.chart ?? initialPayload ?? library.at(-1)?.chart ?? null
  const sourceQuestion = chosen?.question ?? initialQuestion ?? library.at(-1)?.question
  const chartIndex = payload ? library.findIndex((entry) => entry.chart.chartId === payload.chartId) : -1
  const stage = useRef<{ chartId: string; index: number; motion: ChartStageMotion } | null>(null)
  const previousStage = stage.current
  if (payload && previousStage === null) stage.current = { chartId: payload.chartId, index: chartIndex, motion: 'none' }
  else if (payload && previousStage && previousStage.chartId !== payload.chartId) {
    // Slide in from the side the new chart came from; tab order decides the direction, not the data.
    stage.current = { chartId: payload.chartId, index: chartIndex, motion: chartIndex >= previousStage.index ? 'forward' : 'backward' }
  }
  const stageMotion = stage.current?.motion ?? 'none'
  // Drop the attribute once the slide is over: a hidden module restarts CSS animations
  // when it is shown again, and the last switch direction must not replay on page return.
  const settleStage = (element: HTMLElement) => {
    if (!stage.current || stage.current.motion === 'none') return
    stage.current = { ...stage.current, motion: 'none' }
    element.removeAttribute('data-chart-motion')
  }
  const [visit, setVisit] = useState(0)
  const pageShown = useRef(active)
  useEffect(() => {
    // Entering the page has to replay an animation that a mounted chart never restarts,
    // so the entrance is a CSS animation whose name alternates per visit.
    if (active && !pageShown.current) setVisit((value) => value + 1)
    pageShown.current = active
  }, [active])
  const [visibilityByChart, setVisibilityByChart] = useState<Record<string, SeriesVisibility>>({})
  const visibility = payload ? visibilityByChart[payload.chartId] ?? allVisible : allVisible
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => { scroll.current?.scrollTo({ top: 0 }) }, [payload?.chartId])
  const model = useMemo(() => payload ? buildChartModel(payload) : null, [payload])
  const [selected, setSelected] = useState<{ chartId: string; value: ChartSelection | null } | null>(null)
  const selection = selected?.chartId === payload?.chartId ? selected?.value ?? null : null
  const reference = useMemo(() => payload && model && typeof model !== 'string' && selection ? chartReference(payload, model, selection, visibility) : null, [payload, model, selection, visibility])
  const chooseChart = (id: string) => { if (id) { setChosenId(id); onChooseChart?.(id) } }
  const validModel = model && typeof model !== 'string' ? model : null
  const coordinates = validModel ? validModel.dateAxis
    ? `${validModel.categories[0]} 至 ${validModel.categories.at(-1)}` : `按${validModel.xLabel}汇总` : ''
  return <section className="dianzhi-chart-workspace" aria-label="分析图表">
    <header className="dianzhi-chart-header"><span><ChartNoAxesCombined size={18} aria-hidden="true" />分析图表</span><div className="dianzhi-chart-header-actions">{library.length > 0 && <span>会话图表 · {library.length} 张</span>}{headerActions}</div></header>
    <div className="dianzhi-chart-scroll" ref={scroll}>
      {!payload
        ? <div className="dianzhi-chart-empty">
          <div className="dianzhi-chart-empty-icon"><ChartNoAxesCombined size={24} aria-hidden="true" /></div>
          <h1>还没有分析图表</h1>
          <p>这里展示可交互的图表。图片和文件在原聊天或任务记录中查看。你可以基于原表或图表底表，请助手生成交互图表。</p>
          <Button type="button" variant="outline" onClick={onGoToData}>前往经营数据<ArrowRight aria-hidden="true" /></Button>
        </div>
        : <div className="dianzhi-chart-content" data-enter={visit % 2 === 0 ? 'a' : 'b'}>
          {library.length > 1 && (library.length <= 5 ? <ToggleGroup type="single" value={payload.chartId} onValueChange={chooseChart} size="sm" spacing={1}
            className="dianzhi-chart-tabs" aria-label="切换会话图表">
            {library.map(({ chart }) => <ToggleGroupItem key={chart.chartId} value={chart.chartId} title={chart.spec.title} aria-label={`查看图表：${chart.spec.title}`}>
              {chart.spec.type === 'line' ? <ChartLine aria-hidden="true" /> : <ChartBar aria-hidden="true" />}<span className="truncate">{chart.spec.title}</span>
            </ToggleGroupItem>)}
          </ToggleGroup> : <div className="dianzhi-chart-library"><label htmlFor={chartSelectId}>切换会话图表</label><Select value={payload.chartId} onValueChange={chooseChart}><SelectTrigger id={chartSelectId} className="w-full"><SelectValue placeholder="选择图表" /></SelectTrigger><SelectContent><SelectGroup>{library.map(({ chart }, index) => <SelectItem key={chart.chartId} value={chart.chartId}>{index + 1}. {chart.spec.title}</SelectItem>)}</SelectGroup></SelectContent></Select></div>)}
          {payload && <div key={payload.chartId} className="dianzhi-chart-stage" data-chart-motion={stageMotion}
            onAnimationEnd={(event) => { if (event.target === event.currentTarget) settleStage(event.currentTarget) }}>
          <div className="dianzhi-chart-intro" data-stage-part="" style={stageOrder(0)}>
            <div className="dianzhi-chart-title-group"><h1>{validModel ? validModel.title : payload.spec.title.trim() || '查询图表'}</h1>
              {validModel && <p>{coordinates}<span aria-hidden="true">·</span>{validModel.yLabel}</p>}
            </div>
            <SourcePopover key={payload.chartId} sources={payload.result.sources} scope={payload.result.scope}
              metricLabel={validModel?.yLabel} resolveSource={resolveSource} onLocateSource={onLocateSource} active={active} />
          </div>
          {isStale && <p className="sheet-stale-notice" role="status">源数据已更新，当前图表为历史结果。请返回经营数据重新生成图表和分析。</p>}
          <div className="dianzhi-chart-grid">
            {model && typeof model !== 'string' ? <div className="dianzhi-chart-panels">{chartPanelModels(model).map((panel) => <PlotCard key={`${payload.chartId}:${panel.panelId}`} model={panel} comparison={payload.comparison} selection={selection}
              visibility={visibility} onVisibilityChange={(next) => setVisibilityByChart((previous) => ({ ...previous, [payload.chartId]: next }))}
              onSelect={(value) => setSelected({ chartId: payload.chartId, value })} reference={reference} onAskAssistant={onAskAssistant} active={active} />)}</div>
              : <div className="dianzhi-chart-card dianzhi-chart-empty dianzhi-chart-invalid" role="status">
                <div className="dianzhi-chart-empty-icon"><CircleAlert size={23} aria-hidden="true" /></div>
                <h2>无法显示图表</h2>
                <p>{model || '暂时没有可绘制的数据。'}</p>
              </div>}
          </div>
          {payload.comparison && <div data-stage-part="" style={stageOrder(1)}><ComparisonCard comparison={payload.comparison} unit={payload.comparison.unit || validModel?.unit || ''} /></div>}
          {sourceQuestion && <p className="dianzhi-chart-question" title={sourceQuestion}><MessageCircle size={13} aria-hidden="true" /><span>来自提问：{sourceQuestion}</span></p>}
          </div>}
        </div>}
    </div>
  </section>
}
