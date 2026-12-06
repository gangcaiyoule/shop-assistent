import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const packageRoot = join(root, 'release', 'win-unpacked')
if (!process.argv.includes('--packaged-child')) {
  const { stdout } = await promisify(execFile)(join(packageRoot, 'Lantern.exe'), [fileURLToPath(import.meta.url), '--packaged-child'], {
    cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 40_000,
  })
  assert.match(stdout, /PASS packaged/)
  process.stdout.write(stdout)
} else {
  const { createResearchPlaywright } = await import(pathToFileURL(join(packageRoot, 'resources', 'app', 'desktop-dist', 'research-playwright.mjs')).href)
  const directory = await mkdtemp(join(tmpdir(), 'shop-suning-packaged-'))
  const runtime = createResearchPlaywright(directory, { headless: true })
  try {
    await runtime.withPage(AbortSignal.timeout(25_000), async (page) => {
      await page.route('**/*', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>offline packaged runtime</h1>' }))
      await page.goto('https://product.suning.com/0000000000/1.html')
      assert.equal(await page.locator('h1').innerText(), 'offline packaged runtime')
    })
    console.log('PASS packaged Electron Node -> bundled playwright-core -> isolated offline Chrome page')
  } finally {
    await runtime.dispose()
    assert.equal(dirname(directory), resolve(tmpdir()))
    await rm(directory, { recursive: true, force: true })
  }
}
