import { useState } from 'react'
import { CircleAlert, FilePenLine, FileSearch, FileText, LoaderCircle, SlidersHorizontal, Terminal } from 'lucide-react'
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle,
} from '@/components/ui/trace'
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from '@/components/ui/code-block'
import type { ToolCall } from '@/lib/conversation'
import type { ResearchResult } from '../../../../desktop/research-contract'
import { Button } from '@/components/ui/button'

const toolNames: Record<string, string> = {
  calculate: '本地计算', // Existing saved conversations can contain this retired tool.
  describe_workbook: '查看工作簿', read_range: '读取原表选区', query_table: '查询和汇总',
  compare_periods: '对比周期', create_chart: '生成图表',
  research: '调研渠道',
  Bash: '执行命令', Read: '读取文件', Write: '写入文件', Edit: '编辑文件',
  Glob: '查找文件', Grep: '搜索内容', TaskOutput: '读取任务输出', TaskStop: '停止任务',
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function format(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((block) => typeof record(block).text === 'string' ? record(block).text : JSON.stringify(block, null, 2)).join('\n')
  return JSON.stringify(value, null, 2) ?? ''
}

function outputText(call: ToolCall) {
  const output = record(call.result)
  if (typeof output.stdout === 'string' || typeof output.stderr === 'string') {
    return [output.stdout, output.stderr].filter(Boolean).join('\n') || (call.ok === false ? '命令执行失败。' : '命令已完成，无输出。')
  }
  return format(call.result)
}

export function ToolCallList({ calls, onOpenResearch }: { calls: ToolCall[]; onOpenResearch?: (refId: string) => Promise<void> }) {
  return <Trace aria-label="工具执行过程">
    {calls.map((call) => <ToolRow key={call.call_id} call={call} onOpenResearch={onOpenResearch} />)}
  </Trace>
}

function ToolRow({ call, onOpenResearch }: { call: ToolCall; onOpenResearch?: (refId: string) => Promise<void> }) {
  const [open, setOpen] = useState<boolean>()
  const running = call.result === undefined
  const failed = call.ok === false
  const input = record(call.input)
  const command = typeof input.command === 'string' ? input.command : undefined
  const target = command ?? [input.query, input.file_path, input.path, input.pattern, input.range].find((value) => typeof value === 'string')
  const researchActions: Record<string, string> = { sources: '查看渠道状态', search: '搜索调研资料', read: '读取调研资料', comments: '读取评论样本' }
  const action = call.tool === 'research' ? researchActions[String(input.action)] ?? '调研渠道' : toolNames[call.tool] ?? call.tool
  const label = `${running ? '正在' : failed ? '未能' : '已'}${action}${typeof target === 'string' ? `：${target.split('\n')[0]}` : ''}`
  const Icon = failed ? CircleAlert : running ? LoaderCircle : call.tool === 'Bash' ? Terminal
    : call.tool === 'Read' ? FileText : ['Write', 'Edit'].includes(call.tool) ? FilePenLine
      : ['Glob', 'Grep'].includes(call.tool) ? FileSearch : SlidersHorizontal
  const result = outputText(call)

  return <TraceCollapsible open={open ?? failed} onOpenChange={setOpen}>
    <TraceCollapsibleTrigger>
      <TraceLine status={running ? 'running' : failed ? 'error' : undefined}>
        <TraceIcon><Icon className={running ? 'animate-spin motion-reduce:animate-none' : undefined} /></TraceIcon>
        <TraceTitle title={label}>{label}</TraceTitle>
        {call.elapsedSeconds !== undefined && <TraceDescription>{Math.floor(call.elapsedSeconds)} 秒</TraceDescription>}
      </TraceLine>
    </TraceCollapsibleTrigger>
    <TraceCollapsibleContent>
      <div className="flex min-w-0 flex-col gap-3">
        {call.tool === 'research' && !running && <ResearchSummary value={call.result} onOpenResearch={onOpenResearch} />}
        <ToolCode title={command ? 'Bash 命令' : '调用参数'} value={command ?? format(call.input)} />
        {running ? <p role="status">正在执行，等待结果…</p>
          : <ToolCode title={failed ? '执行失败' : '执行结果'} value={result} failed={failed} />}
      </div>
    </TraceCollapsibleContent>
  </TraceCollapsible>
}

function ResearchSummary({ value, onOpenResearch }: { value: unknown; onOpenResearch?: (refId: string) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const result = record(value)
  if (!Array.isArray(result.sourceResults)) return null
  const sources = (result as unknown as ResearchResult).sourceResults
  return <div className="flex min-w-0 flex-col gap-3 text-sm">
    {error && <p role="alert">{error}</p>}
    {result.status === 'partial' && <p>部分渠道未完成，以下保留已取得的结果。</p>}
    {sources.map((source) => <section key={source.source} className="flex min-w-0 flex-col gap-2" aria-label={source.source + '调研结果'}>
      <p>{({ xiaohongshu: '小红书', taobao: '淘宝', jd: '京东', dianping: '大众点评', suning: '苏宁易购' })[source.source]}：{source.status === 'success' ? '取得 ' + source.returnedCount + ' 条' : source.error?.message}</p>
      {source.error?.userAction && <p>{source.error.userAction}</p>}
      {source.scope === 'loaded_comments' && source.reportedTotal && <p className="text-muted-foreground">页面标注评价量：{source.reportedTotal}；本次读取 {source.loadedCount ?? source.returnedCount} 条样本。</p>}
      {source.items.slice(0, 5).map((item) => <div key={item.refId} className="flex min-w-0 flex-col gap-1">
        {onOpenResearch
        ? <Button type="button" variant="link" size="sm" className="min-w-0 justify-start truncate" disabled={opening}
            onClick={async () => {
              setOpening(true); setError(null)
              try { await onOpenResearch(item.refId) } catch (failure) { setError(failure instanceof Error ? failure.message : '来源暂时无法打开，请重新搜索。') }
              finally { setOpening(false) }
            }}>{item.title || item.text || '查看来源'}</Button>
        : <a href={item.url} target="_blank" rel="noreferrer" className="min-w-0 truncate underline underline-offset-4">{item.title || item.text || '查看来源'}</a>}
        {item.kind === 'product' && <div className="flex min-w-0 flex-col gap-1 text-muted-foreground">
          <p className="break-words">展示价：{item.price?.text || '未取得'} · 店铺：{item.shop || '未取得'}</p>
          {item.price?.conditions && <p className="break-words">价格条件：{item.price.conditions}</p>}
          {!!Object.keys(item.specs ?? {}).length && <p className="break-words">规格：{Object.entries(item.specs ?? {}).slice(0, 5).map(([key, value]) => key + '：' + value).join('；')}</p>}
        </div>}
      </div>)}
      {source.warnings.map((warning) => <p key={warning} className="text-muted-foreground">{warning}</p>)}
    </section>)}
  </div>
}

function ToolCode({ title, value, failed }: { title: string; value: string; failed?: boolean }) {
  return <CodeBlock size="sm" variant={failed ? 'destructive' : 'default'}>
    <CodeBlockHeader>
      <CodeBlockTitle>{title}</CodeBlockTitle>
      <CodeBlockActions><CodeBlockCopyButton value={value} aria-label={`复制${title}`} /></CodeBlockActions>
    </CodeBlockHeader>
    <CodeBlockContent wrap className="max-h-64">{value}</CodeBlockContent>
  </CodeBlock>
}
