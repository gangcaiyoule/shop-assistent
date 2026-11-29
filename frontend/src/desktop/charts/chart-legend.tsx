import { ChevronDown } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { Button } from '@/components/ui/button'
import type { ChartModel } from './chart-model'
import type { SeriesVisibility } from './chart-selection'

export function ChartLegend({ model, visibility, onChange }: {
  model: ChartModel; visibility: SeriesVisibility; onChange: (visibility: SeriesVisibility) => void
}) {
  const changePanel = (only?: number) => onChange({ ...visibility, ...Object.fromEntries(model.series.map((series) => [series.index, only === undefined || series.index === only])) })
  return <div className="dianzhi-chart-legend" role="group" aria-label="图例筛选">
    {model.series.map((series) => <Button key={series.index} type="button" variant="ghost" size="sm" className="chart-legend-toggle"
      aria-label={`显示${series.name}`} aria-pressed={visibility[series.index] !== false}
      onClick={() => onChange({ ...visibility, [series.index]: visibility[series.index] === false })}>
      <span className="chart-legend-swatch" aria-hidden="true" style={{ backgroundColor: series.color }} />
      <span>{series.name}{series.unit ? `（${series.unit}）` : ''}{model.series.some((entry) => entry.axis === 'right') ? series.axis === 'right' ? ' · 右轴' : ' · 左轴' : ''}</span>
    </Button>)}
    {model.series.length > 1 && <DropdownMenu.Root><DropdownMenu.Trigger asChild><Button type="button" variant="ghost" size="sm" className="chart-legend-menu-trigger">单独查看<ChevronDown data-icon="inline-end" /></Button></DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content className="sheet-column-menu chart-legend-menu" align="end" sideOffset={4}><DropdownMenu.Group>
        {model.series.map((series) => <DropdownMenu.Item key={series.index} className="sheet-menu-option" aria-label={`单独查看 ${series.name}`} onSelect={() => changePanel(series.index)}>{series.name}</DropdownMenu.Item>)}
      </DropdownMenu.Group></DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>}
    {model.series.some((series) => visibility[series.index] === false) && <Button type="button" variant="ghost" size="sm" className="chart-legend-restore" onClick={() => changePanel()}>显示全部</Button>}
  </div>
}
