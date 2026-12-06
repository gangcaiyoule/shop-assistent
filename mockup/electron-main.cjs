const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

const out = path.join(__dirname, 'shots')
fs.mkdirSync(out, { recursive: true })
const logFile = path.join(__dirname, 'run.log')
fs.writeFileSync(logFile, '')
const log = (...parts) => fs.appendFileSync(logFile, parts.join(' ') + '\n')

process.on('uncaughtException', (error) => {
  log('UNCAUGHT', error && error.stack)
  app.exit(1)
})

app.commandLine.appendSwitch('force-device-scale-factor', '2')

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const TARGET_W = 1440
const TARGET_H = 900

async function save(win, name, rect) {
  const image = rect ? await win.webContents.capturePage(rect) : await win.webContents.capturePage()
  fs.writeFileSync(path.join(out, name), image.toPNG())
  log('wrote', name, JSON.stringify(image.getSize()))
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    useContentSize: true,
    frame: false,
    show: true,
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, sandbox: true, offscreen: true },
  })

  await win.loadFile(path.join(__dirname, 'shell.html'))

  for (let i = 0; i < 4; i++) {
    const [cw, ch] = win.getContentSize()
    const vw = await win.webContents.executeJavaScript('window.innerWidth')
    if (vw === TARGET_W) break
    const vh = await win.webContents.executeJavaScript('window.innerHeight')
    win.setContentSize(Math.round((cw * TARGET_W) / vw), Math.round((ch * TARGET_H) / vh))
    await wait(250)
  }
  await wait(1000)

  const js = (code) => win.webContents.executeJavaScript(code)

  await js("document.documentElement.className = ''")
  await wait(300)
  await save(win, 'lantern-shell-light.png')

  await js("document.documentElement.className = 'theme-dark'")
  await wait(300)
  await save(win, 'lantern-shell-dark.png')

  await js("document.documentElement.className = 'mode-thread'")
  await wait(300)
  await save(win, 'lantern-thread-light.png')

  await js("document.documentElement.className = ''")
  await wait(300)
  await save(win, 'lantern-header-detail.png', { x: 0, y: 0, width: 820, height: 214 })

  log('done')
  app.exit(0)
}).catch((error) => {
  log('FAILED', error && error.stack)
  app.exit(1)
})
