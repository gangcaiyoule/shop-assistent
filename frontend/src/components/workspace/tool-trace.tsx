import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { CircleAlert, FilePenLine, FileSearch, FileText, LoaderCircle, SlidersHorizontal, Terminal } from '@/components/icons'
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle,
} from '@/components/ui/trace'
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from '@/components/ui/code-block'
import type { ToolCall } from '@/lib/conversation'
import type { ResearchResult } from '../../../../desktop/research-contract'
import { domainSkillLabel } from '../../../../desktop/domain-skill-catalog'
import { Button } from '@/components/ui/button'
import { LanternMark } from './lantern-mark'

const toolNames: Record<string, string> = {
  mcp__xiaohongshu__publish_content: '提交小红书图文', mcp__xiaohongshu__publish_with_video: '提交小红书视频',
  mcp__xiaohongshu__post_comment_to_feed: '发送小红书评论', mcp__xiaohongshu__reply_comment_in_feed: '回复小红书评论',
  mcp__xiaohongshu__reply_notification: '回复小红书通知', mcp__xiaohongshu__list_notifications: '读取小红书通知',
  mcp__xiaohongshu__get_creator_stats: '读取小红书运营数据', mcp__xiaohongshu__get_note_stats: '读取小红书笔记数据',
  mcp__xiaohongshu__get_my_profile: '读取小红书账号信息', mcp__xiaohongshu__check_login_status: '检查小红书登录',
  calculate: '本地计算', // Existing saved conversations can contain this retired tool.
  describe_workbook: '查看工作簿', read_range: '读取原表选区', query_table: '查询和汇总',
  compare_periods: '对比周期', create_chart: '生成图表',
  research: '调研渠道', Skill: '加载领域 Skill', ask_user_question: '询问店主',
  Bash: '执行命令', Read: '读取文件', Write: '写入文件', Edit: '编辑文件',
  Glob: '查找文件', Grep: '搜索内容', TaskOutput: '读取任务输出', TaskStop: '停止任务',
  WebSearch: '联网搜索', WebFetch: '读取网页',
}

type Disclosure = { open: Record<string, boolean>; setOpen: (key: string, open: boolean) => void }
const TraceDisclosure = createContext<Disclosure | null>(null)

/** Keep reader choices above message remounts and collapsed, unmounted tool rows. */
export function ToolTraceProvider({ children }: { children: ReactNode }) {
  const [open, updateOpen] = useState<Record<string, boolean>>({})
  const setOpen = useCallback((key: string, next: boolean) => {
    updateOpen((previous) => previous[key] === next ? previous : { ...previous, [key]: next })
  }, [])
  const value = useMemo(() => ({ open, setOpen }), [open, setOpen])
  return <TraceDisclosure.Provider value={value}>{children}</TraceDisclosure.Provider>
}

export function useTraceOpen(key: string): [boolean, (open: boolean) => void] {
  const shared = useContext(TraceDisclosure)
  const [localOpen, setLocalOpen] = useState(false)
  return [shared ? shared.open[key] ?? false : localOpen,
    (next) => shared ? shared.setOpen(key, next) : setLocalOpen(next)]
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

function toolState(call: ToolCall, pending: boolean) {
  if (call.ok === false) return 'failed'
  if (call.result !== undefined) return 'done'
  return pending ? 'running' : 'unfinished'
}

function toolLabel(call: ToolCall, pending: boolean) {
  const state = toolState(call, pending)
  const input = record(call.input)
  const detail = [input.title, input.description].find((value): value is string => typeof value === 'string' && value.trim() !== '')
  if (detail) {
    const prefix = { running: '正在处理', done: '已完成', failed: '未能完成', unfinished: '未完成' }[state]
    return `${prefix}：${detail.replace(/\s+/g, ' ').trim()}`
  }
  const path = [input.file_path, input.path].find((value): value is string => typeof value === 'string')
  const skillTarget = call.tool === 'Skill' && typeof input.skill === 'string' ? domainSkillLabel(input.skill) : undefined
  const target = skillTarget ?? path?.replaceAll('\\', '/').split('/').filter(Boolean).at(-1)
    ?? [input.query, input.pattern, input.range, input.url].find((value): value is string => typeof value === 'string')
  const researchActions: Record<string, string> = { sources: '查看渠道状态', search: '搜索调研资料', read: '读取调研资料', comments: '读取评论样本', subtitle: '读取视频字幕' }
  const action = call.tool === 'research' ? researchActions[String(input.action)] ?? '调研渠道' : toolNames[call.tool] ?? '调用工具'
  const prefix = { running: '正在', done: '已', failed: '未能', unfinished: '未完成：' }[state]
  return `${prefix}${action}${target ? `：${target.replace(/\s+/g, ' ').trim()}` : ''}`
}

function completedSummary(calls: ToolCall[]) {
  const categories: Record<string, string> = {
    Bash: '执行命令', Read: '读取文件', WebFetch: '读取网页',
    Write: '编辑文件', Edit: '编辑文件', Glob: '搜索', Grep: '搜索', WebSearch: '搜索',
    describe_workbook: '查看工作簿', read_range: '查询数据', query_table: '查询数据',
    compare_periods: '查询数据', calculate: '查询数据', create_chart: '生成图表', research: '调研渠道', Skill: '加载领域 Skill', ask_user_question: '询问店主',
  }
  const counts = new Map<string, number>()
  for (const call of calls) {
    const action = categories[call.tool] ?? (call.tool.startsWith('mcp__xiaohongshu__') ? '操作小红书' : '调用工具')
    counts.set(action, (counts.get(action) ?? 0) + 1)
  }
  const labels = [...counts].slice(0, 3).map(([action, count]) => action === '执行命令'
    ? `执行 ${count} 条命令` : `${action} ${count} 次`)
  return `已${labels.join('、')}${counts.size > 3 ? '等操作' : ''}`
}

export function ToolCallList({ calls, pending = false, awaitingResponse = false, onOpenResearch }: {
  calls: ToolCall[]
  pending?: boolean
  awaitingResponse?: boolean
  onOpenResearch?: (refId: string) => Promise<void>
}) {
  const [open, setOpen] = useTraceOpen(`group:${calls[0]?.call_id ?? ''}`)
  if (!calls.length) return null
  const runningCalls = calls.filter((call) => toolState(call, pending) === 'running')
  const completed = calls.filter((call) => toolState(call, pending) === 'done')
  const failed = calls.filter((call) => toolState(call, pending) === 'failed').length
  const unfinished = calls.filter((call) => toolState(call, pending) === 'unfinished').length
  const current = runningCalls.at(-1)
  const running = !!current || pending && awaitingResponse
  const label = current ? toolLabel(current, pending) : running ? '正在整理结果'
    : completed.length ? completedSummary(completed) : `已结束 ${calls.length} 次工具调用`
  const elapsed = current?.elapsedSeconds
  const description = [failed ? `${failed} 次失败` : '', unfinished ? `${unfinished} 次未完成` : '',
    runningCalls.length > 1 ? `${runningCalls.length} 项执行中` : '', elapsed !== undefined ? `${Math.floor(elapsed)} 秒` : ''].filter(Boolean).join(' · ')
  const Icon = SlidersHorizontal

  return <TraceCollapsible data-tool-group={calls[0].call_id} open={open} onOpenChange={setOpen}>
    <TraceCollapsibleTrigger>
      <TraceLine status={running ? 'running' : undefined}>
        {running ? <LanternMark width={34} /> : <TraceIcon><Icon /></TraceIcon>}
        <TraceTitle title={label}>{label}</TraceTitle>
        {description && <TraceDescription>{description}</TraceDescription>}
      </TraceLine>
    </TraceCollapsibleTrigger>
    <TraceCollapsibleContent>
      <div className="max-h-[min(25rem,50vh)] min-w-0 overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset" role="region" aria-label="工具执行记录" tabIndex={0}>
        <Trace>
          {calls.map((call) => <ToolRow key={call.call_id} call={call} pending={pending} onOpenResearch={onOpenResearch} />)}
        </Trace>
      </div>
    </TraceCollapsibleContent>
  </TraceCollapsible>
}

function ToolRow({ call, pending, onOpenResearch }: { call: ToolCall; pending: boolean; onOpenResearch?: (refId: string) => Promise<void> }) {
  const [open, setOpen] = useTraceOpen(`call:${call.call_id}`)
  const state = toolState(call, pending)
  const running = state === 'running'
  const failed = state === 'failed'
  const input = record(call.input)
  const command = typeof input.command === 'string' ? input.command : undefined
  const label = toolLabel(call, pending)
  const Icon = failed ? CircleAlert : running ? LoaderCircle : call.tool === 'Bash' ? Terminal
    : call.tool === 'Read' ? FileText : ['Write', 'Edit'].includes(call.tool) ? FilePenLine
      : ['Glob', 'Grep'].includes(call.tool) ? FileSearch : SlidersHorizontal
  const result = outputText(call)

  return <TraceCollapsible data-tool-call={call.call_id} data-tool-state={state} open={open} onOpenChange={setOpen}>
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
        <ToolCode title={command ? 'Bash 命令' : `调用参数 · ${call.tool}`} value={command ?? format(call.input)} />
        {running ? <p role="status">正在执行，等待结果…</p> : call.result === undefined ? <p>调用已结束，未收到执行结果。</p>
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
      <p>{({ xiaohongshu: '小红书', taobao: '淘宝', jd: '京东', dianping: '大众点评', suning: '苏宁易购', xianyu: '闲鱼', bilibili: 'B站' })[source.source]}：{source.status === 'success' ? '取得 ' + source.returnedCount + ' 条' : source.error?.message}</p>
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
