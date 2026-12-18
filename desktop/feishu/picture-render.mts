import { BrowserWindow, type NativeImage } from 'electron'

const CSS_WIDTH = 900
const SCALE = 2
const DEVICE_WIDTH = CSS_WIDTH * SCALE
const MAX_CSS_HEIGHT = 2200

/**
 * Feishu cannot render HTML, so diagrams are rasterized here. The page runs sandboxed
 * with a CSP that blocks scripts and network access; only inline styles are allowed.
 *
 * Rendering uses an offscreen window: `capturePage()` and CDP screenshots both stall
 * when the app is minimized or fully occluded, while offscreen frames keep arriving.
 */
function documentFor(html: string): string {
  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'"
  return `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<style>html,body{margin:0;padding:0}body{padding:20px;box-sizing:border-box;font:14px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#202124;background:#fff;overflow-wrap:anywhere}`
    + `*,*::before,*::after{box-sizing:border-box}svg{max-width:100%;height:auto}pre{white-space:pre-wrap}table{max-width:100%}</style>`
    + `</head><body>${html}</body></html>`
}

export async function renderPicturePng(html: string): Promise<Buffer> {
  if (!html.trim()) throw new Error('图解内容为空。')
  if (html.length > 120_000) throw new Error('图解内容过大，无法发送。')
  const window = new BrowserWindow({
    show: false,
    width: DEVICE_WIDTH,
    height: 800,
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
    window.webContents.setZoomFactor(SCALE)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(documentFor(html)))
    const measured = Number(await window.webContents.executeJavaScript('Math.ceil(document.body.getBoundingClientRect().height)'))
    const height = Math.min(MAX_CSS_HEIGHT, Math.max(120, Number.isFinite(measured) ? measured : 320))
    window.setContentSize(DEVICE_WIDTH, height * SCALE)
    // The first offscreen frame often predates the resize; wait for one at the final size.
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const size = latest?.getSize()
      if (size && size.width >= DEVICE_WIDTH && size.height >= height * SCALE) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    if (!latest) throw new Error('图解渲染没有产生画面。')
    // The offscreen surface is a couple of pixels wider/taller than the content box.
    return latest.crop({ x: 0, y: 0, width: DEVICE_WIDTH, height: height * SCALE }).toPNG()
  } finally {
    window.destroy()
  }
}
