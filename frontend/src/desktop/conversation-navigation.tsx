import { useState } from 'react'
import { ChevronRight, Folder } from '@/components/icons'
import type { ChatSnapshot } from '../../../desktop/chat-contract'
import { shortTime } from '@/lib/format-time'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem } from '@/components/ui/sidebar'

export function ConversationNavigation({ snapshot, disabled, onOpen, runningConversationIds = [] }: { snapshot: ChatSnapshot; runningConversationIds?: string[]; disabled: boolean; onOpen: (id: string) => void }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const activeWorkspaceId = snapshot.current?.workspaceId ?? snapshot.draftWorkspaceId
  return <SidebarGroup className="conversation-navigation">
    <SidebarGroupLabel>工作文件夹</SidebarGroupLabel>
    <SidebarMenu>
      {[...snapshot.workspaces].sort((a, b) => Number(a.isDefault) - Number(b.isDefault)).map((workspace) => {
        const conversations = snapshot.conversations.filter((item) => item.workspaceId === workspace.id)
        const open = expanded[workspace.id] ?? activeWorkspaceId === workspace.id
        return <SidebarMenuItem key={workspace.id}>
          <Collapsible open={open} onOpenChange={(value) => setExpanded((previous) => ({ ...previous, [workspace.id]: value }))}>
            <CollapsibleTrigger render={<SidebarMenuButton className="conversation-folder" isActive={activeWorkspaceId === workspace.id} title={workspace.path} />}>
              <ChevronRight className={open ? 'folder-chevron folder-open' : 'folder-chevron'} /><Folder /><span>{workspace.name}</span>
              {conversations.length > 0 && <small>{conversations.length}</small>}
            </CollapsibleTrigger>
            <CollapsibleContent>
              {conversations.length ? <SidebarMenuSub>
                {conversations.map((conversation) => {
                  const running = runningConversationIds.includes(conversation.id)
                  return <SidebarMenuSubItem key={conversation.id}>
                    <SidebarMenuSubButton asChild isActive={snapshot.current?.id === conversation.id} title={conversation.title}>
                      <button type="button" disabled={disabled} onClick={() => onOpen(conversation.id)} aria-current={snapshot.current?.id === conversation.id ? 'page' : undefined}>
                        <span>{conversation.title}</span>
                        {running && <span className="conversation-running" aria-label="正在执行" role="status" />}
                        <time dateTime={conversation.updatedAt}>{shortTime(conversation.updatedAt)}</time>
                      </button>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                })}
              </SidebarMenuSub> : <p className="conversation-empty">还没有对话</p>}
            </CollapsibleContent>
          </Collapsible>
        </SidebarMenuItem>
      })}
    </SidebarMenu>
  </SidebarGroup>
}
