import { BrowserWindow, type NativeImage } from 'electron'

const CSS_WIDTH = 560
const MAX_CSS_HEIGHT = 4000
const VIEWPORT_HEIGHT = 800

/**
 * Feishu cannot render HTML, so diagrams are rasterized here. The page runs sandboxed
 * with a CSP that blocks scripts and network access; only inline styles are allowed.
 *
 * The layout width is fixed at 560 CSS px: the Feishu timeline shows images at roughly
 * that scale, so a wider layout would shrink the text. Rendering uses an offscreen
 * window because `capturePage()` stalls while the app is minimized or occluded.
 */
function documentFor(html: string): string {
  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'"
  return `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<style>html,body{margin:0;padding:0;overflow:hidden}`
    + `body{padding:16px;box-sizing:border-box;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#202124;background:#fff;overflow-wrap:anywhere}`
    + `::-webkit-scrollbar{display:none;width:0;height:0}`
    + `*,*::before,*::after{box-sizing:border-box}svg{max-width:100%;height:auto}pre{white-space:pre-wrap}table{max-width:100%}</style>`
    + `</head><body>${html}</body></html>`
}

export async function renderPicturePng(html: string): Promise<Buffer> {
  if (!html.trim()) throw new Error('图解内容为空。')
  if (html.length > 120_000) throw new Error('图解内容过大，无法发送。')
  const window = new BrowserWindow({
    show: false,
    width: CSS_WIDTH,
    height: VIEWPORT_HEIGHT,
    backgroundColor: '#ffffff',
    skipTaskbar: true,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  })
  try {
    let latest: NativeImage | undefined
    window.webContents.on('paint', (_event, _dirty, image) => { latest = image })
    window.webContents.setFrameRate(30)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(documentFor(html)))
    const deviceScale = Number(await window.webContents.executeJavaScript('devicePixelRatio')) || 1
    const measured = Number(await window.webContents.executeJavaScript('Math.ceil(document.body.getBoundingClientRect().height)'))
    const height = Math.min(MAX_CSS_HEIGHT, Math.max(120, Number.isFinite(measured) ? measured : 320))
    // The width never changes, so the measured layout stays valid; only the height is
    // resized to the content, which keeps the captured image free of blank space.
    window.setContentSize(CSS_WIDTH, height)
    const targetWidth = Math.round(CSS_WIDTH * deviceScale)
    const targetHeight = Math.round(height * deviceScale)
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const size = latest?.getSize()
      if (size && size.width >= targetWidth && size.height >= targetHeight) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    if (!latest) throw new Error('图解渲染没有产生画面。')
    return latest.crop({ x: 0, y: 0, width: targetWidth, height: targetHeight }).toPNG()
  } finally {
    window.destroy()
  }
}
