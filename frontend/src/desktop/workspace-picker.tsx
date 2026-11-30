import { Check, ChevronDown, FolderOpen, FolderPlus, Monitor } from '@/components/icons'
import type { Workspace } from '../../../desktop/chat-contract'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'

export function WorkspacePicker({ workspace, workspaces, disabled, open, onOpenChange, onSelect, onPick, compact = false }: {
  workspace?: Workspace
  workspaces: Workspace[]
  disabled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (id: string) => Promise<boolean>
  onPick: () => Promise<boolean>
  compact?: boolean
}) {
  return <div className="workspace-context">
    {!compact && <>
      <span className="workspace-local"><Monitor aria-hidden="true" />此电脑</span>
      <Separator orientation="vertical" className="h-3" />
    </>}
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild><Button type="button" variant="ghost" size="sm" className="workspace-picker-trigger" disabled={disabled || !workspace} aria-label="选择工作文件夹" title={workspace?.path}>
        <FolderOpen data-icon="inline-start" /><span>{compact && '工作目录 · '}{workspace?.name ?? '正在读取…'}</span><ChevronDown data-icon="inline-end" />
      </Button></PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={12} collisionPadding={12} className="workspace-picker-popover">
        <PopoverHeader><PopoverTitle>新对话的工作文件夹</PopoverTitle><PopoverDescription>发送第一条消息前可以选择，开始后固定。</PopoverDescription></PopoverHeader>
        <div className="workspace-picker-options" aria-label="最近使用的目录">
          {[...workspaces].sort((a, b) => Number(b.id === workspace?.id) - Number(a.id === workspace?.id) || Number(a.isDefault) - Number(b.isDefault)).map((item) => <Button type="button" variant="ghost" key={item.id} className="workspace-picker-option" aria-pressed={workspace?.id === item.id} disabled={disabled || !item.available}
            onClick={async () => { if (await onSelect(item.id)) onOpenChange(false) }}>
            <FolderOpen data-icon="inline-start" />
            <span><strong>{item.name}</strong><small title={item.path}>{item.available ? item.path : '目录不可用'}</small></span>
            {workspace?.id === item.id && <Check data-icon="inline-end" />}
          </Button>)}
        </div>
        <Separator />
        <Button type="button" variant="ghost" size="sm" disabled={disabled} className="workspace-picker-browse" onClick={() => { onOpenChange(false); void onPick() }}>
          <FolderPlus data-icon="inline-start" />选择其他文件夹…
        </Button>
        <p className="workspace-picker-footnote">只设置这个新对话，不影响已有对话。</p>
      </PopoverContent>
    </Popover>
    {!compact && <span className="workspace-picker-path" title={workspace?.path}>{workspace?.isDefault ? '应用默认位置' : workspace?.path}</span>}
  </div>
}
