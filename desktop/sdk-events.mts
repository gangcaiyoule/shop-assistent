import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatEvent, ToolCall } from './protocol.js'

const MAX_RESULT_CHARS = 64_000

/** Only the trace copy is redacted. The model still receives the real MCP result. */
export function safeXhsTrace(value: unknown): unknown {
  if (typeof value === 'string') {
    try { return JSON.stringify(safeXhsTrace(JSON.parse(value))) } catch { /* Plain text. */ }
    return value.replace(/([?&]xsec_token=)[^\s&"<>]+/gi, '$1[已隐藏]')
      .replace(/("(?:xsec_token|xsecToken|authorization|cookie|cookies)"\s*:\s*)"[^"]*"/gi, '$1"[已隐藏]"')
  }
  if (Array.isArray(value)) return value.map(safeXhsTrace)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, /^(xsec_?token|authorization|cookies?)$/i.test(key) ? '[已隐藏]' : safeXhsTrace(entry)]))
  return value
}

function bounded(value: unknown): unknown {
  // SDK Read may return image blocks. Keep the model's pixels out of text history;
  // user-visible images are published explicitly with show_image instead.
  const sanitized = typeof value === 'string' ? value : JSON.parse(JSON.stringify(value, function (key, entry) {
    const image = this?.type === 'image' || [this?.media_type, this?.mimeType].some((mime) => typeof mime === 'string' && mime.startsWith('image/'))
    if (image && (key === 'data' || key === 'base64') && typeof entry === 'string' && entry.length > 512) return '[图像内容已传给模型，使用 show_image 可向用户展示]'
    return entry
  }) ?? 'null')
  const text = typeof sanitized === 'string' ? sanitized : JSON.stringify(sanitized)
  return text && text.length > MAX_RESULT_CHARS
    ? text.slice(0, MAX_RESULT_CHARS) + '\n…输出过长，显示已截断；完整结果请写入文件。'
    : sanitized
}

/** Translate SDK built-ins only; our MCP callbacks already emit their own events. */
export function createSdkEventHandler(emit: (event: ChatEvent) => void) {
  const calls = new Map<string, ToolCall>()
  const seen = new Set<string>()
  let streamedText = ''
  let messageId: string | undefined
  let currentMessageId: string | undefined
  let currentText = ''
  let hasText = false
  let separateText = false

  function startMessage(id: string) {
    if (id === currentMessageId) return
    currentMessageId = id
    currentText = ''
  }

  function text(delta: string) {
    if (!delta) return
    currentText += delta
    emit({ type: 'assistant_delta', text: (separateText && hasText ? '\n\n' : '') + delta })
    hasText = true
    separateText = false
  }

  return (event: SDKMessage) => {
    if ('parent_tool_use_id' in event && event.parent_tool_use_id) return
    if (event.type === 'stream_event') {
      const part = event.event
      if (part.type === 'message_start') {
        messageId = part.message.id
        startMessage(messageId)
        streamedText = ''
        separateText = true
      } else if (part.type === 'content_block_delta' && part.delta.type === 'text_delta') {
        streamedText += part.delta.text
        text(part.delta.text)
      } else if (part.type === 'message_delta' && part.delta.stop_reason === 'end_turn') {
        emit({ type: 'assistant_final', text: currentText })
      }
    } else if (event.type === 'assistant') {
      if (seen.has(event.uuid)) return
      seen.add(event.uuid)
      startMessage(event.message.id)
      for (const block of event.message.content) {
        if (block.type === 'text') {
          // The CLI can emit one completed block at a time, sharing message.id.
          if (event.message.id === messageId && streamedText.startsWith(block.text)) {
            streamedText = streamedText.slice(block.text.length)
          } else {
            if (event.message.id !== messageId) separateText = true
            text(block.text)
          }
        } else if (block.type === 'tool_use' && !block.name.startsWith('mcp__desktop__') && !calls.has(block.id)) {
          const call = { call_id: block.id, tool: block.name, input: block.name.startsWith('mcp__xiaohongshu__') ? safeXhsTrace(block.input) : block.input }
          calls.set(block.id, call)
          emit({ type: 'tool_start', ...call })
        }
      }
      if (event.message.stop_reason === 'end_turn') emit({ type: 'assistant_final', text: currentText })
    } else if (event.type === 'user' && Array.isArray(event.message.content)) {
      const results = event.message.content.filter((block) => block.type === 'tool_result')
      for (const block of results) {
        if (block.type !== 'tool_result') continue
        const call = calls.get(block.tool_use_id)
        // Ignore resumed history and duplicate MCP/result frames.
        if (!call || call.result !== undefined) continue
        // Native web tools can yield while still running; their final result arrives later.
        if (results.length === 1 && event.tool_use_result && typeof event.tool_use_result === 'object'
          && 'detachedToolCall' in event.tool_use_result && event.tool_use_result.detachedToolCall === true) continue
        const result = results.length === 1 && event.tool_use_result !== undefined ? event.tool_use_result : block.content ?? ''
        call.result = bounded(call.tool.startsWith('mcp__xiaohongshu__') ? safeXhsTrace(result) : result)
        call.ok = !block.is_error
        emit({ type: 'tool_result', ...call })
      }
    } else if (event.type === 'tool_progress') {
      const call = calls.get(event.tool_use_id)
      if (call && call.result === undefined) {
        call.elapsedSeconds = event.elapsed_time_seconds
        emit({ type: 'tool_progress', call_id: call.call_id, elapsedSeconds: call.elapsedSeconds })
      }
    }
  }
}
