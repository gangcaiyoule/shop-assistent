import { useCallback, useEffect, useState } from 'react'
import type { DesktopFeishu, FeishuSaveInput, FeishuStatus } from '../../../../desktop/feishu/contract'
import { errorMessage } from '@/lib/errors'

/** Electron prefixes rejected invokes; the settings page shows the platform message instead. */
const clean = (message: string) => message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function useFeishu(api?: DesktopFeishu) {
  const [status, setStatus] = useState<FeishuStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!api) return
    let current = true
    api.status()
      .then((next) => { if (current) setStatus(next) })
      .catch((cause) => { if (current) setError(clean(errorMessage(cause, '无法读取飞书配置。'))) })
    const off = api.onState((next) => setStatus(next))
    return () => { current = false; off() }
  }, [api])

  const run = useCallback(async (action: () => Promise<FeishuStatus>) => {
    setBusy(true)
    setError(null)
    try {
      setStatus(await action())
      return true
    } catch (cause) {
      setError(clean(errorMessage(cause, '操作失败，请重试。')))
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  const save = useCallback((input: FeishuSaveInput) => {
    if (!api) return Promise.resolve(false)
    return run(() => api.save(input))
  }, [api, run])
  const approve = useCallback((openId: string) => {
    if (!api) return Promise.resolve(false)
    return run(() => api.approve(openId))
  }, [api, run])
  const dismiss = useCallback((openId: string) => {
    if (!api) return Promise.resolve(false)
    return run(() => api.dismiss(openId))
  }, [api, run])

  return { status, error, busy, save, approve, dismiss }
}
