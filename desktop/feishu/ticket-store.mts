import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type FeishuTicket = {
  id: string
  threadId: string
  chatId: string
  rootMessageId: string
  conversationId: string
  goal: string
  category: string
  confidence: number
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'paused' | 'cancelled'
  createdAt: string
  updatedAt: string
  error?: string
}

async function writeJSON(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(temporary, JSON.stringify(value), 'utf8')
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }).catch(() => undefined) }
}

export class FeishuTicketStore {
  private tickets = new Map<string, FeishuTicket>()
  private loaded = false
  private queue: Promise<unknown> = Promise.resolve()
  constructor(private readonly file: string) {}

  private transaction<T>(operation: () => Promise<T>) {
    const result = this.queue.then(operation)
    this.queue = result.catch(() => undefined)
    return result
  }

  private async load() {
    if (this.loaded) return
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'))
      if (Array.isArray(parsed)) for (const ticket of parsed) if (ticket && typeof ticket.id === 'string') this.tickets.set(ticket.id, ticket)
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    this.loaded = true
  }

  async findByThread(threadId: string) {
    return this.transaction(async () => {
      await this.load()
      return [...this.tickets.values()].find((ticket) => ticket.threadId === threadId)
    })
  }

  async create(input: Omit<FeishuTicket, 'id' | 'createdAt' | 'updatedAt' | 'state'>) {
    return this.transaction(async () => {
      await this.load()
      const now = new Date().toISOString()
      const ticket: FeishuTicket = { ...input, id: randomUUID(), state: 'queued', createdAt: now, updatedAt: now }
      this.tickets.set(ticket.id, ticket)
      await writeJSON(this.file, [...this.tickets.values()])
      return ticket
    })
  }

  async update(id: string, patch: Partial<Pick<FeishuTicket, 'state' | 'error'>>) {
    return this.transaction(async () => {
      await this.load()
      const ticket = this.tickets.get(id)
      if (!ticket) return undefined
      Object.assign(ticket, patch, { updatedAt: new Date().toISOString() })
      await writeJSON(this.file, [...this.tickets.values()])
      return ticket
    })
  }
}
