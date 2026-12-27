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

/**
 * Plain text messages render Markdown literally. A JSON 2.0 card renders headings,
 * tables, lists and code blocks natively, which is what the agent's answers rely on.
 */
export function answerCard(text: string): unknown {
  return {
    schema: '2.0',
    body: { elements: [{ tag: 'markdown', content: text }] },
  }
}

export function taskHeaderCard(input: TaskNotification): unknown {
  const succeeded = input.status === 'succeeded'
  return {
    schema: '2.0',
    header: { template: input.alert ? 'red' : succeeded ? 'green' : 'red', title: { tag: 'plain_text', content: input.title } },
    body: { elements: [{ tag: 'markdown', content: succeeded ? '任务已完成，结果如下。' : '任务没有成功，详情如下。' }] },
  }
}

export function taskCard(input: TaskNotification): unknown {
  const succeeded = input.status === 'succeeded'
  const body = (input.output || input.error || input.body || '').trim()
  const trimmed = body.length > 5000 ? `${body.slice(0, 5000)}\n…\n（内容较长，完整结果见桌面端执行记录）` : body
  const content = [trimmed, input.artifacts?.length ? `生成文件：${input.artifacts.map((artifact) => artifact.name).join('、')}` : '']
    .filter(Boolean).join('\n\n')
  return {
    schema: '2.0',
    header: { template: input.alert ? 'red' : succeeded ? 'green' : 'red', title: { tag: 'plain_text', content: input.title } },
    body: { elements: [{ tag: 'markdown', content: content || '执行记录已更新。' }] },
  }
}

export function taskText(input: TaskNotification): string {
  const body = (input.output || input.error || input.body || '').trim()
  return [input.title, '', body.length > 1800 ? `${body.slice(0, 1800)}…` : body].join('\n').trim()
}
