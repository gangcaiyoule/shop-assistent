import { useRef, useState } from 'react'
import { Globe, Paperclip, Plus, Telescope } from '@/components/icons'
import type { DesktopResearch } from '../../../desktop/research-contract'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { InputGroupButton } from '@/components/ui/input-group'
import { ChatAttachmentPicker, type ChatAttachments } from '@/components/workspace/chat-attachments'
import { ResearchConnectionPopover } from './research-connection'

export function ChatComposerMenu({ attachments, research, webEnabled, onWebChange, disabled, toolsDisabled = disabled }: {
  attachments: ChatAttachments
  research?: DesktopResearch
  webEnabled: boolean
  onWebChange: (enabled: boolean) => void
  disabled: boolean
  toolsDisabled?: boolean
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const openingResearch = useRef(false)
  const [researchOpen, setResearchOpen] = useState(false)

  return <>
    <ChatAttachmentPicker attachments={attachments} disabled={toolsDisabled}>
      {(pick) => <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <InputGroupButton ref={trigger} variant="outline" size="icon-sm" className="composer-menu-trigger"
            aria-label="对话工具" title="附件、联网和调研渠道" disabled={disabled}><Plus aria-hidden="true" /></InputGroupButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" sideOffset={8} collisionPadding={12} onCloseAutoFocus={(event) => {
          if (openingResearch.current) {
            // The research popover takes focus when opened from the menu.
            event.preventDefault()
            openingResearch.current = false
          }
        }}>
          <DropdownMenuGroup>
            <DropdownMenuItem disabled={toolsDisabled} onSelect={pick}><Paperclip aria-hidden="true" />添加图片或 Excel 附件</DropdownMenuItem>
            <DropdownMenuCheckboxItem disabled={toolsDisabled} checked={webEnabled} onCheckedChange={onWebChange} onSelect={(event) => event.preventDefault()}>
              <Globe aria-hidden="true" />联网搜索
            </DropdownMenuCheckboxItem>
            {research && <DropdownMenuItem onSelect={() => {
              openingResearch.current = true
              setResearchOpen(true)
            }}><Telescope aria-hidden="true" />调研渠道</DropdownMenuItem>}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>}
    </ChatAttachmentPicker>
    {research && <ResearchConnectionPopover api={research} open={researchOpen} onOpenChange={setResearchOpen} anchorRef={trigger} />}
  </>
}
