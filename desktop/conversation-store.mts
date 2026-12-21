import { randomUUID } from 'node:crypto'
import { access, link, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, join, normalize, resolve } from 'node:path'
import { z } from 'zod'
import type { ChatSnapshot, Conversation, ConversationSummary, Workspace } from './chat-contract.js'
import type { Turn } from './protocol.js'
import { contextReferenceSchema } from './context-contract.js'

const uuid = z.uuid()
const workspaceSchema = z.object({ id: z.string(), name: z.string(), path: z.string(), isDefault: z.boolean() })
const summarySchema = z.object({
  id: uuid, workspaceId: z.string(), title: z.string(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), turnCount: z.int().nonnegative(),
})
const turnSchema = z.custom<Turn>((value) => {
  const turn = value as Turn | null
  return !!turn && typeof turn.question === 'string' && typeof turn.answer === 'string' && Array.isArray(turn.tools)
})
const resourcesSchema = z.object({
  workbookIds: z.array(z.uuid()).max(128), attachmentIds: z.array(z.uuid()).max(128), references: z.array(contextReferenceSchema).max(64),
})
const conversationSchema = summarySchema.extend({ sessionId: z.string().optional(), sessionPolicy: z.string().optional(), resources: resourcesSchema.optional(), turns: z.array(turnSchema) })
const indexSchema = z.object({
  version: z.literal(1), workspaces: z.array(workspaceSchema).min(1), conversations: z.array(summarySchema),
  draftWorkspaceId: z.string(), currentId: uuid.optional(),
})
type Index = z.infer<typeof indexSchema>
type SavedWorkspace = z.infer<typeof workspaceSchema>

function missing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' }
function samePath(left: string, right: string) {
  const canonical = (path: string) => process.platform === 'win32' ? normalize(path).toLowerCase() : normalize(path)
  return canonical(left) === canonical(right)
}
async function writeJSON(path: string, value: unknown) {
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, JSON.stringify(value), 'utf8')
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }).catch(() => undefined) }
}

export async function requireWorkspace(path: string) {
  try {
    if (!(await stat(path)).isDirectory()) throw new Error('not a directory')
    await access(path, constants.R_OK | constants.W_OK)
  } catch { throw new Error('工作文件夹不存在或不可读写。请恢复原路径后重试，或新建对话选择其他目录。') }
}

/** The application owns session metadata; an established session never accepts a new cwd. */
export class ConversationStore {
  private readonly directory: string
  private readonly indexFile: string
  private readonly defaultWorkspace: SavedWorkspace
  private index?: Index
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly profile: string) {
    this.directory = join(profile, 'chat-sessions')
    this.indexFile = join(profile, 'chat-state.json')
    this.defaultWorkspace = { id: 'default', name: '默认工作目录', path: join(profile, 'workspace'), isDefault: true }
  }

  private async initialize() {
    if (this.index) return this.index
    await mkdir(this.directory, { recursive: true })
    await mkdir(this.defaultWorkspace.path, { recursive: true })
    try {
      const state = indexSchema.parse(JSON.parse(await readFile(this.indexFile, 'utf8')))
      if (!state.workspaces.some((item) => item.id === state.draftWorkspaceId)) throw new Error('invalid workspace')
      this.index = state
    } catch (error) {
      if (!missing(error)) throw new Error('无法读取本机对话索引，请保留应用数据并重试。')
      this.index = await this.migrate()
    }
    return this.index
  }

  private async migrate(): Promise<Index> {
    const index: Index = { version: 1, workspaces: [this.defaultWorkspace], conversations: [], draftWorkspaceId: 'default' }
    const sources = [{ path: join(this.profile, 'conversation.json'), current: true }]
    try {
      for (const file of await readdir(join(this.profile, 'conversations'))) {
        if (uuid.safeParse(file.replace(/\.json$/, '')).success && file.endsWith('.json')) sources.push({ path: join(this.profile, 'conversations', file), current: false })
      }
    } catch (error) { if (!missing(error)) throw error }
    for (const source of sources) {
      let content: string
      try { content = await readFile(source.path, 'utf8') } catch (error) { if (missing(error)) continue; throw error }
      const legacy = z.object({ sessionId: z.string().optional(), turns: z.array(turnSchema) }).parse(JSON.parse(content))
      if (!legacy.turns.length) continue
      const time = (await stat(source.path)).mtime.toISOString()
      const conversation: Conversation = {
        id: randomUUID(), workspaceId: 'default', title: Array.from(legacy.turns[0].question).slice(0, 32).join(''),
        createdAt: time, updatedAt: time, turnCount: legacy.turns.length, ...legacy,
      }
      await writeJSON(this.path(conversation.id), conversation)
      index.conversations.push(this.summary(conversation))
      if (source.current) index.currentId = conversation.id
    }
    // Legacy files remain untouched. The new index is published after every migrated body exists.
    await writeJSON(this.indexFile, index)
    return index
  }

  private path(id: string) { return join(this.directory, uuid.parse(id) + '.json') }
  private summary({ turns: _turns, sessionId: _sessionId, sessionPolicy: _policy, resources: _resources, ...summary }: Conversation): ConversationSummary { return summary }
  private async read(id: string): Promise<Conversation> {
    const conversation = conversationSchema.parse(JSON.parse(await readFile(this.path(id), 'utf8')))
    if (conversation.id !== id) throw new Error('对话记录不匹配。')
    for (const turn of conversation.turns) {
      if (turn.task?.state === 'cancelling') {
        turn.task = { id: turn.task.id, state: 'cancelled' }
        turn.error = '已停止回复。'
        delete turn.researchCheckpoint
      }
      if (turn.task && (turn.task.state === 'running' || turn.task.state === 'pausing')) {
        const resumable = !!turn.researchCheckpoint?.jobs.length
        turn.task = { ...turn.task, state: resumable ? 'paused' : 'failed', canPause: false }
        if (resumable) { turn.finished = true; delete turn.error }
      }
      if (!turn.finished && !turn.error) turn.error = '上次回复尚未完成，可以重新提问。'
      for (const message of turn.steering ?? []) if (message.status === 'queued') {
        message.status = 'failed'
        message.error = '上次运行已结束，消息未确认接入，请重新发送。'
      }
      for (const call of turn.tools) if (call.result === undefined) { call.ok = false; call.result = { error: '调用已中断。' } }
    }
    return conversation
  }
  private transaction<T>(operation: (index: Index) => Promise<T>): Promise<T> {
    const task = this.queue.then(async () => operation(await this.initialize()))
    this.queue = task.catch(() => undefined)
    return task
  }

  async snapshot(): Promise<ChatSnapshot> {
    return this.transaction(async (index) => {
      const workspaces = await Promise.all(index.workspaces.map(async (item) => ({
        ...item, available: await stat(item.path).then((info) => info.isDirectory(), () => false),
      })))
      return {
        workspaces, draftWorkspaceId: index.draftWorkspaceId,
        conversations: [...index.conversations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        current: index.currentId ? await this.read(index.currentId) : undefined,
      }
    })
  }

  async newConversation() {
    await this.transaction(async (index) => {
      if (index.currentId) index.draftWorkspaceId = index.conversations.find((item) => item.id === index.currentId)!.workspaceId
      index.currentId = undefined
      await writeJSON(this.indexFile, index)
    })
    return this.snapshot()
  }

  async open(id: string) {
    await this.transaction(async (index) => {
      if (!index.conversations.some((item) => item.id === id)) throw new Error('找不到这段对话。')
      await this.read(id)
      index.currentId = id
      await writeJSON(this.indexFile, index)
    })
    return this.snapshot()
  }

  async selectWorkspace(id: string) {
    await this.transaction(async (index) => {
      if (index.currentId) throw new Error('对话开始后不能更改工作目录，请新建对话。')
      const workspace = index.workspaces.find((item) => item.id === id)
      if (!workspace) throw new Error('找不到这个工作文件夹。')
      await requireWorkspace(workspace.path)
      index.draftWorkspaceId = id
      await writeJSON(this.indexFile, index)
    })
    return this.snapshot()
  }

  async addWorkspace(path: string) {
    await this.transaction(async (index) => {
      if (index.currentId) throw new Error('对话开始后不能更改工作目录，请新建对话。')
      const directory = await realpath(resolve(path)).catch(() => { throw new Error('找不到这个工作文件夹。') })
      await requireWorkspace(directory)
      let workspace = index.workspaces.find((item) => samePath(item.path, directory))
      if (!workspace) {
        workspace = { id: randomUUID(), name: basename(directory) || directory, path: directory, isDefault: false }
        index.workspaces.push(workspace)
      }
      index.draftWorkspaceId = workspace.id
      await writeJSON(this.indexFile, index)
    })
    return this.snapshot()
  }

  async get(id: string): Promise<{ conversation: Conversation; workspace: Workspace }> {
    return this.transaction(async (index) => {
      const conversation = await this.read(id)
      const workspace = index.workspaces.find((item) => item.id === conversation.workspaceId)
      if (!workspace) throw new Error('找不到这段对话的工作文件夹。')
      await requireWorkspace(workspace.path)
      return { conversation, workspace: { ...workspace, available: true } }
    })
  }

  async beginIndependent(message: string, workspaceId = 'default', conversationId: string = randomUUID()): Promise<{ conversation: Conversation; workspace: Workspace }> {
    return this.transaction(async (index) => {
      const existingIndex = index.conversations.find((item) => item.id === conversationId)
      if (existingIndex) {
        try {
          const conversation = await this.read(conversationId)
          const workspace = index.workspaces.find((item) => item.id === conversation.workspaceId)
          if (!workspace) throw new Error('找不到这段对话的工作文件夹。')
          await requireWorkspace(workspace.path)
          return { conversation, workspace: { ...workspace, available: true } }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          index.conversations = index.conversations.filter((item) => item.id !== conversationId)
          if (index.currentId === conversationId) index.currentId = undefined
        }
      }
      const workspace = index.workspaces.find((item) => item.id === workspaceId)
      if (!workspace) throw new Error('找不到任务绑定的工作文件夹。')
      await requireWorkspace(workspace.path)
      const now = new Date().toISOString()
      const conversation: Conversation = {
        id: conversationId, workspaceId: workspace.id, title: Array.from(message.replace(/\s+/g, ' ')).slice(0, 32).join(''),
        createdAt: now, updatedAt: now, turnCount: 0, turns: [],
      }
      await writeJSON(this.path(conversation.id), conversation)
      index.conversations.push(this.summary(conversation))
      await writeJSON(this.indexFile, index)
      return { conversation, workspace: { ...workspace, available: true } }
    })
  }

  async begin(message: string): Promise<{ conversation: Conversation; workspace: Workspace }> {
    return this.transaction(async (index) => {
      const existing = index.currentId ? await this.read(index.currentId) : undefined
      const workspace = index.workspaces.find((item) => item.id === (existing?.workspaceId ?? index.draftWorkspaceId))!
      await requireWorkspace(workspace.path)
      if (existing) return { conversation: existing, workspace: { ...workspace, available: true } }
      const now = new Date().toISOString()
      const conversation: Conversation = {
        id: randomUUID(), workspaceId: workspace.id, title: Array.from(message.replace(/\s+/g, ' ')).slice(0, 32).join(''),
        createdAt: now, updatedAt: now, turnCount: 0, turns: [],
      }
      await writeJSON(this.path(conversation.id), conversation)
      index.currentId = conversation.id
      index.conversations.push(this.summary(conversation))
      await writeJSON(this.indexFile, index)
      return { conversation, workspace: { ...workspace, available: true } }
    })
  }

  /** Recover published output metadata under the same lock as sends, preserving the original history. */
  async recoverArtifacts(recover: (conversation: Conversation, workspace: Workspace) => Promise<boolean>) {
    await this.transaction(async (index) => {
      if (!index.currentId) return
      const path = this.path(index.currentId)
      const original = await readFile(path, 'utf8')
      const conversation = await this.read(index.currentId)
      const workspace = index.workspaces.find((item) => item.id === conversation.workspaceId)
      if (!workspace || !await stat(workspace.path).then((info) => info.isDirectory(), () => false)) return
      if (!await recover(conversation, { ...workspace, available: true })) return
      const recovered = conversationSchema.parse(conversation)
      const backups = join(this.directory, 'backups')
      await mkdir(backups, { recursive: true })
      const backup = join(backups, conversation.id + '.before-artifact-recovery.json')
      const temporary = backup + '.' + randomUUID() + '.tmp'
      try {
        await writeFile(temporary, original, { encoding: 'utf8', flag: 'wx' })
        try { await link(temporary, backup) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          // Older interrupted versions may have left a partial backup. Preserve the live history
          // until there is a complete, matching first copy rather than trusting its filename.
          const existing = conversationSchema.parse(JSON.parse(await readFile(backup, 'utf8')))
          if (existing.id !== conversation.id || existing.workspaceId !== conversation.workspaceId) throw new Error('旧产物恢复备份与当前对话不匹配。')
        }
      } finally { await rm(temporary, { force: true }) }
      // Output metadata does not change turn contents, timestamps or conversation ordering.
      await writeJSON(path, recovered)
    })
  }

  async save(conversation: Conversation) {
    await this.transaction(async (index) => {
      const previous = index.conversations.find((item) => item.id === conversation.id)
      if (!previous || previous.workspaceId !== conversation.workspaceId) throw new Error('对话的工作目录不能更改。')
      conversation.updatedAt = new Date().toISOString()
      conversation.turnCount = conversation.turns.length
      await writeJSON(this.path(conversation.id), conversation)
      Object.assign(previous, this.summary(conversation))
      await writeJSON(this.indexFile, index)
    })
  }
}
