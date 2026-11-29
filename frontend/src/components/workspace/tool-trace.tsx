import { useState } from 'react'
import { CircleAlert, FilePenLine, FileSearch, FileText, LoaderCircle, SlidersHorizontal, Terminal } from 'lucide-react'
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle,
} from '@/components/ui/trace'
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from '@/components/ui/code-block'
import type { ToolCall } from '@/lib/conversation'

const toolNames: Record<string, string> = {
  calculate: '本地计算', // Existing saved conversations can contain this retired tool.
  describe_workbook: '查看工作簿', read_range: '读取原表选区', query_table: '查询和汇总',
  compare_periods: '对比周期', create_chart: '生成图表',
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

export function ToolCallList({ calls }: { calls: ToolCall[] }) {
  return <Trace aria-label="工具执行过程">
    {calls.map((call) => <ToolRow key={call.call_id} call={call} />)}
  </Trace>
}

function ToolRow({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState<boolean>()
  const running = call.result === undefined
  const failed = call.ok === false
  const input = record(call.input)
  const command = typeof input.command === 'string' ? input.command : undefined
  const target = command ?? [input.file_path, input.path, input.pattern, input.range].find((value) => typeof value === 'string')
  const action = toolNames[call.tool] ?? call.tool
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
        <ToolCode title={command ? 'Bash 命令' : '调用参数'} value={command ?? format(call.input)} />
        {running ? <p role="status">正在执行，等待结果…</p>
          : <ToolCode title={failed ? '执行失败' : '执行结果'} value={result} failed={failed} />}
      </div>
    </TraceCollapsibleContent>
  </TraceCollapsible>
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
