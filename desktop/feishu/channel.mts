import { randomUUID } from 'node:crypto'
import type { TaskDefinition, TaskNotification } from '../task-contract.js'
import type { FeishuConnectionState, FeishuPendingRequest, FeishuSaveInput, FeishuStatus } from './contract.js'
import { FeishuConfigStore, appIdPattern, defaultFeishuConfig, openIdPattern, type StoredFeishuConfig } from './config.mjs'
import { parseInbound, type FeishuInbound } from './inbound.mjs'
import { helpText, parseCommand, resolveTask, taskListText } from './commands.mjs'
import { answerCard, chunkText, errorText, taskCard, taskHeaderCard, taskText } from './format.mjs'
import { splitPictureParts, type PicturePart } from '../picture-parts.js'
import type { FeishuTransport, FeishuTransportHooks } from './transport.mjs'
import { FeishuThreadStore } from './thread-store.mjs'
import type { FeishuEvaluationInput, FeishuTaskDecision } from './evaluator.mjs'
import { FeishuTicketStore } from './ticket-store.mjs'

export type FeishuNotifyResult = { delivered: boolean; skipped?: boolean; error?: string }

export type FeishuChannelOptions = {
  store: FeishuConfigStore
  threadStore?: FeishuThreadStore
  ticketStore?: FeishuTicketStore
  evaluateTask?: (input: FeishuEvaluationInput) => Promise<FeishuTaskDecision>
  createTransport: (config: { appId: string; appSecret: string }, hooks: FeishuTransportHooks) => FeishuTransport
  /** Runs the Feishu question through the same chat pipeline as the desktop composer. */
  runChat: (runId: string, text: string, conversationId?: string, feishuContext?: string) => Promise<void>
  cancelRun?: (runId: string) => Promise<void>
  listTasks: () => Promise<TaskDefinition[]>
  runTaskNow: (taskId: string) => Promise<unknown>
  cancelTask: (taskId: string) => Promise<void>
  /** Renders an `html-preview` diagram to PNG; injected by the Electron main process. */
  renderPicture?: (html: string) => Promise<Buffer>
  onStatus?: (status: FeishuStatus) => void
  now?: () => Date
  logger?: (message: string, error?: unknown) => void
}

const maxQuestion = 1000

type FeishuTarget = { messageId: string; replyInThread?: boolean } | { chatId: string }

function targetFor(inbound: FeishuInbound): FeishuTarget {
  return { messageId: inbound.messageId, replyInThread: inbound.chatType === 'group' }
}

/** A stalled render or upload must never swallow the rest of the answer. */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

const stateNames: Record<FeishuConnectionState, string> = {
  disabled: '已停用', unconfigured: '未配置', connecting: '正在连接', connected: '已连接', reconnecting: '正在重连', failed: '连接失败',
}

export class FeishuChannel {
  private config: StoredFeishuConfig = defaultFeishuConfig()
  private state: FeishuConnectionState = 'unconfigured'
  private lastError?: string
  private transport?: FeishuTransport
  private disposed = false
  private readonly pending = new Map<string, FeishuPendingRequest>()
  private readonly seen = new Set<string>()
  private readonly seenOrder: string[] = []
  private readonly answers = new Map<string, { finalText: string; artifacts: string[] }>()
  private readonly running = new Map<string, { runId: string; chatId: string }>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly recentMessages = new Map<string, string[]>()

  constructor(private readonly options: FeishuChannelOptions) {}

  async initialize(): Promise<void> {
    this.config = await this.options.store.read()
    if (!this.config.enabled) {
      this.setState(this.config.appId ? 'disabled' : 'unconfigured')
      return
    }
    if (!this.config.appId || !this.secret()) {
      this.setState('unconfigured', '飞书配置不完整，请重新填写 App ID 和 App Secret。')
      return
    }
    await this.connect()
  }

  status(): FeishuStatus {
    return {
      state: this.state,
      enabled: this.config.enabled,
      appId: this.config.appId,
      secretSet: Boolean(this.secret()),
      workspaceId: this.config.workspaceId,
      allowedOpenIds: [...this.config.allowedOpenIds],
      pending: [...this.pending.values()],
      lastError: this.lastError,
    }
  }

  async save(input: FeishuSaveInput): Promise<FeishuStatus> {
    const appId = input.appId.trim()
    if (appId && !appIdPattern.test(appId)) throw new Error('App ID 格式应为 cli_ 加 16 位十六进制字符。')
    const secretInput = (input.secret ?? '').trim()
    if (secretInput && (secretInput.length > 256 || /[\r\n\u0000]/.test(secretInput))) throw new Error('App Secret 格式不正确。')
    const allowed = (input.allowedOpenIds ?? this.config.allowedOpenIds).map((value) => value.trim()).filter(Boolean)
    for (const openId of allowed) if (!openIdPattern.test(openId)) throw new Error(`open_id 格式不正确：${openId}`)
    if (input.enabled && (!appId || !(secretInput || this.secret()))) throw new Error('启用飞书接入前，请先填写 App ID 和 App Secret。')
    const next: StoredFeishuConfig = {
      ...this.config,
      enabled: input.enabled,
      appId,
      workspaceId: input.workspaceId?.trim() || undefined,
      allowedOpenIds: allowed,
      updatedAt: new Date().toISOString(),
    }
    if (secretInput) Object.assign(next, this.options.store.encode(secretInput))
    await this.options.store.write(next)
    this.config = next
    await this.disconnect()
    if (next.enabled) await this.connect()
    else this.setState(appId ? 'disabled' : 'unconfigured')
    return this.status()
  }

  async approve(openId: string): Promise<FeishuStatus> {
    const value = openId.trim()
    if (!openIdPattern.test(value)) throw new Error('open_id 格式不正确。')
    if (!this.config.allowedOpenIds.includes(value)) this.config.allowedOpenIds = [...this.config.allowedOpenIds, value]
    this.config.updatedAt = new Date().toISOString()
    await this.options.store.write(this.config)
    const request = this.pending.get(value)
    this.pending.delete(value)
    this.publish()
    if (request) void this.sendTextToChat(request.chatId, '授权成功，现在可以直接发消息给我了。').catch((error) => this.options.logger?.('飞书授权回复失败', error))
    return this.status()
  }

  async dismiss(openId: string): Promise<FeishuStatus> {
    const value = openId.trim()
    if (!this.pending.delete(value)) throw new Error('这个请求已经处理过了。')
    this.publish()
    return this.status()
  }

  /** Called from the main process for every message frame; must return well inside 3 seconds. */
  handleEvent(event: unknown): void {
    if (!this.transport || this.disposed) return
    const inbound = parseInbound(event, this.options.now)
    if (!inbound) return
    if (inbound.chatType === 'group' && inbound.mentionedOpenIds) {
      const botOpenId = this.transport.botOpenId
      if (!botOpenId || !inbound.mentionedOpenIds.includes(botOpenId)) return
    }
    if (!this.remember(inbound.messageId)) return
    this.rememberContext(inbound)
    void this.dispatch(inbound).catch((error) => this.options.logger?.('飞书消息处理失败', error))
  }

  handleWorkerReply(reply: unknown): void {
    const value = reply as { runId?: unknown; event?: unknown }
    if (typeof value?.runId !== 'string' || typeof value.event !== 'object' || value.event === null) return
    const entry = this.answers.get(value.runId)
    if (!entry) return
    const event = value.event as { type?: string; text?: unknown; artifact?: { name?: unknown } }
    if (event.type === 'assistant_final' && typeof event.text === 'string') entry.finalText = event.text
    else if (event.type === 'artifact_ready' && typeof event.artifact?.name === 'string' && !entry.artifacts.includes(event.artifact.name)) {
      entry.artifacts.push(event.artifact.name)
    }
  }

  async notifyTask(input: TaskNotification): Promise<FeishuNotifyResult> {
    if (!this.config.enabled || !this.transport) return { delivered: false, skipped: true }
    const chatId = this.config.notifyChatId
    if (!chatId) return { delivered: false, skipped: true, error: '还没有可以通知的飞书会话，先在飞书里发一条消息。' }
    const parts = splitPictureParts(input.output || input.error || input.body || '')
    if (parts.some((part) => part.kind === 'picture')) {
      try {
        await this.transport.send(chatId, { kind: 'card', card: taskHeaderCard(input) })
        await this.sendParts({ chatId }, parts)
        return { delivered: true }
      } catch (error) {
        this.options.logger?.('飞书任务图解发送失败，改发文本', error)
      }
    }
    try {
      await this.transport.send(chatId, { kind: 'card', card: taskCard(input) })
      return { delivered: true }
    } catch {
      try {
        await this.transport.send(chatId, { kind: 'text', text: taskText(input) })
        return { delivered: true }
      } catch (error) {
        return { delivered: false, error: errorText(error) }
      }
    }
  }

  async shutdown(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.disconnect()
    this.state = 'disabled'
    this.publish()
  }

  private secret(): string {
    return this.options.store.secret(this.config)
  }

  private async connect(): Promise<void> {
    if (this.disposed) return
    const secret = this.secret()
    if (!this.config.appId || !secret) {
      this.setState('unconfigured', '缺少 App ID 或 App Secret。')
      return
    }
    this.setState('connecting')
    const timer = setTimeout(() => {
      if (this.state !== 'connecting') return
      void this.disconnect()
      this.setState('failed', '连接飞书超时，请检查网络或应用配置。')
    }, 15_000)
    try {
      this.transport = this.options.createTransport({ appId: this.config.appId, appSecret: secret }, {
        onEvent: (event) => this.handleEvent(event),
        onBotIdentityError: (error) => this.options.logger?.('获取飞书机器人身份失败', error),
        onState: (state, error) => {
          if (state === 'connected') this.setState('connected')
          else if (state === 'reconnecting') this.setState('reconnecting')
          else this.setState('failed', error || '飞书长连接已断开。')
        },
      })
      await this.transport.start()
    } catch (error) {
      this.transport = undefined
      this.setState('failed', errorText(error))
    } finally {
      clearTimeout(timer)
    }
  }

  private async disconnect(): Promise<void> {
    const transport = this.transport
    this.transport = undefined
    if (!transport) return
    try { await transport.close() } catch { /* A closed socket is already disconnected. */ }
  }

  private setState(state: FeishuConnectionState, error?: string): void {
    this.state = state
    this.lastError = error
    this.publish()
  }

  private publish(): void {
    this.options.onStatus?.(this.status())
  }

  private async dispatch(inbound: FeishuInbound): Promise<void> {
    if (!this.transport) return
    const chatAuthorized = inbound.chatType === 'group' && this.config.notifyChatId === inbound.chatId
    if (!this.config.allowedOpenIds.includes(inbound.openId) && !chatAuthorized) {
      await this.requestPairing(inbound)
      return
    }
    if (this.config.notifyChatId !== inbound.chatId) {
      this.config.notifyChatId = inbound.chatId
      await this.options.store.write(this.config).catch((error) => this.options.logger?.('保存飞书通知会话失败', error))
    }
    const text = inbound.text.slice(0, maxQuestion)
    try {
      const command = parseCommand(text)
      if (command.kind === 'help') { await this.replyLong(inbound.messageId, helpText(), inbound.chatType === 'group'); return }
      if (command.kind === 'status') { await this.replyLong(inbound.messageId, this.statusText(), inbound.chatType === 'group'); return }
      if (command.kind === 'tasks') {
        const tasks = await this.options.listTasks()
        await this.replyLong(inbound.messageId, taskListText(tasks, this.options.now?.() ?? new Date()), inbound.chatType === 'group')
        return
      }
      if (command.kind === 'run') { await this.runTask(inbound, command.ref); return }
      if (command.kind === 'stop') { await this.stopTask(inbound, command.ref); return }
      if (inbound.chatType === 'group' && (inbound.mentionedOpenIds || await this.hasThreadSession(inbound))) {
        this.enqueue({ ...inbound, text })
        return
      }
      if (inbound.chatType === 'group') {
        const decision = this.options.evaluateTask
          ? await this.options.evaluateTask({ message: text, chatType: inbound.chatType, context: this.recentMessages.get(inbound.chatId) ?? [] })
          : { action: 'ignore', reason: '未配置任务评估器' } as const
        if (decision.action === 'ignore') return
        if (decision.action === 'ask') { await this.replyText(inbound.messageId, decision.question, inbound.chatType === 'group'); return }
        await this.ensureTicket(inbound, decision)
      }
      this.enqueue({ ...inbound, text })
    } catch (error) {
      await this.safeReply(inbound.messageId, `操作没完成：${errorText(error)}`, inbound.chatType === 'group')
    }
  }

  private statusText(): string {
    const lines = [`飞书：${stateNames[this.state]}`]
    if (this.config.appId) lines.push(`App ID：${this.config.appId}`)
    lines.push(`授权用户：${this.config.allowedOpenIds.length} 人`)
    lines.push(this.config.workspaceId ? '工作区：已指定默认工作区' : '工作区：跟随桌面端当前对话')
    if (this.lastError) lines.push(`最近错误：${this.lastError}`)
    return lines.join('\n')
  }

  private async runTask(inbound: FeishuInbound, ref: string): Promise<void> {
    const tasks = await this.options.listTasks()
    const resolved = resolveTask(tasks, ref)
    if (!resolved.task) { await this.replyText(inbound.messageId, resolved.error ?? '没有找到这个任务。', inbound.chatType === 'group'); return }
    await this.options.runTaskNow(resolved.task.id)
    await this.replyText(inbound.messageId, `已开始执行「${resolved.task.title}」，完成后把结果发你。`, inbound.chatType === 'group')
  }

  private async stopTask(inbound: FeishuInbound, ref: string): Promise<void> {
    if (!ref) {
      const active = [...this.running.values()].find((run) => run.chatId === inbound.chatId)
      if (active && this.options.cancelRun) {
        await this.options.cancelRun(active.runId)
        await this.replyText(inbound.messageId, '已请求停止这次回答。', inbound.chatType === 'group')
        return
      }
      await this.replyText(inbound.messageId, '现在没有正在执行的任务。要停止定时任务，请发「停止 <任务编号>」。', inbound.chatType === 'group')
      return
    }
    const tasks = await this.options.listTasks()
    const resolved = resolveTask(tasks, ref)
    if (!resolved.task) { await this.replyText(inbound.messageId, resolved.error ?? '没有找到这个任务。', inbound.chatType === 'group'); return }
    await this.options.cancelTask(resolved.task.id)
    await this.replyText(inbound.messageId, `已请求停止「${resolved.task.title}」正在执行的记录。`, inbound.chatType === 'group')
  }

  private rememberContext(inbound: FeishuInbound) {
    const messages = this.recentMessages.get(inbound.chatId) ?? []
    messages.push(`${inbound.openId}: ${inbound.text}`)
    this.recentMessages.set(inbound.chatId, messages.slice(-30))
  }

  private async hasThreadSession(inbound: FeishuInbound): Promise<boolean> {
    const store = this.options.threadStore
    if (!store) return false
    const threadId = inbound.rootMessageId ?? inbound.threadId
    if (!threadId) return false
    return Boolean(await store.get(threadId))
  }

  private async ensureTicket(inbound: FeishuInbound, decision: Extract<FeishuTaskDecision, { action: 'create' }>) {
    if (!this.options.ticketStore) return
    const threadId = inbound.rootMessageId ?? inbound.threadId ?? inbound.messageId
    const existing = await this.options.ticketStore.findByThread(threadId)
    if (existing) return { ticket: existing, created: false }
    const conversationId = await this.conversationId(inbound)
    if (!conversationId) return
    const ticket = await this.options.ticketStore.create({
      threadId, chatId: inbound.chatId, rootMessageId: inbound.rootMessageId ?? inbound.messageId,
      conversationId, goal: decision.goal, category: decision.category, confidence: decision.confidence,
    })
    return { ticket, created: true }
  }

  private enqueue(inbound: FeishuInbound): void {
    const key = inbound.rootMessageId ?? inbound.threadId ?? `message:${inbound.messageId}`
    const previous = this.queues.get(key) ?? Promise.resolve()
    const next = previous.then(() => this.answer(inbound)).catch((error) => this.options.logger?.('飞书对话失败', error))
    this.queues.set(key, next)
    void next.finally(() => { if (this.queues.get(key) === next) this.queues.delete(key) })
  }

  private async conversationId(inbound: FeishuInbound): Promise<string | undefined> {
    const threadId = inbound.rootMessageId ?? inbound.threadId ?? inbound.messageId
    if (!this.options.threadStore) return undefined
    const existing = await this.options.threadStore.get(threadId)
    if (existing) {
      await this.options.threadStore.upsert({ ...existing, chatId: inbound.chatId, lastMessageId: inbound.messageId, lastActivityAt: inbound.at })
      return existing.conversationId
    }
    const conversationId = randomUUID()
    await this.options.threadStore.upsert({
      threadId, chatId: inbound.chatId, rootMessageId: inbound.rootMessageId ?? inbound.messageId,
      conversationId, workspaceId: this.config.workspaceId, lastMessageId: inbound.messageId,
      lastActivityAt: inbound.at,
    })
    return conversationId
  }

  private async updateTicket(inbound: FeishuInbound, state: 'running' | 'succeeded' | 'failed', error?: string) {
    if (!this.options.ticketStore) return
    const threadId = inbound.rootMessageId ?? inbound.threadId ?? inbound.messageId
    const ticket = await this.options.ticketStore.findByThread(threadId)
    if (ticket) await this.options.ticketStore.update(ticket.id, { state, error })
  }

  private async answer(inbound: FeishuInbound): Promise<void> {
    if (!this.transport || this.disposed) return
    const runId = randomUUID()
    const conversationId = await this.conversationId(inbound)
    await this.updateTicket(inbound, 'running')
    this.answers.set(runId, { finalText: '', artifacts: [] })
    this.running.set(runId, { runId, chatId: inbound.chatId })
    try {
      await this.addReaction(inbound.messageId, 'Get')
      const feishuContext = await this.contextFor(inbound)
      await this.options.runChat(runId, inbound.text.slice(0, maxQuestion), conversationId, feishuContext)
      const result = this.answers.get(runId)
      const text = result?.finalText.trim() ?? ''
      const artifacts = result?.artifacts ?? []
      if (!text && !artifacts.length) {
        await this.deliverText(targetFor(inbound), '已完成，但没有生成文字结果。')
        await this.addReaction(inbound.messageId, 'DONE')
        return
      }
      const parts = splitPictureParts(text)
      if (artifacts.length) parts.push({ kind: 'markdown', text: `生成文件：${artifacts.join('、')}（可在桌面端查看）` })
      await this.sendParts(targetFor(inbound), parts)
      await this.addReaction(inbound.messageId, 'DONE')
      await this.updateTicket(inbound, 'succeeded')
    } catch (error) {
      const message = errorText(error)
      await this.updateTicket(inbound, 'failed', message)
      await this.safeReply(inbound.messageId, `这次没能完成：${message}`, inbound.chatType === 'group')
    } finally {
      this.answers.delete(runId)
      this.running.delete(runId)
    }
  }

  private async requestPairing(inbound: FeishuInbound): Promise<void> {
    if (!this.pending.has(inbound.openId)) {
      if (this.pending.size >= 20) {
        const oldest = this.pending.keys().next().value
        if (oldest) this.pending.delete(oldest)
      }
      this.pending.set(inbound.openId, {
        openId: inbound.openId, chatId: inbound.chatId, chatType: inbound.chatType,
        preview: inbound.text.slice(0, 60), at: (this.options.now?.() ?? new Date()).toISOString(),
      })
      this.publish()
    }
    await this.safeReply(inbound.messageId, [
      '这个机器人还没有授权给你。',
      `请让管理员在店知「设置 → 飞书接入」里允许这个 open_id：`,
      inbound.openId,
    ].join('\n'))
  }

  private async addReaction(messageId: string, emojiType: string): Promise<void> {
    try { await this.transport?.addReaction(messageId, emojiType) }
    catch (error) { this.options.logger?.(`飞书 ${emojiType} 表情添加失败`, error) }
  }

  private async replyText(messageId: string, text: string, replyInThread = false): Promise<void> {
    const transport = this.transport
    if (!transport) return
    await transport.reply(messageId, { kind: 'text', text }, replyInThread)
  }

  /** Answers are split into prose and `html-preview` diagrams; diagrams become images. */
  private async sendParts(target: FeishuTarget, parts: PicturePart[]): Promise<void> {
    for (const part of parts) {
      if (part.kind === 'markdown') {
        if (part.text.trim()) await this.sendMarkdown(target, part.text)
      } else if (part.complete) {
        await this.sendPicture(target, part.html)
      } else {
        await this.deliverText(target, '图解没有生成完整，可以继续追问重新生成。')
      }
    }
  }

  private async sendMarkdown(target: FeishuTarget, text: string): Promise<void> {
    const chunks = chunkText(text, 6000)
    for (const [index, chunk] of chunks.entries()) {
      const body = chunks.length > 1 ? `（${index + 1}/${chunks.length}）\n\n${chunk}` : chunk
      await this.deliverCard(target, answerCard(body), body)
    }
  }

  private async deliverCard(target: FeishuTarget, card: unknown, fallback: string): Promise<void> {
    try {
      if ('messageId' in target) await this.transport?.reply(target.messageId, { kind: 'card', card }, target.replyInThread)
      else await this.transport?.send(target.chatId, { kind: 'card', card })
    } catch (error) {
      this.options.logger?.('飞书卡片发送失败，改发文本', error)
      await this.deliverText(target, fallback)
    }
  }

  private async deliverText(target: FeishuTarget, text: string): Promise<void> {
    try {
      if ('messageId' in target) await this.replyText(target.messageId, text, target.replyInThread)
      else await this.sendTextToChat(target.chatId, text)
    } catch (error) {
      this.options.logger?.('飞书文本发送失败', error)
    }
  }

  private async sendPicture(target: FeishuTarget, html: string): Promise<void> {
    const render = this.options.renderPicture
    const transport = this.transport
    if (!render || !transport) {
      await this.deliverText(target, '图解已生成，可以在桌面端查看。')
      return
    }
    try {
      const png = await withTimeout(render(html), 12_000, '图解渲染超时。')
      const imageKey = await withTimeout(transport.uploadImage(png), 12_000, '图片上传超时。')
      if ('messageId' in target) await transport.replyImage(target.messageId, imageKey, target.replyInThread)
      else await transport.sendImage(target.chatId, imageKey)
    } catch (error) {
      this.options.logger?.('飞书图解发送失败', error)
      await this.deliverText(target, '这张图解没能在飞书里生成，可以在桌面端查看。')
    }
  }

  private async safeReply(messageId: string, text: string, replyInThread = false): Promise<void> {
    try { await this.replyText(messageId, text, replyInThread) } catch (error) { this.options.logger?.('飞书回复失败', error) }
  }

  private async replyLong(messageId: string, text: string, replyInThread = false): Promise<void> {
    const chunks = chunkText(text)
    if (!chunks.length) { await this.safeReply(messageId, '已完成。', replyInThread); return }
    for (const [index, chunk] of chunks.entries()) {
      await this.safeReply(messageId, chunks.length > 1 ? `（${index + 1}/${chunks.length}）\n${chunk}` : chunk, replyInThread)
    }
  }

  private async sendTextToChat(chatId: string, text: string): Promise<void> {
    const transport = this.transport
    if (!transport) return
    await transport.send(chatId, { kind: 'text', text })
  }

  private async contextFor(inbound: FeishuInbound): Promise<string | undefined> {
    if (!this.transport?.listMessages) return undefined
    try {
      const items = await this.transport.listMessages({
        chatId: inbound.chatId,
        threadId: inbound.threadId,
        limit: 20,
      })
      const lines = items.map((item) => {
        const value = item as { message_id?: string; msg_type?: string; body?: { content?: string }; sender?: { sender_name?: string; id?: string }; create_time?: string }
        let body = value.body?.content ?? ''
        try {
          const parsed = JSON.parse(body) as { text?: string }
          if (parsed.text) body = parsed.text
        } catch { /* Keep non-text bodies readable as raw JSON. */ }
        const sender = value.sender?.sender_name || value.sender?.id || '未知用户'
        return `[${sender}] ${body}`
      }).filter((line) => line.trim() && !line.includes(inbound.messageId))
      return lines.length ? lines.join('\n') : undefined
    } catch (error) {
      this.options.logger?.('飞书上下文读取失败', error)
      return undefined
    }
  }

  private remember(messageId: string): boolean {
    if (this.seen.has(messageId)) return false
    this.seen.add(messageId)
    this.seenOrder.push(messageId)
    if (this.seenOrder.length > 800) {
      const oldest = this.seenOrder.shift()
      if (oldest) this.seen.delete(oldest)
    }
    return true
  }
}
