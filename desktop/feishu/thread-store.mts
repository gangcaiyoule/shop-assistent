import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'

export type FeishuThreadSession = {
  threadId: string
  chatId: string
  rootMessageId: string
  conversationId: string
  workspaceId?: string
  lastMessageId: string
  lastActivityAt: string
}

async function writeJSON(path: string, value: unknown) {
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(temporary, JSON.stringify(value), 'utf8')
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }).catch(() => undefined) }
}

export class FeishuThreadStore {
  private sessions = new Map<string, FeishuThreadSession>()
  private controlEvents = new Set<string>()
  private loaded = false
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string) {}

  private async load() {
    if (this.loaded) return
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'))
      const sessions = Array.isArray(parsed) ? parsed : parsed?.sessions
      if (Array.isArray(sessions)) for (const item of sessions) {
        if (item && typeof item.threadId === 'string' && typeof item.conversationId === 'string') this.sessions.set(item.threadId, item)
      }
      if (Array.isArray(parsed?.controlEvents)) this.controlEvents = new Set(parsed.controlEvents.filter((id: unknown) => typeof id === 'string'))
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    this.loaded = true
  }

  private transaction<T>(operation: () => Promise<T>) {
    const result = this.queue.then(operation)
    this.queue = result.catch(() => undefined)
    return result
  }

  async get(threadId: string) { return this.transaction(async () => { await this.load(); return this.sessions.get(threadId) }) }

  async list(chatId: string) {
    return this.transaction(async () => {
      await this.load()
      return [...this.sessions.values()].filter(session => session.chatId === chatId)
        .sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt))
    })
  }

  async hasControlReceipt(messageId: string) {
    return this.transaction(async () => { await this.load(); return this.controlEvents.has(messageId) })
  }

  async claimControl(messageId: string) {
    return this.transaction(async () => {
      await this.load()
      if (this.controlEvents.has(messageId)) return false
      const next = new Set([...this.controlEvents, messageId].slice(-2048))
      await writeJSON(this.file, { sessions: [...this.sessions.values()], controlEvents: [...next] })
      this.controlEvents = next
      return true
    })
  }

  async upsert(session: FeishuThreadSession) {
    return this.transaction(async () => {
      await this.load()
      const next = new Map(this.sessions).set(session.threadId, session)
      await writeJSON(this.file, { sessions: [...next.values()], controlEvents: [...this.controlEvents] })
      this.sessions = next
      return session
    })
  }
}
