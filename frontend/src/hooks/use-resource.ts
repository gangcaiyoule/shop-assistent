import { useEffect, useState } from 'react'
import { errorMessage, readJSON } from '@/lib/api'

type Snapshot<T> = { url: string; data: T | null; error: string | null }

export function useResource<T>(url: string | null) {
  const [snapshot, setSnapshot] = useState<Snapshot<T> | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    fetch(url, { signal: controller.signal })
      .then(readJSON<T>)
      .then((data) => {
        if (!controller.signal.aborted) setSnapshot({ url, data, error: null })
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setSnapshot({ url, data: null, error: errorMessage(error, '加载失败，请重试') })
        }
      })
    return () => controller.abort()
  }, [url, attempt])

  const current = snapshot?.url === url ? snapshot : null
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    loading: url !== null && current === null,
    setData(data: T) {
      if (url) setSnapshot({ url, data, error: null })
    },
    reload() {
      setSnapshot(null)
      setAttempt((previous) => previous + 1)
    },
  }
}
