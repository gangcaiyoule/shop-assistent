import { MessageCircle, MessageCircleDashed, SquarePen } from 'lucide-react'
import type { DesktopChat } from '../../../desktop/protocol'
import { Button } from '@/components/ui/button'
import { DiagnosisChat } from '@/components/workspace/diagnosis-chat'
import { Brand } from '@/components/workspace/navigation'
import { useDesktopChat } from './use-desktop-chat'

export function DesktopApp({ api }: { api: DesktopChat }) {
  const chat = useDesktopChat(api)
  return <div className="workspace">
    <aside className="workspace-sidebar"><Brand /></aside>
    <header className="workspace-header">
      <h1 className="workspace-title"><MessageCircle size={16} aria-hidden="true" />诊断对话</h1>
      <div className="compact-brand"><Brand /></div>
      <div className="header-actions">
        {(chat.messages.length > 0 || chat.historyError) &&
          <Button className="new-chat" type="button" size="sm" variant="ghost" onClick={chat.reset}
            disabled={chat.sending || chat.restoring} aria-label="新对话" title="新对话">
            <SquarePen size={16} aria-hidden="true" /><span>新对话</span>
          </Button>}
      </div>
    </header>
    <DiagnosisChat
      messages={chat.messages}
      draft={chat.draft}
      onDraft={chat.setDraft}
      onSend={chat.send}
      onCancel={chat.cancel}
      onRestore={chat.retryHistory}
      sending={chat.sending}
      restoring={chat.restoring}
      disabled={chat.restoring || !!chat.historyError || chat.sending}
      historyError={chat.historyError}
      welcome={<div className="welcome-copy">
        <div className="welcome-icon"><MessageCircleDashed size={23} aria-hidden="true" /></div>
        <h2>想了解什么经营问题？</h2>
        <p>可以先描述你观察到的变化。</p>
      </div>}
      compactOverview={null}
    />
    <aside className="evidence-sidebar" aria-label="经营数据">
      <section className="sales-panel" aria-label="销量概览">
        <h2>销量概览</h2>
        <div className="empty-chart">暂无销量数据</div>
      </section>
    </aside>
  </div>
}
