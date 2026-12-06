const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

const out = path.join(__dirname, '..', '..', 'design-preview', 'xianyu')
fs.mkdirSync(out, { recursive: true })

app.commandLine.appendSwitch('force-device-scale-factor', '2')

const pages = ['accounts', 'qr', 'items', 'reply', 'orders']
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    useContentSize: true,
    frame: false,
    show: true,
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, sandbox: true },
  })

  const target = { w: 1440, h: 900 }
  await win.loadFile(path.join(__dirname, 'index.html'))
  await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)')
  await wait(400)

  for (let i = 0; i < 5; i++) {
    const view = await win.webContents.executeJavaScript('({ w: innerWidth, h: innerHeight })')
    if (view.w === target.w && view.h === target.h) break
    const [cw, ch] = win.getContentSize()
    win.setContentSize(Math.round((cw * target.w) / view.w), Math.round((ch * target.h) / view.h))
    await wait(260)
  }
  await wait(500)

  const size = await win.webContents.executeJavaScript('({ w: innerWidth, h: innerHeight })')
  console.log('viewport', size.w, size.h)
  console.log('font', await win.webContents.executeJavaScript('getComputedStyle(document.body).fontFamily'))

  for (const page of pages) {
    await win.webContents.executeJavaScript(`document.body.dataset.page = '${page}'`)
    await wait(280)
    const image = await win.webContents.capturePage()
    const file = path.join(out, `${page}.png`)
    fs.writeFileSync(file, image.toPNG())
    console.log('wrote', file, image.getSize())
  }

  app.exit(0)
}).catch((error) => {
  console.error(error)
  app.exit(1)
})
