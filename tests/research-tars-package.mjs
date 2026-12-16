import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import { access } from 'node:fs/promises'

// Explicit real-model probe in the packaged Electron Node runtime. Browser and
// Tarko imports resolve from resources/app, never the development node_modules.
const packageRoot = resolve(process.argv[2] || 'output/tars-package/win-unpacked')
await access(resolve(packageRoot, 'resources/tarko/LICENSE'))
const { stdout } = await promisify(execFile)(resolve(packageRoot, 'Lantern.exe'), [resolve('tests/research-tars-live.mjs')], {
  cwd: resolve('.'), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SHOP_TARS_PACKAGE_DIR: packageRoot },
  windowsHide: true, timeout: 110000,
})
assert.match(stdout, /PASS hybrid/)
assert.match(stdout, /PASS visual/)
process.stdout.write(stdout)
console.log('PASS packaged Electron + bundled Tarko/OpenAI/Playwright + real-model hybrid/visual loop.')
