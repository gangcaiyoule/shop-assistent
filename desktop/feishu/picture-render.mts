import { BrowserWindow } from 'electron'

const CSS_WIDTH = 900
const SCALE = 2
const MAX_CSS_HEIGHT = 2200
const VIEWPORT_HEIGHT = 400

let renderer: BrowserWindow | undefined
let attached = false

/**
 * Feishu cannot render HTML, so diagrams are rasterized here. The page runs sandboxed
 * with a CSP that blocks scripts and network access; only inline styles are allowed.
 * `capturePage()` depends on the OS compositor and fails for hidden windows, so the
 * screenshot goes through the DevTools protocol, which renders without a visible surface.
 */
function documentFor(html: string): string {
  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'"
  return `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<style>html,body{margin:0;padding:0}body{padding:20px;box-sizing:border-box;font:14px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#202124;background:#fff;overflow-wrap:anywhere}`
    + `*,*::before,*::after{box-sizing:border-box}svg{max-width:100%;height:auto}pre{white-space:pre-wrap}table{max-width:100%}</style>`
    + `</head><body>${html}</body></html>`
}

function createRenderer(): BrowserWindow {
  const window = new BrowserWindow({
    show: false,
    width: CSS_WIDTH,
    height: VIEWPORT_HEIGHT,
    backgroundColor: '#ffffff',
    skipTaskbar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  return window
}

export async function renderPicturePng(html: string): Promise<Buffer> {
  if (!html.trim()) throw new Error('图解内容为空。')
  if (html.length > 120_000) throw new Error('图解内容过大，无法发送。')
  if (!renderer || renderer.isDestroyed()) {
    renderer = createRenderer()
    attached = false
  }
  await renderer.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(documentFor(html)))
  const measured = Number(await renderer.webContents.executeJavaScript('Math.ceil(document.body.getBoundingClientRect().height)'))
  const height = Math.min(MAX_CSS_HEIGHT, Math.max(120, Number.isFinite(measured) ? measured : 320))
  renderer.setContentSize(CSS_WIDTH, height)
  // Let the resize settle so the captured viewport matches the requested clip.
  await new Promise((resolve) => setTimeout(resolve, 200))
  if (!attached) {
    renderer.webContents.debugger.attach('1.3')
    await renderer.webContents.debugger.sendCommand('Page.enable')
    attached = true
  }
  // Chromium multiplies the clip scale by the display scale factor, so normalize it
  // to keep the delivered image at a predictable 2x resolution.
  const deviceScale = Number(await renderer.webContents.executeJavaScript('window.devicePixelRatio')) || 1
  const shot = await renderer.webContents.debugger.sendCommand('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    clip: { x: 0, y: 0, width: CSS_WIDTH, height, scale: SCALE / deviceScale },
  }) as { data?: string }
  if (!shot?.data) throw new Error('图解渲染结果为空。')
  return Buffer.from(shot.data, 'base64')
}

export function disposePictureRenderer(): void {
  if (renderer && !renderer.isDestroyed()) {
    try { if (attached) renderer.webContents.debugger.detach() } catch { /* Already detached. */ }
    renderer.destroy()
  }
  renderer = undefined
  attached = false
}
