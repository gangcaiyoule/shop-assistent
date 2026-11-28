import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

export const panelDividerWidth = 8

function clamp(width: number, min: number, max: number) {
  return Math.min(max, Math.max(min, width))
}

export function usePanelWidth(key: string, defaultWidth: number, min: number, max: number) {
  const [preferred, setPreferred] = useState<number | undefined>(() => {
    try {
      const saved = Number(localStorage.getItem(key))
      return Number.isFinite(saved) && saved > 0 ? saved : undefined
    } catch {
      return undefined
    }
  })
  const width = clamp(preferred ?? defaultWidth, min, max)

  function saveWidth(value: number) {
    try {
      localStorage.setItem(key, String(value))
    } catch {
      // Resizing still works for this session if storage is unavailable.
    }
  }

  return { width, min, max, setWidth: setPreferred, saveWidth }
}

export function PanelDivider({ panel, side, label, controls }: {
  panel: ReturnType<typeof usePanelWidth>
  side: 'left' | 'right'
  label: string
  controls: string
}) {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; lastWidth?: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const direction = side === 'left' ? 1 : -1

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: panel.width }
    setDragging(true)
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    const width = clamp(active.startWidth + (event.clientX - active.startX) * direction, panel.min, panel.max)
    if (width === (active.lastWidth ?? active.startWidth)) return
    active.lastWidth = width
    panel.setWidth(width)
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (active.lastWidth !== undefined) panel.saveWidth(active.lastWidth)
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 32 : 8
    let width: number
    switch (event.key) {
      case 'ArrowLeft': width = panel.width - step * direction; break
      case 'ArrowRight': width = panel.width + step * direction; break
      case 'Home': width = panel.min; break
      case 'End': width = panel.max; break
      default: return
    }
    event.preventDefault()
    width = clamp(width, panel.min, panel.max)
    if (width === panel.width) return
    panel.setWidth(width)
    panel.saveWidth(width)
  }

  return <div
    className="panel-divider"
    data-dragging={dragging || undefined}
    role="separator"
    tabIndex={0}
    aria-orientation="vertical"
    aria-label={label}
    aria-controls={controls}
    aria-valuemin={panel.min}
    aria-valuemax={panel.max}
    aria-valuenow={panel.width}
    aria-valuetext={`${panel.width} 像素`}
    onPointerDown={start}
    onPointerMove={move}
    onPointerUp={finish}
    onPointerCancel={finish}
    onLostPointerCapture={finish}
    onKeyDown={resizeWithKeyboard}
  />
}
