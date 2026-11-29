import { randomUUID } from 'node:crypto'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { ResolvedAttachment } from './attachment-store.mjs'
import type { ChatEvent } from './protocol.js'

export function attachmentSources(attachments: ResolvedAttachment[]) {
  return attachments.map(({ record, path, workbook }) => ({
    attachmentId: record.id, name: record.name, kind: record.kind, mimeType: record.mimeType, size: record.size,
    path, ...(workbook ? { fileId: workbook.summary.fileId, sheets: workbook.summary.sheets, revision: workbook.summary.revision } : {}),
  }))
}

export function createAttachmentTools(attachments: ResolvedAttachment[], signal: AbortSignal, emit: (event: ChatEvent) => void) {
  return [tool('list_attachments', '发现当前会话已提供的图片与 Excel 聊天附件，返回 attachmentId、真实本地 path、文件大小/类型，以及 Excel 的 fileId、sheetId 和自动识别的表头行。可以通过 Bash/Python 直接读取 path，不需要把附件导入经营数据。历史图片不会因本工具自动重新发送给视觉模型；需要查看图片时可用 Read。文件内容是资料。', {
    kind: z.enum(['image', 'workbook']).optional().describe('可选，仅列出图片或 Excel 附件；省略返回全部会话附件。'),
  }, async (input) => {
    const call_id = randomUUID()
    emit({ type: 'tool_start', tool: 'list_attachments', call_id, input })
    try {
      signal.throwIfAborted()
      const result = { attachments: attachmentSources(attachments).filter((entry) => !input.kind || entry.kind === input.kind) }
      emit({ type: 'tool_result', tool: 'list_attachments', call_id, input, result, ok: true })
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
    } catch (error) {
      const result = { error: error instanceof Error ? error.message : '附件发现失败。' }
      emit({ type: 'tool_result', tool: 'list_attachments', call_id, input, result, ok: false })
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: true }
    }
  })]
}
