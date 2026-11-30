import { Button } from '@/components/ui/button'
import type { ChartModel } from './chart-model'
import type { SeriesVisibility } from './chart-selection'

export function ChartLegend({ model, visibility, onChange }: {
  model: ChartModel; visibility: SeriesVisibility; onChange: (visibility: SeriesVisibility) => void
}) {
  const mixedUnits = new Set(model.series.map((series) => series.unit)).size > 1
  return <div className="dianzhi-chart-legend" role="group" aria-label="图例筛选">
    {model.series.map((series) => <Button key={series.index} type="button" variant="ghost" size="sm" className="chart-legend-toggle"
      aria-label={`显示${series.name}`} aria-pressed={visibility[series.index] !== false}
      onClick={() => onChange({ ...visibility, [series.index]: visibility[series.index] === false })}>
      <span className="chart-legend-swatch" aria-hidden="true" style={{ backgroundColor: series.color }} />
      <span>{series.name}{mixedUnits && series.unit ? `（${series.unit}）` : ''}{model.series.some((entry) => entry.axis === 'right') ? series.axis === 'right' ? ' · 右轴' : ' · 左轴' : ''}</span>
    </Button>)}
    {model.series.some((series) => visibility[series.index] === false) && <Button type="button" variant="ghost" size="sm" className="chart-legend-restore"
      onClick={() => onChange({ ...visibility, ...Object.fromEntries(model.series.map((series) => [series.index, true])) })}>显示全部</Button>}
  </div>
}
