import { ChartNoAxesCombined, Grid2X2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ContextReference } from '../../../desktop/context-contract'
import type { DataContext } from '../../../desktop/data-contract'

export function referenceLabel(reference: ContextReference, describeContext?: (context: DataContext) => string) {
  return reference.label ?? (reference.kind === 'table' ? describeContext?.(reference.context) ?? reference.context.range ?? '表格选区' : reference.title)
}

export function ContextReferences({ references, onRemove, describeContext }: {
  references: ContextReference[]
  onRemove?: (id: string) => void
  describeContext?: (context: DataContext) => string
}) {
  if (!references.length) return null
  return <div className="context-references" aria-label={onRemove ? '待发送的数据引用' : '提问引用的数据'}>
    {onRemove && <p className="context-references-caption">已引用 {references.length} 段数据<span>发送问题时一起分析</span></p>}
    <ul>
      {references.map((reference) => {
        const Icon = reference.kind === 'table' ? Grid2X2 : ChartNoAxesCombined
        const label = referenceLabel(reference, describeContext)
        return <li key={reference.id}>
          <Icon aria-hidden="true" />
          <span title={label}>{reference.kind === 'chart' && <small>{reference.title}</small>}{label}</span>
          {onRemove && <Button type="button" variant="ghost" size="icon-xs" aria-label={`移除引用 ${label}`} onClick={() => onRemove(reference.id)}><X /></Button>}
        </li>
      })}
    </ul>
  </div>
}
