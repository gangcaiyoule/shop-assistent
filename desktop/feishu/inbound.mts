type Json = Record<string, unknown>

export type FeishuInbound = {
  messageId: string
  chatId: string
  chatType: string
  openId: string
  text: string
  at: string
}

const asObject = (value: unknown): Json | undefined => (typeof value === 'object' && value !== null ? value as Json : undefined)
const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/** Normalizes `im.message.receive_v1`; anything unexpected becomes `undefined` instead of throwing. */
export function parseInbound(event: unknown, now: () => Date = () => new Date()): FeishuInbound | undefined {
  const root = asObject(event)
  const message = asObject(root?.message)
  const sender = asObject(root?.sender)
  const ids = asObject(sender?.sender_id)
  const messageId = asString(message?.message_id)
  const chatId = asString(message?.chat_id)
  const openId = asString(ids?.open_id)
  if (!messageId || !chatId || !openId) return undefined
  // Bots and apps must never reach the agent, otherwise replies feed back into themselves.
  const senderType = asString(sender?.sender_type)
  if (senderType && senderType !== 'user') return undefined
  const type = asString(message?.message_type)
  const text = type === 'text' || type === 'post' ? extractText(type, asString(message?.content), message?.mentions) : ''
  if (!text) return undefined
  return {
    messageId, chatId, chatType: asString(message?.chat_type) ?? 'p2p', openId, text,
    at: now().toISOString(),
  }
}

function extractText(type: string, raw: string | undefined, mentions: unknown): string {
  if (!raw) return ''
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return '' }
  const root = asObject(parsed)
  if (!root) return ''
  const text = type === 'text' ? asString(root.text) ?? '' : postText(root)
  return cleanup(text, mentions)
}

/** Rich-text posts arrive as an array of lines, each an array of tagged elements. */
function postText(root: Json): string {
  const lines: string[] = []
  if (Array.isArray(root.content)) {
    for (const line of root.content) {
      if (!Array.isArray(line)) continue
      lines.push(line.map((part) => {
        const item = asObject(part)
        return item && asString(item.tag) === 'text' ? asString(item.text) ?? '' : ''
      }).join(''))
    }
  }
  const title = asString(root.title)
  return [title ?? '', ...lines].filter(Boolean).join('\n').trim()
}

/** Group messages carry @_user_N placeholders; the mention list maps them to real names. */
function cleanup(text: string, mentions: unknown): string {
  let result = text
  if (Array.isArray(mentions)) {
    for (const mention of mentions) {
      const key = asString(asObject(mention)?.key)
      if (key) result = result.split(key).join('')
    }
  }
  return result.replace(/\u200b/g, '').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}
