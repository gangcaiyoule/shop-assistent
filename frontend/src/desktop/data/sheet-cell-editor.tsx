import { useEffect, useRef } from 'react'
import type { CellValue } from '../../../../desktop/data-contract'

export type CellEditorState = { row: number; columnId: string; original: CellValue; text: string }

export function SheetCellEditor({ editor, saving, error, onText, onSave, onCancel }: {
  editor: CellEditorState
  saving: boolean
  error?: string | null
  onText: (text: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus(); input.current?.select() }, [editor.row, editor.columnId])
  return <input ref={input} className="sheet-inline-input" aria-label={`编辑 ${editor.columnId}${editor.row}`}
    aria-invalid={Boolean(error)} aria-describedby={error ? 'sheet-edit-status' : undefined}
    value={editor.text} readOnly={saving} maxLength={32767} autoComplete="off" spellCheck={false}
    onChange={(event) => onText(event.target.value)}
    onPointerDown={(event) => event.stopPropagation()}
    onDoubleClick={(event) => event.stopPropagation()}
    onKeyDown={(event) => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing || saving) return
      if (event.key === 'Enter') { event.preventDefault(); onSave() }
      if (event.key === 'Escape') { event.preventDefault(); onCancel() }
    }} />
}
