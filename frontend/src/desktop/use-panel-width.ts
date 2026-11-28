import { useRef, useState } from 'react'
import type { GroupProps } from 'react-resizable-panels'

export const dividerTargetSize = { fine: 8, coarse: 16 }

export function usePanelWidth(panelId: string, key: string, fallback: number) {
  const handleRef = useRef<HTMLDivElement>(null)
  const [preferred, setPreferred] = useState<number | undefined>(() => {
    try {
      const saved = Number(localStorage.getItem(key))
      return Number.isFinite(saved) && saved > 0 ? saved : undefined
    } catch {
      return undefined
    }
  })

  const saveWidth: NonNullable<GroupProps['onLayoutChanged']> = (layout, { isUserInteraction }) => {
    const handle = handleRef.current
    if (!isUserInteraction || !handle?.parentElement || !layout[panelId]) return
    // Keyboard changes can report the new proportions before panel elements have resized.
    const available = handle.parentElement.clientWidth - handle.offsetWidth
    const width = Math.round(available * layout[panelId] / 100)
    setPreferred(width)
    try {
      localStorage.setItem(key, String(width))
    } catch {
      // Retain the width in memory for this session.
    }
  }

  return { handleRef, defaultSize: `${preferred ?? fallback}px`, saveWidth }
}
