import { lazy, Suspense, useState } from 'react'
import { ArrowRight, LoaderCircle, Telescope } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import type { ChatMessage } from '@/lib/conversation'
import { isWorkflowCall } from './workflow-model'

const WorkflowCanvas = lazy(() => import('./workflow-canvas'))

export function WorkflowEntry({ message, question, onOpenResearch }: {
  message: ChatMessage
  question?: string
  onOpenResearch?: (refId: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const calls = message.tools?.filter(isWorkflowCall) ?? []
  if (!calls.length) return null
  const active = message.pending && calls.some(call => call.result === undefined && call.ok !== false)
  return <Sheet open={open} onOpenChange={setOpen}>
    <SheetTrigger asChild>
      <Button type="button" variant="outline" className="workflow-entry mt-3 h-auto w-full justify-between gap-3 py-3 text-left">
        <span className="flex min-w-0 items-center gap-3"><Telescope data-icon="inline-start" />
          <span className="flex min-w-0 flex-col gap-1"><span>查看调研流程</span>
            <span className="truncate text-xs font-normal text-muted-foreground">{active ? '正在查阅资料' : message.pending ? '正在整理结果' : '查看本轮资料与调用关系'} · {calls.length} 次操作</span>
          </span>
        </span><ArrowRight data-icon="inline-end" />
      </Button>
    </SheetTrigger>
    <SheetContent className="workflow-sheet inset-0 h-dvh w-full max-w-none gap-0 p-0 sm:max-w-none" showCloseButton>
      <SheetHeader className="shrink-0 border-b pr-14">
        <SheetTitle>调研过程</SheetTitle>
        <SheetDescription>按渠道查看实际操作与来源资料，分支表示资料关系，不表示并发。</SheetDescription>
      </SheetHeader>
      <Suspense fallback={<div className="flex flex-1 items-center justify-center gap-2" role="status"><LoaderCircle className="animate-spin motion-reduce:animate-none" />正在加载流程图…</div>}>
        {open && <WorkflowCanvas calls={calls} pending={!!message.pending} question={question} onOpenResearch={onOpenResearch} />}
      </Suspense>
    </SheetContent>
  </Sheet>
}
