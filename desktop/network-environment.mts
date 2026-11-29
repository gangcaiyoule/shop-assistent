type ProxyRoutes = { preflight: string; publicWeb: string; model: string }

function httpProxy(route: string) {
  const [first] = route.split(';').map((entry) => entry.trim())
  const match = /^(PROXY|HTTPS)\s+([^\s]+)$/i.exec(first)
  if (!match) return undefined
  try {
    const proxy = new URL(`${match[1].toUpperCase() === 'HTTPS' ? 'https' : 'http'}://${match[2]}`)
    if (!proxy.hostname || proxy.username || proxy.password || proxy.pathname !== '/' || proxy.search || proxy.hash) return undefined
    return proxy.origin
  } catch { return undefined }
}

/** Adapt an existing fixed system HTTP proxy for SDK subprocesses without changing global settings. */
export function systemProxyEnvironment(env: NodeJS.ProcessEnv, routes: ProxyRoutes): NodeJS.ProcessEnv {
  if (['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'].some((key) => env[key]?.trim())) return {}
  const proxy = httpProxy(routes.preflight)
  if (!proxy || httpProxy(routes.publicWeb) !== proxy) return {}
  const directModel = routes.model.trim().toUpperCase() === 'DIRECT'
  if (!directModel && httpProxy(routes.model) !== proxy) return {}
  const bypass = new Set((env.NO_PROXY ?? env.no_proxy ?? '').split(',').map((entry) => entry.trim()).filter(Boolean))
  for (const host of ['localhost', '127.0.0.1', '::1']) bypass.add(host)
  if (directModel) {
    try { bypass.add(new URL(env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').hostname) } catch { return {} }
  }
  return { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: [...bypass].join(',') }
}
