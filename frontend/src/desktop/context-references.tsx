import { useLayoutEffect, useRef, useState } from 'react'
import { ChartNoAxesCombined, ChevronDown, Grid2X2, X } from '@/components/icons'
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment'
import { Button } from '@/components/ui/button'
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

function ReferenceChip({ reference, label, onRemove }: { reference: ContextReference; label: string; onRemove?: (id: string) => void }) {
  const Icon = reference.kind === 'table' ? Grid2X2 : ChartNoAxesCombined
  return <Popover>
    <Attachment size="xs" className="reference-chip">
      <AttachmentMedia><Icon /></AttachmentMedia>
      <AttachmentContent><AttachmentTitle title={label}>{label}</AttachmentTitle></AttachmentContent>
      <PopoverTrigger asChild><AttachmentTrigger aria-label={`查看引用详情 ${label}`} /></PopoverTrigger>
      {onRemove && <AttachmentActions><AttachmentAction aria-label={`移除引用 ${label}`} onClick={() => onRemove(reference.id)}><X /></AttachmentAction></AttachmentActions>}
    </Attachment>
    <PopoverContent align="start" aria-label={`引用详情 ${label}`} className="reference-details"><ReferenceDetails reference={reference} label={label} /></PopoverContent>
  </Popover>
}

export function ContextReferences({ references, onRemove, describeContext }: {
  references: ContextReference[]; onRemove?: (id: string) => void; describeContext?: (context: DataContext) => string
}) {
  const container = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState(false)
  useLayoutEffect(() => {
    const update = () => setCollapsed(references.length > 1 && Boolean(container.current && measure.current && measure.current.scrollWidth > container.current.clientWidth))
    const observer = new ResizeObserver(update)
    if (container.current) observer.observe(container.current)
    if (measure.current) observer.observe(measure.current)
    update()
    return () => observer.disconnect()
  }, [references, onRemove, describeContext])
  if (!references.length) return null
  const list = <ul className="context-reference-list" aria-label={onRemove ? '待发送引用列表' : '消息引用列表'}>{references.map((reference) => <li key={reference.id}>
    <ReferenceChip reference={reference} label={referenceLabel(reference, describeContext)} onRemove={onRemove} />
  </li>)}</ul>
  return <div ref={container} className="context-references" aria-label={onRemove ? '待发送的数据引用' : '提问引用的数据'}>
    <div ref={measure} className="reference-measure" aria-hidden="true">{references.map((reference) => {
      const Icon = reference.kind === 'table' ? Grid2X2 : ChartNoAxesCombined
      return <span key={reference.id} className="reference-chip-measure"><Icon /><span>{referenceLabel(reference, describeContext)}</span>{onRemove && <X />}</span>
    })}</div>
    {collapsed ? <Popover><PopoverTrigger asChild><Button type="button" variant="outline" size="sm" className="reference-summary">已引用 {references.length} 段数据<ChevronDown data-icon="inline-end" /></Button></PopoverTrigger>
      <PopoverContent layout="list" align="start" aria-label="数据引用列表" className="reference-summary-content"><PopoverHeader><PopoverTitle>{onRemove ? '待发送的数据引用' : '本条消息的数据引用'}</PopoverTitle><PopoverDescription>点击范围查看详情{onRemove ? '，或逐段移除。' : '。'}</PopoverDescription></PopoverHeader>{list}</PopoverContent>
    </Popover> : list}
  </div>
}
