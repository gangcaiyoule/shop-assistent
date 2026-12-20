export type FeishuOutbound = { kind: 'text'; text: string } | { kind: 'card'; card: unknown }

export type FeishuTransportHooks = {
  onEvent(event: unknown): void
  onBotIdentityError?(error: unknown): void
  onState(state: 'connected' | 'reconnecting' | 'failed', error?: string): void
}

export type FeishuMessageQuery = { chatId: string; threadId?: string; limit?: number }

export type FeishuTransport = {
  readonly botOpenId?: string
  start(): Promise<void>
  close(): Promise<void>
  reply(messageId: string, content: FeishuOutbound, replyInThread?: boolean): Promise<void>
  listMessages?(query: FeishuMessageQuery): Promise<unknown[]>
  send(chatId: string, content: FeishuOutbound): Promise<void>
  uploadImage(png: Buffer): Promise<string>
  replyImage(messageId: string, imageKey: string, replyInThread?: boolean): Promise<void>
  addReaction(messageId: string, emojiType: string): Promise<void>
  sendImage(chatId: string, imageKey: string): Promise<void>
}

export type FeishuTransportConfig = { appId: string; appSecret: string }

type MessageApi = {
  reaction?: ReactionApi
  reply(input: { path: { message_id: string }; data: { msg_type: string; content: string; reply_in_thread?: boolean } }): Promise<unknown>
  list(input: { params: { container_id_type: string; container_id: string; page_size?: number; sort_type?: string; with_sender_name?: boolean } }): Promise<{ data?: { items?: unknown[] } } | null>
  create(input: { params: { receive_id_type: string }; data: { receive_id: string; msg_type: string; content: string } }): Promise<unknown>
}

type ImageApi = { create(input: { data: { image_type: string; image: Buffer } }): Promise<{ image_key?: string } | null> }
type ReactionApi = { create(input: { path: { message_id: string }; data: { reaction_type: { emoji_type: string } } }): Promise<unknown> }

type SdkClient = {
  request<T>(input: { method: 'GET'; url: string; timeout: number }): Promise<T>
  im?: {
    message?: MessageApi
    v1?: { message?: MessageApi; messageReaction?: ReactionApi }
    image?: ImageApi
  }
}

type SdkSocket = {
  start(input: { eventDispatcher: unknown }): Promise<void>
  close(): void
}

/** The SDK ships CommonJS bundles; loading it lazily keeps app start-up unaffected. */
type SdkModule = {
  Client: new (config: FeishuTransportConfig) => unknown
  WSClient: new (config: FeishuTransportConfig & {
    loggerLevel?: number
    onReady?: () => void
    onError?: (error: unknown) => void
    onReconnecting?: () => void
    onReconnected?: () => void
  }) => SdkSocket
  EventDispatcher: new (config: Record<string, never>) => { register(handles: Record<string, (data: unknown) => unknown>): unknown }
  LoggerLevel?: { warn?: number }
}

export function createSdkTransport(config: FeishuTransportConfig, hooks: FeishuTransportHooks): FeishuTransport {
  let socket: SdkSocket | undefined
  let messages: MessageApi | undefined
  let images: ImageApi | undefined
  let reactions: ReactionApi | undefined
  let closed = false
  let botOpenId: string | undefined

  async function loadBotIdentity(client: SdkClient) {
    try {
      const result = await client.request<{ code: number; msg?: string; bot?: { open_id?: string } }>({
        method: 'GET', url: '/open-apis/bot/v3/info', timeout: 5000,
      })
      if (result.code !== 0 || !result.bot?.open_id) {
        throw new Error(`飞书机器人信息不可用（${result.code}）：${result.msg || '缺少 open_id'}`)
      }
      if (!closed) botOpenId = result.bot.open_id
    } catch (error) {
      if (!closed) hooks.onBotIdentityError?.(error)
    }
  }

  return {
    get botOpenId() { return botOpenId },
    async start() {
      const sdk = await import('@larksuiteoapi/node-sdk') as unknown as SdkModule
      const client = new sdk.Client(config) as SdkClient
      messages = client.im?.message ?? client.im?.v1?.message
      images = client.im?.image
      reactions = client.im?.v1?.messageReaction
      if (!messages) throw new Error('飞书 SDK 未提供消息接口，请升级依赖。')
      await loadBotIdentity(client)
      if (closed) return
      socket = new sdk.WSClient({
        ...config,
        loggerLevel: sdk.LoggerLevel?.warn,
        onReady: () => { if (!closed) hooks.onState('connected') },
        onReconnecting: () => { if (!closed) hooks.onState('reconnecting') },
        onReconnected: () => {
          if (closed) return
          hooks.onState('connected')
          if (!botOpenId) void loadBotIdentity(client)
        },
        onError: (error) => {
          if (!closed) hooks.onState('failed', error instanceof Error ? error.message : '飞书长连接已断开。')
        },
      })
      const dispatcher = new sdk.EventDispatcher({}).register({
        'im.message.receive_v1': (data) => { if (!closed) hooks.onEvent(data) },
      })
      await socket.start({ eventDispatcher: dispatcher })
      if (closed) socket.close()
    },

    async close() {
      closed = true
      try { socket?.close() } catch { /* The socket may already be gone. */ }
      socket = undefined
    },

    async reply(messageId, content, replyInThread = false) {
      if (!messages) throw new Error('飞书连接尚未建立。')
      await messages.reply({ path: { message_id: messageId }, data: { ...outbound(content), ...(replyInThread ? { reply_in_thread: true } : {}) } })
    },

    async listMessages(query) {
      if (!messages) throw new Error('飞书连接尚未建立。')
      const result = await messages.list({ params: {
        container_id_type: query.threadId ? 'thread' : 'chat',
        container_id: query.threadId ?? query.chatId,
        page_size: Math.min(50, Math.max(1, query.limit ?? 20)),
        sort_type: 'ByCreateTimeAsc',
        with_sender_name: true,
      } })
      return result?.data?.items ?? []
    },

    async send(chatId, content) {
      if (!messages) throw new Error('飞书连接尚未建立。')
      await messages.create({ params: { receive_id_type: 'chat_id' }, data: { receive_id: chatId, ...outbound(content) } })
    },

    async uploadImage(png) {
      if (!images) throw new Error('飞书 SDK 未提供图片上传接口。')
      const result = await images.create({ data: { image_type: 'message', image: png } })
      const key = result?.image_key
      if (!key) throw new Error('飞书没有返回图片 key。')
      return key
    },

    async replyImage(messageId, imageKey, replyInThread = false) {
      if (!messages) throw new Error('飞书连接尚未建立。')
      await messages.reply({ path: { message_id: messageId }, data: { msg_type: 'image', content: JSON.stringify({ image_key: imageKey }), ...(replyInThread ? { reply_in_thread: true } : {}) } })
    },

    async sendImage(chatId, imageKey) {
      if (!messages) throw new Error('飞书连接尚未建立。')
      await messages.create({ params: { receive_id_type: 'chat_id' }, data: { receive_id: chatId, msg_type: 'image', content: JSON.stringify({ image_key: imageKey }) } })
    },

    async addReaction(messageId, emojiType) {
      if (!reactions) throw new Error('飞书 SDK 未提供表情回复接口。')
      await reactions.create({ path: { message_id: messageId }, data: { reaction_type: { emoji_type: emojiType } } })
    },
  }
}

function outbound(content: FeishuOutbound): { msg_type: string; content: string } {
  if (content.kind === 'text') return { msg_type: 'text', content: JSON.stringify({ text: content.text }) }
  return { msg_type: 'interactive', content: JSON.stringify(content.card) }
}
