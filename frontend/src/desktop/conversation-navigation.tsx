import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, ChevronRight, CircleAlert, Folder, GripVertical, Pencil, Trash2 } from '@/components/icons'
import type { ChatSnapshot, ConversationSummary } from '../../../desktop/chat-contract'
import { shortTime } from '@/lib/format-time'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem } from '@/components/ui/sidebar'
import type { ConversationActionResult } from './use-conversations'

const TITLE_MAX = 60
const DRAG_THRESHOLD = 5

type RenameState = { id: string; original: string; value: string; error: string | null; busy: boolean }
type PendingOrder = { workspaceId: string; ids: string[] }
type DragState = {
  id: string
  workspaceId: string
  title: string
  pointerX: number
  pointerY: number
  targetIndex: number
  lineY: number
}

function validateTitle(raw: string) {
  const title = raw.replace(/\s+/g, ' ').trim()
  if (!title) throw new Error('名称不能为空。')
  if (Array.from(title).length > TITLE_MAX) throw new Error(`名称不能超过 ${TITLE_MAX} 个字符。`)
  return title
}

function focusElement(root: HTMLElement | null, selector: string) {
  requestAnimationFrame(() => root?.querySelector<HTMLButtonElement>(selector)?.focus())
}

export function ConversationNavigation({ snapshot, disabled, onOpen, onRename, onDelete, onReorder, runningConversationIds = [] }: {
  snapshot: ChatSnapshot
  disabled: boolean
  onOpen: (id: string) => void
  onRename: (id: string, title: string) => Promise<ConversationActionResult>
  onDelete: (id: string) => Promise<ConversationActionResult>
  onReorder: (workspaceId: string, conversationIds: string[]) => Promise<ConversationActionResult>
  runningConversationIds?: string[]
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const renameRef = useRef<RenameState | null>(null)
  const renameComposingRef = useRef(false)
  const suppressClickRef = useRef<string | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const reorderBusyRef = useRef(false)
  const focusAfterDialogRef = useRef<(() => void) | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [rename, setRenameState] = useState<RenameState | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [pendingOrder, setPendingOrder] = useState<PendingOrder | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [managementError, setManagementError] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const activeWorkspaceId = snapshot.current?.workspaceId ?? snapshot.draftWorkspaceId
  const deleteTarget = deleteId ? snapshot.conversations.find((item) => item.id === deleteId) ?? null : null
  const actionBlocked = disabled || Boolean(pendingOrder)

  useEffect(() => () => dragCleanupRef.current?.(), [])

  useEffect(() => {
    if (!rename) return
    const input = renameInputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.setSelectionRange(0, input.value.length)
  }, [rename?.id])

  function setRename(next: RenameState | null) {
    renameRef.current = next
    setRenameState(next)
  }

  function focusRow(id: string) {
    focusElement(rootRef.current, `button[data-conversation-id="${CSS.escape(id)}"]`)
  }

  function focusFolder(workspaceId: string) {
    focusElement(rootRef.current, `[data-workspace-folder="${CSS.escape(workspaceId)}"]`)
  }

  function startRename(conversation: ConversationSummary) {
    if (actionBlocked || renameRef.current) return
    setManagementError(null)
    setRename({ id: conversation.id, original: conversation.title, value: conversation.title, error: null, busy: false })
  }

  function cancelRename() {
    const current = renameRef.current
    if (!current || current.busy) return
    setRename(null)
    focusRow(current.id)
  }

  async function commitRename(restoreFocus: boolean) {
    const current = renameRef.current
    if (!current || current.busy) return
    let title: string
    try {
      title = validateTitle(current.value)
    } catch (error) {
      setRename({ ...current, error: error instanceof Error ? error.message : '名称无效。' })
      requestAnimationFrame(() => {
        renameInputRef.current?.focus()
        renameInputRef.current?.select()
      })
      return
    }
    if (title === current.original) {
      setRename(null)
      if (restoreFocus) focusRow(current.id)
      setAnnouncement('')
      return
    }
    setRename({ ...current, busy: true, error: null })
    const result = await onRename(current.id, title)
    if (renameRef.current?.id !== current.id) return
    if (result.ok) {
      setRename(null)
      setAnnouncement(`已重命名为「${title}」`)
      if (restoreFocus) focusRow(current.id)
    } else {
      setRename({ ...current, busy: false, error: result.error })
      requestAnimationFrame(() => {
        renameInputRef.current?.focus()
        renameInputRef.current?.select()
      })
    }
  }

  function openDelete(conversation: ConversationSummary) {
    if (actionBlocked || runningConversationIds.includes(conversation.id)) return
    setManagementError(null)
    setDeleteError(null)
    setDeleteId(conversation.id)
  }

  function orderedFor(workspaceId: string) {
    const list = snapshot.conversations.filter((item) => item.workspaceId === workspaceId)
    if (pendingOrder?.workspaceId !== workspaceId) return list
    const remaining = new Map(list.map((item) => [item.id, item]))
    const arranged: ConversationSummary[] = []
    for (const id of pendingOrder.ids) {
      const item = remaining.get(id)
      if (!item) continue
      remaining.delete(id)
      arranged.push(item)
    }
    return [...remaining.values(), ...arranged]
  }

  async function applyOrder(workspaceId: string, ids: string[], moved: ConversationSummary) {
    if (reorderBusyRef.current) return
    reorderBusyRef.current = true
    setManagementError(null)
    setPendingOrder({ workspaceId, ids })
    const result = await onReorder(workspaceId, ids)
    reorderBusyRef.current = false
    setPendingOrder(null)
    if (result.ok) setAnnouncement(`已将「${moved.title}」移到第 ${ids.indexOf(moved.id) + 1} 位，共 ${ids.length} 条。`)
    else setManagementError(result.error)
  }

  function moveBy(conversation: ConversationSummary, workspaceId: string, direction: -1 | 1) {
    if (reorderBusyRef.current || actionBlocked) return
    const ids = orderedFor(workspaceId).map((item) => item.id)
    const from = ids.indexOf(conversation.id)
    const to = from + direction
    if (from < 0 || to < 0 || to >= ids.length) return
    const next = [...ids]
    ;[next[from], next[to]] = [next[to], next[from]]
    void applyOrder(workspaceId, next, conversation)
  }

  function handleRowKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, conversation: ConversationSummary, workspaceId: string) {
    if (event.key === 'F2' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault()
      startRename(conversation)
      return
    }
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      moveBy(conversation, workspaceId, event.key === 'ArrowUp' ? -1 : 1)
    }
  }

  function startDragSession(event: ReactPointerEvent<HTMLButtonElement>, conversation: ConversationSummary, workspaceId: string, orderedIds: string[]) {
    if (event.button !== 0 || event.pointerType === 'mouse' && event.buttons !== 1) return
    if (actionBlocked || renameRef.current || reorderBusyRef.current || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const source = event.currentTarget
    const list = source.closest<HTMLElement>('[data-conversation-list]')
    const library = source.closest<HTMLElement>('.desktop-library')
    if (!list || !library) return
    const listElement: HTMLElement = list
    const libraryElement: HTMLElement = library
    const pointerId = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    let lastX = startX
    let lastY = startY
    let started = false
    let latest: DragState | null = null
    let frame = 0
    let cleaned = false
    const others = orderedIds.filter((id) => id !== conversation.id)

    function cleanup() {
      if (cleaned) return
      cleaned = true
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      window.removeEventListener('blur', onCancel)
      window.removeEventListener('keydown', onKeyDown, true)
      if (started) {
        try { source.releasePointerCapture(pointerId) } catch { /* Capture may already be gone. */ }
      }
      document.body.classList.remove('conversation-dragging')
      dragCleanupRef.current = null
      window.setTimeout(() => {
        if (suppressClickRef.current === conversation.id) suppressClickRef.current = null
      }, 0)
    }

    function geometry(clientY: number) {
      const listRect = listElement.getBoundingClientRect()
      const rows = others.flatMap((id) => {
        const element = listElement.querySelector<HTMLElement>(`button[data-conversation-id="${CSS.escape(id)}"]`)
        return element ? [{ id, rect: element.getBoundingClientRect() }] : []
      })
      let targetIndex = rows.length
      for (let index = 0; index < rows.length; index++) {
        if (clientY < rows[index].rect.top + rows[index].rect.height / 2) {
          targetIndex = index
          break
        }
      }
      const boundary = targetIndex < rows.length
        ? rows[targetIndex].rect.top
        : rows.length ? rows[rows.length - 1].rect.bottom + 1 : listRect.top
      return { targetIndex, lineY: boundary - listRect.top }
    }

    function update(clientX: number, clientY: number) {
      lastX = clientX
      lastY = clientY
      const next = { id: conversation.id, workspaceId, title: conversation.title, pointerX: clientX, pointerY: clientY, ...geometry(clientY) }
      latest = next
      setDrag(next)
    }

    function onMove(move: PointerEvent) {
      if (move.pointerId !== pointerId) return
      lastX = move.clientX
      lastY = move.clientY
      if (!started) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < DRAG_THRESHOLD) return
        started = true
        suppressClickRef.current = conversation.id
        try { source.setPointerCapture(pointerId) } catch { /* Window listeners still track the drag. */ }
        document.body.classList.add('conversation-dragging')
      }
      move.preventDefault()
      update(move.clientX, move.clientY)
    }

    function onEnd(end: PointerEvent) {
      if (end.pointerId !== pointerId) return
      cleanup()
      if (!started) return
      if (end.type === 'pointercancel' || !latest) {
        setDrag(null)
        return
      }
      const dropped = latest
      setDrag(null)
      const next = [...others.slice(0, dropped.targetIndex), conversation.id, ...others.slice(dropped.targetIndex)]
      if (next.every((id, index) => id === orderedIds[index])) return
      void applyOrder(workspaceId, next, conversation)
    }

    function onCancel() {
      cleanup()
      if (started) {
        setDrag(null)
        setAnnouncement('已取消拖动。')
      }
    }

    function onKeyDown(key: KeyboardEvent) {
      if (key.key !== 'Escape' || !started) return
      key.preventDefault()
      onCancel()
    }

    function autoScroll() {
      if (started) {
        const rect = libraryElement.getBoundingClientRect()
        const edge = 44
        let moved = false
        if (lastY < rect.top + edge) {
          libraryElement.scrollTop -= Math.max(4, Math.min(18, (rect.top + edge - lastY) / 2))
          moved = true
        } else if (lastY > rect.bottom - edge) {
          libraryElement.scrollTop += Math.max(4, Math.min(18, (lastY - (rect.bottom - edge)) / 2))
          moved = true
        }
        if (moved) update(lastX, lastY)
      }
      frame = requestAnimationFrame(autoScroll)
    }

    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    window.addEventListener('blur', onCancel)
    window.addEventListener('keydown', onKeyDown, true)
    dragCleanupRef.current = cleanup
    frame = requestAnimationFrame(autoScroll)
  }

  const deleteTargetRunning = deleteTarget ? runningConversationIds.includes(deleteTarget.id) : false

  function closeDelete(open: boolean) {
    if (open || deleting) return
    setDeleteId(null)
    setDeleteError(null)
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return
    const target = deleteTarget
    const before = orderedFor(target.workspaceId).map((item) => item.id)
    const removedAt = before.indexOf(target.id)
    const reduced = before.filter((id) => id !== target.id)
    const insertion = removedAt < 0 ? 0 : removedAt
    const focusId = [...reduced.slice(insertion), ...reduced.slice(0, insertion).reverse()]
      .find((id) => snapshot.conversations.some((item) => item.id === id && item.workspaceId === target.workspaceId))
    setDeleting(true)
    setDeleteError(null)
    const result = await onDelete(target.id)
    setDeleting(false)
    if (!result.ok) {
      setDeleteError(result.error)
      return
    }
    focusAfterDialogRef.current = () => {
      if (focusId) focusRow(focusId)
      else focusFolder(target.workspaceId)
    }
    setDeleteId(null)
    setAnnouncement(`已删除「${target.title}」`)
  }

  return <>
    <SidebarGroup className="conversation-navigation" ref={rootRef}>
      <SidebarGroupLabel>工作文件夹</SidebarGroupLabel>
      <SidebarMenu>
        {[...snapshot.workspaces].sort((a, b) => Number(a.isDefault) - Number(b.isDefault)).map((workspace) => {
          const conversations = orderedFor(workspace.id)
          const open = expanded[workspace.id] ?? activeWorkspaceId === workspace.id
          return <SidebarMenuItem key={workspace.id}>
            <Collapsible open={open} onOpenChange={(value) => setExpanded((previous) => ({ ...previous, [workspace.id]: value }))}>
              <CollapsibleTrigger render={<SidebarMenuButton className="conversation-folder" data-workspace-folder={workspace.id} isActive={activeWorkspaceId === workspace.id} title={workspace.path} />}>
                <ChevronRight className={open ? 'folder-chevron folder-open' : 'folder-chevron'} /><Folder /><span>{workspace.name}</span>
                {conversations.length > 0 && <small>{conversations.length}</small>}
              </CollapsibleTrigger>
              <CollapsibleContent>
                {conversations.length ? <SidebarMenuSub data-conversation-list={workspace.id}>
                  {conversations.map((conversation) => {
                    const running = runningConversationIds.includes(conversation.id)
                    const isActive = snapshot.current?.id === conversation.id
                    const editing = rename?.id === conversation.id
                    const isDragging = drag?.id === conversation.id
                    const index = conversations.findIndex((item) => item.id === conversation.id)
                    const blocked = actionBlocked
                    if (editing && rename) return <SidebarMenuSubItem key={conversation.id}>
                      <div className="conversation-rename-form">
                        <Input
                          ref={renameInputRef}
                          className="conversation-rename-input"
                          value={rename.value}
                          readOnly={rename.busy}
                          aria-label="重命名对话"
                          aria-invalid={rename.error ? true : undefined}
                          aria-describedby={rename.error ? `conversation-rename-error-${conversation.id}` : undefined}
                          autoComplete="off"
                          spellCheck={false}
                          onCompositionStart={() => { renameComposingRef.current = true }}
                          onCompositionEnd={() => { renameComposingRef.current = false }}
                          onChange={(event) => {
                            const current = renameRef.current
                            if (!current || current.id !== conversation.id) return
                            setRename({ ...current, value: event.target.value, error: null })
                          }}
                          onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || renameComposingRef.current) return
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              void commitRename(true)
                            } else if (event.key === 'Escape') {
                              event.preventDefault()
                              cancelRename()
                            }
                          }}
                          onBlur={() => { void commitRename(false) }}
                        />
                        {rename.error && <p className="conversation-rename-error" id={`conversation-rename-error-${conversation.id}`} role="alert">{rename.error}</p>}
                      </div>
                    </SidebarMenuSubItem>
                    return <SidebarMenuSubItem key={conversation.id}>
                      <ContextMenu>
                        <ContextMenuTrigger asChild disabled={blocked}>
                          <SidebarMenuSubButton asChild isActive={isActive} className={isDragging ? 'conversation-row-dragging' : undefined} title={conversation.title}>
                            <button
                              type="button"
                              data-conversation-id={conversation.id}
                              disabled={disabled}
                              aria-current={isActive ? 'page' : undefined}
                              onClick={() => {
                                if (suppressClickRef.current === conversation.id) {
                                  suppressClickRef.current = null
                                  return
                                }
                                onOpen(conversation.id)
                              }}
                              onPointerDown={(event) => startDragSession(event, conversation, workspace.id, conversations.map((item) => item.id))}
                              onKeyDown={(event) => handleRowKeyDown(event, conversation, workspace.id)}
                            >
                              <span>{conversation.title}</span>
                              {running && <span className="conversation-running" aria-label="正在执行" role="status" />}
                              <time dateTime={conversation.updatedAt}>{shortTime(conversation.updatedAt)}</time>
                            </button>
                          </SidebarMenuSubButton>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="conversation-menu" collisionPadding={12}>
                          <ContextMenuItem className="conversation-menu-item" disabled={blocked} onSelect={() => startRename(conversation)}>
                            <Pencil aria-hidden="true" /><span>重命名</span><kbd>F2</kbd>
                          </ContextMenuItem>
                          <ContextMenuItem className="conversation-menu-item" disabled={blocked || index <= 0} onSelect={() => moveBy(conversation, workspace.id, -1)}>
                            <ArrowUp aria-hidden="true" /><span>上移一位</span><kbd>Alt + ↑</kbd>
                          </ContextMenuItem>
                          <ContextMenuItem className="conversation-menu-item" disabled={blocked || index >= conversations.length - 1} onSelect={() => moveBy(conversation, workspace.id, 1)}>
                            <ArrowDown aria-hidden="true" /><span>下移一位</span><kbd>Alt + ↓</kbd>
                          </ContextMenuItem>
                          <ContextMenuSeparator className="conversation-menu-separator" />
                          <ContextMenuItem className="conversation-menu-item conversation-menu-danger" disabled={blocked || running} onSelect={() => openDelete(conversation)}>
                            <Trash2 aria-hidden="true" /><span>删除对话</span>
                          </ContextMenuItem>
                          {running && <p className="conversation-menu-note">正在执行，停止后可删除</p>}
                        </ContextMenuContent>
                      </ContextMenu>
                    </SidebarMenuSubItem>
                  })}
                  {drag?.workspaceId === workspace.id && <li className="conversation-drop-indicator" style={{ top: drag.lineY }} aria-hidden="true" />}
                </SidebarMenuSub> : <p className="conversation-empty">还没有对话</p>}
              </CollapsibleContent>
            </Collapsible>
          </SidebarMenuItem>
        })}
      </SidebarMenu>
      {managementError && <div className="conversation-management-error" role="alert">
        <CircleAlert aria-hidden="true" /><span>{managementError}</span>
        <Button type="button" variant="link" size="sm" onClick={() => setManagementError(null)}>知道了</Button>
      </div>}
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    </SidebarGroup>

    {drag && createPortal(<div className="conversation-drag-ghost" aria-hidden="true"
      style={{ left: Math.min(drag.pointerX + 14, window.innerWidth - 250), top: Math.max(8, drag.pointerY - 38) }}>
      <GripVertical aria-hidden="true" /><span>{drag.title}</span>
    </div>, document.body)}

    <Dialog open={Boolean(deleteTarget)} onOpenChange={closeDelete}>
      <DialogContent className="conversation-delete-dialog" showCloseButton={false}
        onCloseAutoFocus={(event) => {
          const restore = focusAfterDialogRef.current
          if (!restore) return
          event.preventDefault()
          focusAfterDialogRef.current = null
          window.setTimeout(restore, 0)
        }}
        onEscapeKeyDown={(event) => { if (deleting) event.preventDefault() }}
      >
        {deleteTarget && <>
          <div className="conversation-delete-icon" aria-hidden="true"><Trash2 /></div>
          <DialogTitle className="conversation-delete-title">删除「{deleteTarget.title}」？</DialogTitle>
          <div className="conversation-delete-meta">{workspaceNameFor(snapshot, deleteTarget.workspaceId)} · {deleteTarget.turnCount} 轮对话</div>
          <DialogDescription className="conversation-delete-copy">对话记录会从这台电脑删除，无法恢复。</DialogDescription>
          <div className="conversation-keep-note"><Folder aria-hidden="true" /><span>工作文件夹、已导入的文件和生成的内容都会保留。</span></div>
          {deleteTarget.hasPausedTask && <p className="conversation-delete-warning" role="note">其中一个未完成的任务也会结束，之后不能继续。</p>}
          {deleteTargetRunning && <p className="conversation-delete-warning" role="note">对话正在执行，停止后可删除。</p>}
          {deleteError && <Alert variant="destructive" className="conversation-delete-error"><CircleAlert aria-hidden="true" /><AlertDescription>{deleteError}</AlertDescription></Alert>}
          <DialogFooter className="conversation-delete-actions">
            <DialogClose asChild>
              <Button type="button" variant="outline" className="conversation-dialog-cancel" disabled={deleting}>取消</Button>
            </DialogClose>
            <Button type="button" variant="destructive" className="conversation-dialog-confirm" disabled={deleting || deleteTargetRunning} onClick={() => void confirmDelete()}>
              {deleting ? '正在删除…' : '删除对话'}
            </Button>
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </>
}

function workspaceNameFor(snapshot: ChatSnapshot, workspaceId: string) {
  return snapshot.workspaces.find((item) => item.id === workspaceId)?.name ?? '工作文件夹'
}
