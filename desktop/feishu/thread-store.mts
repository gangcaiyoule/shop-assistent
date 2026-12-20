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
  private loaded = false
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string) {}

  private async load() {
    if (this.loaded) return
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'))
      if (Array.isArray(parsed)) for (const item of parsed) {
        if (item && typeof item.threadId === 'string' && typeof item.conversationId === 'string') this.sessions.set(item.threadId, item)
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    this.loaded = true
  }

  private transaction<T>(operation: () => Promise<T>) {
    const result = this.queue.then(operation)
    this.queue = result.catch(() => undefined)
    return result
  }

  async get(threadId: string) { return this.transaction(async () => { await this.load(); return this.sessions.get(threadId) }) }

  async upsert(session: FeishuThreadSession) {
    return this.transaction(async () => {
      await this.load()
      this.sessions.set(session.threadId, session)
      await writeJSON(this.file, [...this.sessions.values()])
      return session
    })
  }
}
