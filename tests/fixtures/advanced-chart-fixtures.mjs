import { randomUUID } from 'node:crypto'

// Keep the offline Electron regression reproducible without local design or model evidence.
export function createAdvancedChartFixtures() {
  const result = {
    resultId: randomUUID(),
    columns: [
      { key: 'day', label: '日期', kind: 'date' },
      { key: 'sales', label: '销售额', kind: 'number', unit: '元' },
      { key: 'cups', label: '杯数', kind: 'number', unit: '杯' },
      { key: 'store', label: '堂食', kind: 'number', unit: '元' },
      { key: 'delivery', label: '外卖', kind: 'number', unit: '元' },
      { key: 'share', label: '堂食占比', kind: 'number', unit: '%' },
    ],
    rows: [
      { day: '2026-11-27', sales: 840, cups: 42, store: 520, delivery: 320, share: 61.9 },
      { day: '2026-11-28', sales: 920, cups: 46, store: 540, delivery: 380, share: 58.7 },
      { day: '2026-11-29', sales: 700, cups: 35, store: 410, delivery: 290, share: 58.6 },
    ],
    sources: [],
  }
  const chart = (spec) => ({ chartId: randomUUID(), result, spec: {
    resultId: result.resultId, xKey: 'day', yKey: 'sales', ...spec,
  } })
  return [
    chart({ title: '日销售额与杯数', type: 'combo', series: [
      { yKey: 'sales', type: 'bar' }, { yKey: 'cups', type: 'line', axis: 'right' },
    ] }),
    chart({ title: '渠道销售构成与占比', type: 'combo', series: [
      { yKey: 'store', type: 'bar', stack: 'sales' }, { yKey: 'delivery', type: 'bar', stack: 'sales' },
      { yKey: 'share', type: 'line', axis: 'right' },
    ] }),
    chart({ title: '横向金额与杯数', type: 'bar', orientation: 'horizontal',
      panels: [{ id: 'money', title: '销售金额' }, { id: 'volume', title: '销售杯数' }],
      series: [{ yKey: 'sales', panelId: 'money' }, { yKey: 'cups', panelId: 'volume' }],
    }),
    chart({ title: '金额、杯数与占比', type: 'combo',
      panels: [{ id: 'money', title: '销售金额' }, { id: 'volume', title: '销售杯数' }, { id: 'ratio', title: '堂食占比' }],
      series: [{ yKey: 'sales', type: 'bar', panelId: 'money' }, { yKey: 'cups', type: 'bar', panelId: 'volume' }, { yKey: 'share', type: 'line', panelId: 'ratio' }],
    }),
  ]
}
