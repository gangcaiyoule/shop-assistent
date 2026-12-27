import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, ChartNoAxesCombined, CircleAlert, Grid2X2, LoaderCircle, Square, X } from '@/components/icons'
import { AssistantMarkdown } from './assistant-markdown'
import { LanternMark } from './lantern-mark'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import { Message, MessageContent, MessageFooter, MessageHeader } from '@/components/ui/message'
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import type { ChatMessage } from '@/lib/conversation'
import type { ChartPayload, DataContext } from '../../../../desktop/data-contract'
import { filterDomainSkills, slashSkillQuery, type DomainSkillOption } from '../../../../desktop/domain-skill-catalog'
import { ToolCallList, ToolTraceProvider, useTraceOpen } from './tool-trace'
import { SKILL_COMMAND_MENU_ID, SkillCommandMenu, skillCommandOptionId } from './skill-command-menu'
import { TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from '@/components/ui/trace'
import { ContextReferences } from '@/desktop/context-references'
import { WorkflowEntry } from '@/components/workflow/workflow-entry'

type DiagnosisChatProps = {
  messages: ChatMessage[]
  draft: string
  onDraft: (draft: string) => void
  onSend: (question: string) => void
  onCancel?: () => void
  onSteer?: (message: string) => Promise<boolean>
  onRestore: () => void
  onRetry?: (question: ChatMessage) => void
  onOpenChart?: (chart: ChartPayload, question?: string) => void
  onOpenResearch?: (refId: string) => Promise<void>
  describeContext?: (context: DataContext) => string
  sending: boolean
  restoring: boolean
  disabled: boolean
  historyError: string | null
  welcome: ReactNode
  composerContext?: ReactNode
  composerPlaceholder?: string
  notice?: ReactNode
  focusKey?: number
  composerAttachments?: ReactNode
  composerActions?: ReactNode
  onPaste?: (event: ClipboardEvent) => void
  onDrop?: (event: DragEvent) => void
  sendBlocked?: boolean
  canSendEmpty?: boolean
  renderMessageAttachments?: (message: ChatMessage) => ReactNode
  renderMessageArtifacts?: (message: ChatMessage) => ReactNode
  renderChannelRecoveries?: (message: ChatMessage) => ReactNode
  channelDock?: ReactNode
  questionDock?: ReactNode
}

export function DiagnosisChat({
  messages, draft, onDraft, onSend, onCancel, onRestore, onRetry, onOpenChart, describeContext, sending, restoring, disabled, historyError, welcome, composerContext, composerPlaceholder, notice,
  focusKey, composerAttachments, composerActions, onPaste, onDrop, sendBlocked, canSendEmpty, renderMessageAttachments, renderMessageArtifacts, renderChannelRecoveries, channelDock, questionDock, onOpenResearch, onSteer,
}: DiagnosisChatProps) {
  const latest = messages.at(-1)

  return <ToolTraceProvider><main className="diagnosis-chat" aria-label="诊断对话">
    <MessageScrollerProvider autoScroll>
      <MessageScroller className="diagnosis-scroll">
        <MessageScrollerViewport className="diagnosis-viewport" aria-label="对话消息">
          <MessageScrollerContent className="diagnosis-content">
            {(restoring || historyError || !messages.length) && <div className="thread-welcome chat-width">
              {restoring ? <div className="conversation-loading" role="status"><LoaderCircle size={18} className="spinner" aria-hidden="true" />正在恢复对话…</div>
                : historyError ? <div className="welcome-error" role="alert">
                  <CircleAlert size={24} aria-hidden="true" />
                  <h2>对话恢复失败</h2><p>{historyError}</p>
                  <Button variant="outline" size="sm" onClick={onRestore}>重新加载</Button>
                </div>
                  : welcome}
            </div>}
            {messages.length > 0 && <div className="chat-width message-timeline">
              {messages.map((message, index) => {
                const question = messages[index - 1]
                const retry = message === latest && message.error && question?.role === 'user'
                  ? () => onRetry ? onRetry(question) : onSend(question.text)
                  : undefined
                return <MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor={message.role === 'user'} className="diagnosis-item">
                  <ChatTurn message={message} question={question?.role === 'user' ? question.text : undefined} onRetry={retry} disabled={disabled} onOpenResearch={onOpenResearch}
                    attachments={renderMessageAttachments?.(message)}
                    artifacts={renderMessageArtifacts?.(message)}
                    recoveries={renderChannelRecoveries?.(message)}
                    contextLabel={message.context && describeContext?.(message.context)}
                    onOpenChart={onOpenChart ? (chart) => onOpenChart(chart, question?.role === 'user' ? question.text : undefined) : undefined} />
                </MessageScrollerItem>
              })}
            </div>}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        {messages.length > 0 && <MessageScrollerButton variant="outline" className="jump-to-latest" aria-label="跳到最新消息">
          <ArrowDown size={16} aria-hidden="true" />
        </MessageScrollerButton>}
      </MessageScroller>
    </MessageScrollerProvider>
    {channelDock && <div className="chat-width channel-dock-slot">{channelDock}</div>}
    {questionDock ?? <Composer draft={draft} onDraft={onDraft} onSend={onSend} onCancel={onCancel} onSteer={onSteer} sending={sending} disabled={disabled} composerContext={composerContext} composerPlaceholder={composerPlaceholder} notice={notice}
      focusKey={focusKey} composerAttachments={composerAttachments} composerActions={composerActions} onPaste={onPaste} onDrop={onDrop} sendBlocked={sendBlocked} canSendEmpty={canSendEmpty} />}
  </main></ToolTraceProvider>
}

function ChatTurn({ message, question, onRetry, onOpenChart, disabled, contextLabel, attachments, artifacts, recoveries, onOpenResearch }: {
  message: ChatMessage
  question?: string
  onRetry?: () => void
  onOpenChart?: (chart: ChartPayload) => void
  onOpenResearch?: (refId: string) => Promise<void>
  disabled: boolean
  contextLabel?: string
  attachments?: ReactNode
  artifacts?: ReactNode
  recoveries?: ReactNode
}) {
  if (message.role === 'user') {
    return <Message align="end" className="question-message" role="group" aria-label="你的提问">
      <MessageContent className="user-message-content">
          {attachments}
          {message.options?.references?.length ? <ContextReferences references={message.options.references} /> : contextLabel && <span className="chat-context-label"><Grid2X2 size={13} aria-hidden="true" />{contextLabel}</span>}
        {message.text && <Bubble variant="muted" align="end" className="question-bubble"><BubbleContent>{message.text}</BubbleContent></Bubble>}
      </MessageContent>
    </Message>
  }

  return <Message className="assistant-message">
    <div className="assistant-byline">
      <span className="assistant-seal" aria-hidden="true" />
      <MessageHeader>Lantern 诊断</MessageHeader>
    </div>
    <MessageContent className="assistant-content">
      <AssistantParts message={message} onOpenResearch={onOpenResearch} />
      {recoveries}
      {message.steering?.filter((entry) => entry.status !== 'received').map((entry) => <p key={entry.id} className="steering-status" role="status">
        {entry.status === 'queued' ? '等待接入' : '未接入'}：{entry.text}{entry.error && `（${entry.error}）`}
      </p>)}
      <WorkflowEntry message={message} question={question} onOpenResearch={onOpenResearch} />
      {artifacts}
      {message.pending && !message.text && !message.tools?.length && <p className="thinking-status" role="status"><LanternMark width={40} />正在处理…</p>}
      {onOpenChart && message.charts?.filter((chart) => !artifacts || !message.artifacts?.some((artifact) => artifact.kind === 'chart' && artifact.chartId === chart.chartId)).map((chart) =>
        <button type="button" className="chat-chart-link" key={chart.chartId} onClick={() => onOpenChart(chart)}>
          <ChartNoAxesCombined size={16} aria-hidden="true" />
          <span>{chart.spec.title}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      )}
      {message.error && <div className="message-error" role="alert">
        <CircleAlert size={17} aria-hidden="true" /><span>{message.error}</span>
        {onRetry && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onRetry}>重试</Button>}
      </div>}
      {!message.pending && !message.text && !message.error && !message.tools?.length && !message.charts?.length && !message.artifacts?.length && <p className="thinking-status">暂无回复，可以继续追问。</p>}
    </MessageContent>
  </Message>
}

export function AssistantParts({ message, onOpenResearch }: { message: ChatMessage; onOpenResearch?: (refId: string) => Promise<void> }) {
  const [processOpen, setProcessOpen] = useTraceOpen(`process:${message.tools?.[0]?.call_id ?? message.id}`)
  const process = (children: ReactNode) => <TraceCollapsible data-process={message.id} open={processOpen} onOpenChange={setProcessOpen}>
    <TraceCollapsibleTrigger><TraceLine><TraceTitle>查看执行过程</TraceTitle></TraceLine></TraceCollapsibleTrigger>
    <TraceCollapsibleContent><div className="flex min-w-0 flex-col gap-4">{children}</div></TraceCollapsibleContent>
  </TraceCollapsible>
  if (!message.parts?.length) return <>
    {!message.pending && message.tools?.length ? process(<ToolCallList calls={message.tools} onOpenResearch={onOpenResearch} />) : null}
    {message.text && <AssistantMarkdown text={message.text} pending={message.pending} />}
    {message.pending && message.tools?.length ? <ToolCallList calls={message.tools} pending awaitingResponse onOpenResearch={onOpenResearch} /> : null}
  </>
  const calls = new Map(message.tools?.map((call) => [call.call_id, call]))
  const groups: ({ type: 'text'; text: string; final?: boolean } | { type: 'steering'; id: string } | { type: 'tools'; calls: NonNullable<ChatMessage['tools']> })[] = []
  for (const part of message.parts) {
    if (part.type === 'text') { if (part.text.trim()) groups.push(part) }
    else if (part.type === 'steering') groups.push(part)
    else {
      const call = calls.get(part.call_id)
      if (!call) continue
      const last = groups.at(-1)
      if (last?.type === 'tools') last.calls.push(call)
      else groups.push({ type: 'tools', calls: [call] })
    }
  }
  const rendered = groups.map((group, index) => group.type === 'text'
    ? <AssistantMarkdown key={index} text={group.text} pending={message.pending && index === groups.length - 1} />
    : group.type === 'steering' ? <Message key={`steering:${group.id}`} align="end" aria-label="已接入的引导消息" className="steering-message"><MessageContent>
      <Bubble variant="muted" align="end"><BubbleContent>{message.steering?.find((entry) => entry.id === group.id)?.text}</BubbleContent></Bubble>
      <ContextReferences references={message.steering?.find((entry) => entry.id === group.id)?.references ?? []} />
      <MessageFooter>已接入</MessageFooter>
    </MessageContent></Message>
    : <ToolCallList key={`tools:${group.calls[0].call_id}`} calls={group.calls} pending={message.pending} awaitingResponse={message.pending && index === groups.length - 1} onOpenResearch={onOpenResearch} />)
  const last = groups.at(-1)
  // Only a confirmed SDK end_turn or a settled history turn can end the process.
  // A tool result followed by more text may still be another progress update.
  const settled = !message.pending || last?.type === 'text' && last.final
  if (!settled || !groups.some((group) => group.type === 'tools')) return rendered
  const answerIndex = last?.type === 'text' ? groups.length - 1 : groups.length
  return <>{process(rendered.slice(0, answerIndex))}{rendered.slice(answerIndex)}</>
}

function Composer({
  draft, onDraft, onSend, onCancel, sending, disabled, composerContext, composerPlaceholder = '继续追问，或补充你掌握的线索…',
  notice, focusKey, composerAttachments, composerActions, onPaste, onDrop, sendBlocked, canSendEmpty, onSteer,
}: Pick<DiagnosisChatProps, 'draft' | 'onDraft' | 'onSend' | 'onCancel' | 'sending' | 'disabled' | 'composerContext' | 'composerPlaceholder' | 'notice' | 'focusKey' | 'composerAttachments' | 'composerActions' | 'onPaste' | 'onDrop' | 'sendBlocked' | 'canSendEmpty' | 'onSteer'>) {
  const [staged, setStaged] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [skillIndex, setSkillIndex] = useState(0)
  const [dismissedSkillDraft, setDismissedSkillDraft] = useState<string | null>(null)
  const overLimit = Array.from(draft.trim()).length > 1000
  const canSubmit = !disabled && !sendBlocked && !overLimit && (draft.trim().length > 0 || canSendEmpty)
  const textarea = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (focusKey && !disabled) textarea.current?.focus() }, [focusKey, disabled])
  const skillQuery = !disabled && !sending ? slashSkillQuery(draft) : undefined
  const skillMatches = skillQuery === undefined ? [] : filterDomainSkills(skillQuery)
  const skillMenuOpen = skillMatches.length > 0 && dismissedSkillDraft !== draft
  const activeSkillIndex = skillMenuOpen ? Math.min(skillIndex, skillMatches.length - 1) : 0
  const activeSkill = skillMenuOpen ? skillMatches[activeSkillIndex] : undefined
  useEffect(() => { setSkillIndex(0) }, [skillQuery])

  function chooseSkill(skill: DomainSkillOption) {
    const next = `${skill.command} `
    setDismissedSkillDraft(null)
    setSkillIndex(0)
    onDraft(next)
    requestAnimationFrame(() => {
      const node = textarea.current
      if (!node) return
      node.focus()
      node.setSelectionRange(next.length, next.length)
    })
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSubmit) return
    if (sending) {
      if (onSteer && !staged) { setStaged(draft.trim() || '请分析附上的数据。'); onDraft('') }
    } else onSend(draft)
  }

  async function guide() {
    if (!staged || !onSteer || submitting) return
    setSubmitting(true)
    try { if (await onSteer(staged)) setStaged('') } finally { setSubmitting(false) }
  }

  return <div className="composer-dock">
    {notice && <div className="chat-width composer-notice">{notice}</div>}
    {staged && <div className="chat-width steering-draft" aria-label="待发送的引导消息">
      <span className="steering-draft-text">{staged}</span>
      <span className="steering-status">未发送</span>
      <Button type="button" variant="ghost" size="sm" disabled={disabled || submitting} onClick={() => void guide()}>{submitting ? '提交中…' : sending ? '引导' : '发送'}</Button>
      <Button type="button" variant="ghost" size="sm" disabled={submitting || !!draft} onClick={() => { onDraft(staged); setStaged(''); textarea.current?.focus() }}>编辑</Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="删除待发送消息" disabled={submitting} onClick={() => setStaged('')}><X /></Button>
    </div>}
    <form className="chat-width composer relative" onSubmit={submit} onPaste={onPaste} onDrop={onDrop} onDragOver={(event) => { if (onDrop && event.dataTransfer.types.includes('Files')) event.preventDefault() }}>
      {skillMenuOpen && activeSkill && <SkillCommandMenu skills={skillMatches} activeIndex={activeSkillIndex} onActive={setSkillIndex} onSelect={chooseSkill} />}
      <InputGroup className="composer-group">
        <InputGroupTextarea
          ref={textarea}
          aria-label="经营问题"
          aria-invalid={overLimit || undefined}
          value={draft}
          placeholder={sending && onSteer ? '补充要求，按 Enter 暂存后点击「引导」发送…' : composerPlaceholder}
          rows={1}
          disabled={disabled}
          aria-autocomplete={skillQuery === undefined ? undefined : 'list'}
          aria-controls={skillMenuOpen ? SKILL_COMMAND_MENU_ID : undefined}
          aria-expanded={skillQuery === undefined ? undefined : skillMenuOpen}
          aria-activedescendant={activeSkill ? skillCommandOptionId(activeSkill) : undefined}
          onChange={(event) => onDraft(event.target.value)}
          onFocus={() => setDismissedSkillDraft(null)}
          onBlur={() => { if (skillMenuOpen) setDismissedSkillDraft(draft) }}
          onKeyDown={(event) => {
            if (skillMenuOpen && activeSkill) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setSkillIndex((activeSkillIndex + 1) % skillMatches.length)
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setSkillIndex((activeSkillIndex - 1 + skillMatches.length) % skillMatches.length)
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setDismissedSkillDraft(draft)
                return
              }
              if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                chooseSkill(activeSkill)
                return
              }
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
        />
        {composerAttachments && <InputGroupAddon align="block-start" className="composer-attachments">{composerAttachments}</InputGroupAddon>}
        <InputGroupAddon align="block-end" className="composer-actions" onClick={(event) => {
          if (event.target === event.currentTarget) textarea.current?.focus()
        }}>
          {composerActions}
          {composerContext}
          {sending && onSteer && <InputGroupButton type="submit" variant="ghost" size="sm" disabled={!canSubmit || !!staged}>暂存引导</InputGroupButton>}
          {sending && onCancel ? <InputGroupButton className="send-button" type="button" size="icon-sm" variant="default" aria-label="停止回复" onClick={onCancel}>
            <Square size={15} aria-hidden="true" />
          </InputGroupButton> : <InputGroupButton className="send-button" type="submit" size="icon-sm" variant="default" aria-label="发送问题" title="Enter 发送，Shift + Enter 换行" disabled={!canSubmit}>
            {sending ? <LoaderCircle size={19} className="spinner" aria-hidden="true" /> : <ArrowUp size={20} aria-hidden="true" />}
          </InputGroupButton>}
        </InputGroupAddon>
      </InputGroup>
      {overLimit && <p className="composer-error" role="alert">问题最多可输入 1000 字。</p>}
    </form>
  </div>
}
