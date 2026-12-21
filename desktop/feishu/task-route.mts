import type { ChatTaskTarget, FeishuOrigin } from '../protocol.js'
import type { FeishuInbound } from './inbound.mjs'
import type { FeishuThreadStore } from './thread-store.mjs'

export const taskScope = (inbound: FeishuInbound) => inbound.rootMessageId ?? inbound.threadId ?? (inbound.chatType === 'group' ? undefined : `chat:${inbound.chatId}`)
export const taskThreadKey = (inbound: FeishuInbound) => taskScope(inbound) ?? inbound.messageId

type TrackedTask = FeishuOrigin & { runId: string; conversationId?: string }
type Route<T> = { ambiguous: true } | { ambiguous?: false; active?: T; target?: ChatTaskTarget }

/** Resolve affinity from the channel, then use the worker's authoritative run or checkpoint. */
export async function routeTask<T extends TrackedTask>(inbound: FeishuInbound, mode: 'topic' | 'control' | 'progress', active: T[],
  store?: FeishuThreadStore, lookup?: (conversationId: string) => Promise<ChatTaskTarget | undefined>): Promise<Route<T>> {
  const threadId = taskScope(inbound)
  const local = active.filter(run => run.chatId === inbound.chatId && (threadId ? run.threadId === threadId : mode !== 'topic'))
  if (local.length > 1) return { ambiguous: true }
  const current = local[0]
  if (threadId) {
    const session = await store?.get(threadId)
    const targetId = current?.conversationId ?? (session?.chatId === inbound.chatId ? session.conversationId : undefined)
    return { active: current, target: targetId ? await lookup?.(targetId) : undefined }
  }
  if (mode === 'topic') return {}

  const sessions = await store?.list(inbound.chatId) ?? []
  const candidates = sessions.filter(session => session.conversationId !== current?.conversationId)
  if (candidates.length > 20) return { ambiguous: true }
  const lookedUp = await Promise.all(candidates.map(session => lookup?.(session.conversationId)))
  const available = lookedUp.filter((task): task is ChatTaskTarget => !!task)
  const controllable = available.filter(task => task.state === 'running' || task.state === 'paused' || task.state === 'pausing' || task.state === 'cancelling')
  if (current) {
    if (controllable.length) return { ambiguous: true }
    return { active: current, target: current.conversationId ? await lookup?.(current.conversationId) : undefined }
  }
  const choices = controllable.length || mode !== 'progress' ? controllable : available
  return choices.length > 1 ? { ambiguous: true } : { target: choices[0] }
}
