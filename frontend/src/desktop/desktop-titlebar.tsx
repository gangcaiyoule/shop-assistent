import { useEffect, useState } from 'react'
import { PanelLeft, PanelLeftOpen, PanelRightClose, PanelRightOpen } from '@/components/icons'
import type { DesktopAPI } from '../../../desktop/protocol'

type TitlebarProps = {
  api: DesktopAPI
  title: string
  navigationHidden: boolean
  onToggleNavigation: () => void
  assistantOpen: boolean
  onToggleAssistant: () => void
}

/**
 * The window's only top strip. It replaces the native caption and the old
 * 63px page header, so the document title lives here instead of in a second bar.
 */
export function DesktopTitlebar({ api, title, navigationHidden, onToggleNavigation, assistantOpen, onToggleAssistant }: TitlebarProps) {
  const [maximized, setMaximized] = useState(false)
  const frame = api.frame

  useEffect(() => {
    if (!frame) return
    let live = true
    void frame.state().then((state) => { if (live) setMaximized(state.maximized) }).catch(() => undefined)
    const stop = frame.onState((state) => setMaximized(state.maximized))
    return () => { live = false; stop() }
  }, [frame])

  return <header className="titlebar">
    <button type="button" className="titlebar-button" aria-label={navigationHidden ? '展开侧栏' : '收起侧栏'}
      title={navigationHidden ? '展开侧栏' : '收起侧栏'} onClick={onToggleNavigation}>
      {navigationHidden ? <PanelLeftOpen size={15} aria-hidden="true" /> : <PanelLeft size={15} aria-hidden="true" />}
    </button>
    <span className="titlebar-title" title={title}>{title}</span>
    <div className="titlebar-right">
      <button type="button" className="titlebar-button" aria-label={assistantOpen ? '关闭助手面板' : '打开助手面板'}
        title={assistantOpen ? '关闭助手面板' : '打开助手面板'} aria-pressed={assistantOpen} onClick={onToggleAssistant}>
        {assistantOpen ? <PanelRightClose size={15} aria-hidden="true" /> : <PanelRightOpen size={15} aria-hidden="true" />}
      </button>
      {frame && <div className="window-controls">
        <button type="button" className="window-control" aria-label="最小化" onClick={() => void frame.minimize()}>
          <svg viewBox="0 0 10 10" width="10" height="10" stroke="currentColor" strokeWidth="1" fill="none" aria-hidden="true"><path d="M0 5h10" /></svg>
        </button>
        <button type="button" className="window-control" aria-label={maximized ? '还原' : '最大化'} onClick={() => void frame.toggleMaximize()}>
          {maximized
            ? <svg viewBox="0 0 10 10" width="10" height="10" stroke="currentColor" strokeWidth="1" fill="none" aria-hidden="true"><rect x=".5" y="2.5" width="7" height="7" /><path d="M2.5 2.5V.5h7v7h-2" /></svg>
            : <svg viewBox="0 0 10 10" width="10" height="10" stroke="currentColor" strokeWidth="1" fill="none" aria-hidden="true"><rect x=".5" y=".5" width="9" height="9" /></svg>}
        </button>
        <button type="button" className="window-control window-control-close" aria-label="关闭" onClick={() => void frame.close()}>
          <svg viewBox="0 0 10 10" width="10" height="10" stroke="currentColor" strokeWidth="1" fill="none" aria-hidden="true"><path d="M0 0l10 10M10 0L0 10" /></svg>
        </button>
      </div>}
    </div>
  </header>
}
