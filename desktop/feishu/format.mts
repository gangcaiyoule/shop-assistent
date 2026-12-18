import type { TaskNotification } from '../task-contract.js'

/** Feishu rejects oversized text messages; split on paragraph boundaries first. */
export function chunkText(text: string, limit = 1800): string[] {
  const value = text.trim()
  if (!value) return []
  if (value.length <= limit) return [value]
  const chunks: string[] = []
  let buffer = ''
  for (const paragraph of value.split(/\n{2,}/)) {
    for (const piece of paragraph.length > limit ? splitLong(paragraph, limit) : [paragraph]) {
      if (!buffer) buffer = piece
      else if (buffer.length + 2 + piece.length <= limit) buffer += `\n\n${piece}`
      else { chunks.push(buffer); buffer = piece }
    }
  }
  if (buffer) chunks.push(buffer)
  return chunks
}

function splitLong(value: string, limit: number): string[] {
  const characters = Array.from(value)
  const parts: string[] = []
  for (let index = 0; index < characters.length; index += limit) parts.push(characters.slice(index, index + limit).join(''))
  return parts
}

/** The SDK wraps API failures; surface the platform message instead of a JSON dump. */
export function errorText(error: unknown): string {
  const value = error as { message?: unknown; response?: { data?: { msg?: unknown } } }
  const apiMessage = value?.response?.data?.msg
  if (typeof apiMessage === 'string' && apiMessage.trim()) return apiMessage.trim()
  if (typeof value?.message === 'string' && value.message.trim()) return value.message.trim()
  return '飞书接口调用失败。'
}

export function taskCard(input: TaskNotification): unknown {
  const succeeded = input.status === 'succeeded'
  const body = (input.output || input.error || input.body || '').trim()
  const trimmed = body.length > 3000 ? `${body.slice(0, 3000)}\n…\n（内容较长，完整结果见桌面端执行记录）` : body
  const elements: unknown[] = []
  if (trimmed) elements.push({ tag: 'div', text: { tag: 'lark_md', content: trimmed } })
  if (input.artifacts?.length) {
    elements.push({ tag: 'div', text: { tag: 'lark_md', content: `生成文件：${input.artifacts.map((artifact) => artifact.name).join('、')}` } })
  }
  elements.push({ tag: 'hr' })
  elements.push({ tag: 'note', elements: [{ tag: 'plain_text', content: `店知 · ${succeeded ? '任务完成' : '任务未完成'}` }] })
  return {
    config: { wide_screen_mode: true },
    header: { template: succeeded ? 'green' : 'red', title: { tag: 'plain_text', content: input.title } },
    elements,
  }
}

export function taskText(input: TaskNotification): string {
  const body = (input.output || input.error || input.body || '').trim()
  return [input.title, '', body.length > 1800 ? `${body.slice(0, 1800)}…` : body].join('\n').trim()
}
