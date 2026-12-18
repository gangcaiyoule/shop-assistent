export type PicturePart = { kind: 'markdown'; text: string } | { kind: 'picture'; html: string; complete: boolean }

/**
 * The agent emits diagrams as a fenced `html-preview` block. Everything else stays
 * Markdown. Shared by the desktop renderer and the Feishu gateway so both agree.
 */
export function splitPictureParts(text: string): PicturePart[] {
  const parts: PicturePart[] = []
  let fence: { marker: string; size: number; picture: boolean; start: number; body: number } | undefined
  let cursor = 0
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!match[0]) continue
    const line = match[0].replace(/\r?\n$/, '')
    if (fence) {
      const close = /^ {0,3}(`+|~+)\s*$/.exec(line)
      if (!close || close[1][0] !== fence.marker || close[1].length < fence.size) continue
      if (fence.picture) {
        if (fence.start > cursor) parts.push({ kind: 'markdown', text: text.slice(cursor, fence.start) })
        parts.push({ kind: 'picture', html: text.slice(fence.body, match.index), complete: true })
        cursor = match.index! + match[0].length
      }
      fence = undefined
    } else {
      const open = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line)
      if (!open || (open[1][0] === '`' && open[2].includes('`'))) continue
      fence = { marker: open[1][0], size: open[1].length, picture: open[2].trim() === 'html-preview', start: match.index!, body: match.index! + match[0].length }
    }
  }
  if (fence?.picture) {
    if (fence.start > cursor) parts.push({ kind: 'markdown', text: text.slice(cursor, fence.start) })
    parts.push({ kind: 'picture', html: text.slice(fence.body), complete: false })
  } else if (cursor < text.length) parts.push({ kind: 'markdown', text: text.slice(cursor) })
  return parts
}
