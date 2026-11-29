import { ChartNoAxesCombined, Grid2X2, X } from 'lucide-react'
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { ContextReference } from '../../../desktop/context-contract'
import type { DataContext } from '../../../desktop/data-contract'

export function referenceLabel(reference: ContextReference, describeContext?: (context: DataContext) => string) {
  return reference.label ?? (reference.kind === 'table' ? describeContext?.(reference.context) ?? reference.context.range ?? '表格选区' : reference.title)
}

function ReferenceDetails({ reference, label }: { reference: ContextReference; label: string }) {
  return <>
    <PopoverHeader>
      <PopoverTitle>{reference.kind === 'table' ? '表格引用' : reference.title}</PopoverTitle>
      <PopoverDescription>{label}</PopoverDescription>
    </PopoverHeader>
    {reference.kind === 'table' ? <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
      <dt className="text-muted-foreground">数据范围</dt><dd>{reference.context.range ?? '全部数据'}</dd>
      {reference.context.rowIds && <><dt className="text-muted-foreground">所选行数</dt><dd>{reference.context.rowIds.length} 行</dd></>}
      {!reference.context.range && reference.context.rowCount !== undefined && <><dt className="text-muted-foreground">数据行数</dt><dd>{reference.context.rowCount} 行</dd></>}
      <dt className="text-muted-foreground">筛选条件</dt>
      <dd>{reference.context.filters?.length ? <ul className="flex flex-col gap-1">{reference.context.filters.map((filter, index) => <li key={index}>
        {filter.columnId} 列 · {filter.op === 'in' ? filter.value.length ? filter.value.map((value) => String(value ?? '空白')).join('、') : '未选择值'
          : `${({ eq: '等于', neq: '不等于', gte: '大于等于', lte: '小于等于', contains: '包含' })[filter.op]} ${String(filter.value ?? '空白')}`}
      </li>)}</ul> : '无'}</dd>
    </dl> : <>
      <div className="flex flex-wrap gap-2"><Badge variant="secondary">{reference.rows.length} 条数据</Badge><Badge variant="outline">{reference.columns.length} 个字段</Badge></div>
      <div className="max-h-48 overflow-auto" tabIndex={0} role="region" aria-label="图表引用数据预览">
        <Table><TableHeader><TableRow>{reference.columns.map((column) => <TableHead key={column.key}>{column.label}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{reference.rows.slice(0, 8).map((row, index) => <TableRow key={index}>{reference.columns.map((column) => <TableCell key={column.key}>{String(row[column.key] ?? '—')}</TableCell>)}</TableRow>)}</TableBody></Table>
      </div>
      {reference.rows.length > 8 && <p className="text-xs text-muted-foreground">预览前 8 条，发送时包含全部所选数据。</p>}
      {reference.sources.length > 0 && <p className="break-words text-xs text-muted-foreground">原表范围：{reference.sources.map((source) => source.range).join('、')}</p>}
    </>}
  </>
}

export function ContextReferences({ references, onRemove, describeContext }: {
  references: ContextReference[]
  onRemove?: (id: string) => void
  describeContext?: (context: DataContext) => string
}) {
  if (!references.length) return null
  return <div className="context-references flex min-w-0 flex-col gap-2" aria-label={onRemove ? '待发送的数据引用' : '提问引用的数据'}>
    {onRemove && <div className="flex items-center justify-between gap-2"><Badge variant="secondary">{references.length} 段数据</Badge><span className="text-xs text-muted-foreground">随本条问题发送</span></div>}
    <ul className="context-reference-list flex min-w-0 flex-col gap-1.5">
      {references.map((reference) => {
        const Icon = reference.kind === 'table' ? Grid2X2 : ChartNoAxesCombined
        const label = referenceLabel(reference, describeContext)
        return <li key={reference.id} className="min-w-0">
          <Popover>
            <Attachment size="xs" className="w-full">
              <AttachmentMedia><Icon /></AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle title={label}>{label}</AttachmentTitle>
                <AttachmentDescription>{reference.kind === 'chart' ? `${reference.title} · ${reference.rows.length} 条数据` : reference.context.filters?.length ? `表格选区 · ${reference.context.filters.length} 个筛选条件` : '表格选区'}</AttachmentDescription>
              </AttachmentContent>
              <PopoverTrigger asChild><AttachmentTrigger aria-label={`查看引用详情 ${label}`} /></PopoverTrigger>
              {onRemove && <AttachmentActions><AttachmentAction aria-label={`移除引用 ${label}`} onClick={() => onRemove(reference.id)}><X /></AttachmentAction></AttachmentActions>}
            </Attachment>
            <PopoverContent align="start" className="w-80 max-w-[calc(100vw-24px)]"><ReferenceDetails reference={reference} label={label} /></PopoverContent>
          </Popover>
        </li>
      })}
    </ul>
  </div>
}
