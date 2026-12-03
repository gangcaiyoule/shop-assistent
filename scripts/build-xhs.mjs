import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'

// Reproducible local compatibility build; never modify the user's Go module cache.
const root = resolve(import.meta.dirname, '..')
const sourceArg = process.argv.indexOf('--source')
const source = resolve(sourceArg >= 0 ? process.argv[sourceArg + 1] : join(root, 'output/xhs-build/source'))
const commit = '795641f9ef051d8514b0ded54caf5a1658ce01b2'
const version = 'v2.8.0-dianzhi.1'
async function run(command, args, cwd = source) {
  return new Promise((resolve, reject) => {
    let output = ''
    const process = spawn(command, args, { cwd, windowsHide: true, env: { ...globalThis.process.env, CGO_ENABLED: '0' } })
    process.stdout.on('data', data => { output += data; globalThis.process.stdout.write(data) })
    process.stderr.on('data', data => globalThis.process.stderr.write(data))
    process.once('error', reject)
    process.once('exit', code => code === 0 ? resolve(output.trim()) : reject(new Error(`${command} exited ${code}`)))
  })
}
try { await access(join(source, 'go.mod')) } catch {
  await mkdir(resolve(source, '..'), { recursive: true })
  await run('git', ['clone', '--depth', '1', '--branch', 'v2.8.0', 'https://github.com/xpzouying/xiaohongshu-mcp.git', source], root)
}
if (await run('git', ['rev-parse', 'HEAD']) !== commit) throw new Error('Unexpected upstream source commit')
await run('go', ['mod', 'vendor'])
const moduleDirectory = join(source, 'vendor/github.com/xpzouying/headless_browser')
const original = join(moduleDirectory, 'headless_browser.go')
const sourceText = await readFile(original, 'utf8')
const target = 'l := launcher.New().'
if (sourceText.split(target).length !== 2) throw new Error('Upstream browser launcher changed; review the patch')
const patchRoot = join(root, 'output/xhs-build/overlay')
await mkdir(patchRoot, { recursive: true })
const patched = join(patchRoot, 'headless_browser.go')
await writeFile(patched, sourceText.replace(target, 'l := launcher.New().Leakless(false).'))
const overlay = join(patchRoot, 'overlay.json')
await writeFile(overlay, JSON.stringify({ Replace: { [original]: patched } }))
const out = join(root, 'resources/xiaohongshu', version, 'xiaohongshu-mcp-windows-amd64.exe')
await mkdir(resolve(out, '..'), { recursive: true })
await run('go', ['build', '-overlay', overlay, '-trimpath', '-ldflags', `-s -w -buildid= -X main.version=${version}`, '-o', out, '.'])
const sha256 = createHash('sha256').update(await readFile(out)).digest('hex')
await copyFile(join(moduleDirectory, 'LICENSE'), join(root, 'resources/xiaohongshu/headless-browser.LICENSE'))
const expected = /export const XHS_SHA256 = '([a-f0-9]+)'/.exec(await readFile(join(root, 'desktop/xiaohongshu-runtime.mts'), 'utf8'))?.[1]
if (expected && sha256 !== expected) throw new Error('Compatibility build checksum differs; review toolchain and source before updating the pin')
console.log(JSON.stringify({ version, sha256, out }))
