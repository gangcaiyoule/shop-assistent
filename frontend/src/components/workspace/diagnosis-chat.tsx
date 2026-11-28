import type { FormEvent, ReactNode } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, CircleAlert, LoaderCircle, MessageCircle, MessageCircleDashed, Square } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import { Message, MessageAvatar, MessageContent, MessageHeader } from '@/components/ui/message'
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import type { ChatMessage } from '@/lib/conversation'
import { ToolCallList } from './tool-call-list'

type DiagnosisChatProps = {
  messages: ChatMessage[]
  draft: string
  onDraft: (draft: string) => void
  onSend: (question: string) => void
  onRecheck?: () => void
  onCancel?: () => void
  onRestore: () => void
  sending: boolean
  restoring: boolean
  disabled: boolean
  historyError: string | null
  scenarioIssue?: ReactNode
  welcome?: ReactNode
  compactOverview: ReactNode
  compactStockout?: ReactNode
}

export function DiagnosisChat({
  messages, draft, onDraft, onSend, onRecheck, onCancel, onRestore, sending, restoring, disabled, historyError,
  scenarioIssue, welcome, compactOverview, compactStockout,
}: DiagnosisChatProps) {
  const latest = messages.at(-1)
  const hasEvidence = messages.some((message) => !message.pending && !message.error && message.tools?.some((call) => call.ok))

  return <main className="diagnosis-chat" aria-label="诊断对话">
    <MessageScrollerProvider autoScroll>
      <MessageScroller className="diagnosis-scroll">
        <MessageScrollerViewport className="diagnosis-viewport" aria-label="对话消息">
          <MessageScrollerContent className="diagnosis-content">
            <div className="compact-overview chat-width">{compactOverview}</div>
            {(restoring || historyError || scenarioIssue || !messages.length) && <div className="thread-welcome chat-width">
              {restoring ? <div className="conversation-loading" role="status"><LoaderCircle size={18} className="spinner" aria-hidden="true" />正在恢复对话…</div>
                : historyError ? <div className="welcome-error" role="alert">
                  <CircleAlert size={24} aria-hidden="true" />
                  <h2>对话恢复失败</h2><p>{historyError}</p>
                  <Button variant="outline" size="sm" onClick={onRestore}>重新加载</Button>
                </div>
                  : scenarioIssue ?? welcome ?? <div className="welcome-copy">
                    <div className="welcome-icon"><MessageCircleDashed size={23} aria-hidden="true" /></div>
                    <h2>想了解哪款商品的销量变化？</h2>
                    <p>说说你看到的变化，助手会查销量、促销和库存记录。</p>
                  </div>}
            </div>}
            {messages.length > 0 && <div className="chat-width message-timeline">
              {messages.map((message, index) => {
                const question = messages[index - 1]
                const retry = message === latest && message.error && question?.role === 'user' ? () => onSend(question.text) : undefined
                return <MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor={message.role === 'user'} className="diagnosis-item">
                  <ChatTurn message={message} onRetry={retry} disabled={disabled} />
                </MessageScrollerItem>
              })}
              {hasEvidence && onRecheck && <div className="recheck-row">
                <Button type="button" className="recheck-action" variant="ghost" size="sm" disabled={disabled} onClick={onRecheck}>
                  基于最新证据重新判断 <ArrowRight size={15} aria-hidden="true" />
                </Button>
              </div>}
            </div>}
            {compactStockout && <div className="compact-stockout chat-width">{compactStockout}</div>}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        {messages.length > 0 && <MessageScrollerButton variant="outline" className="jump-to-latest" aria-label="跳到最新消息">
          <ArrowDown size={16} aria-hidden="true" />
        </MessageScrollerButton>}
      </MessageScroller>
    </MessageScrollerProvider>
    <Composer draft={draft} onDraft={onDraft} onSend={onSend} onCancel={onCancel} sending={sending} disabled={disabled} />
  </main>
}

function ChatTurn({ message, onRetry, disabled }: { message: ChatMessage; onRetry?: () => void; disabled: boolean }) {
  if (message.role === 'user') {
    return <Message align="end" className="question-message" role="group" aria-label="你的提问">
      <MessageContent>
        <Bubble variant="muted" align="end" className="question-bubble"><BubbleContent>{message.text}</BubbleContent></Bubble>
      </MessageContent>
    </Message>
  }

  return <Message className="assistant-message">
    <div className="assistant-byline">
      <MessageAvatar className="assistant-avatar"><MessageCircle size={17} aria-hidden="true" /></MessageAvatar>
      <MessageHeader>店知助手</MessageHeader>
    </div>
    <MessageContent className="assistant-content">
      {message.text && <div className="assistant-text"><ReactMarkdown skipHtml>{message.text}</ReactMarkdown></div>}
      {message.pending && !message.text && <p className="thinking-status" role="status"><LoaderCircle size={15} className="spinner" aria-hidden="true" />正在查找线索…</p>}
      {message.tools?.length ? <ToolCallList calls={message.tools} /> : null}
      {message.error && <div className="message-error" role="alert">
        <CircleAlert size={17} aria-hidden="true" /><span>{message.error}</span>
        {onRetry && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onRetry}>重试</Button>}
      </div>}
      {!message.pending && !message.text && !message.error && !message.tools?.length && <p className="thinking-status">暂无回复，可以继续追问。</p>}
    </MessageContent>
  </Message>
}

function Composer({ draft, onDraft, onSend, onCancel, sending, disabled }: Pick<DiagnosisChatProps, 'draft' | 'onDraft' | 'onSend' | 'onCancel' | 'sending' | 'disabled'>) {
  const overLimit = Array.from(draft.trim()).length > 1000

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!disabled && !overLimit && draft.trim()) onSend(draft)
  }

  return <div className="composer-dock">
    <form className="chat-width composer" onSubmit={submit}>
      <InputGroup className="composer-group">
        <InputGroupTextarea
          aria-label="经营问题"
          aria-invalid={overLimit || undefined}
          value={draft}
          placeholder="继续追问，或补充你掌握的线索…"
          rows={1}
          disabled={disabled}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
        />
        <InputGroupAddon align="block-end" className="composer-actions">
          <span className="keyboard-hint">Enter 发送 <span aria-hidden="true">·</span> Shift + Enter 换行</span>
          {sending && onCancel ? <InputGroupButton className="send-button" type="button" size="icon-sm" variant="default" aria-label="停止回复" onClick={onCancel}>
            <Square size={15} aria-hidden="true" />
          </InputGroupButton> : <InputGroupButton className="send-button" type="submit" size="icon-sm" variant="default" aria-label="发送问题" disabled={disabled || overLimit || !draft.trim()}>
            {sending ? <LoaderCircle size={19} className="spinner" aria-hidden="true" /> : <ArrowUp size={20} aria-hidden="true" />}
          </InputGroupButton>}
        </InputGroupAddon>
      </InputGroup>
      {overLimit && <p className="composer-error" role="alert">问题最多可输入 1000 字。</p>}
    </form>
  </div>
}
