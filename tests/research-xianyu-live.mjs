import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { createResearchService } from '../desktop-dist/research-service.mjs'
import { createResearchPlaywright } from '../desktop-dist/research-playwright.mjs'
import { createXianyuDecider } from '../desktop-dist/research-browser-agent.mjs'
import { prepareShell } from '../desktop-dist/shell-environment.mjs'

// Explicit manual acceptance harness. Uses its own local profile, never the
// user's daily browser. Output contains evidence, never cookies or raw HTML.
const output = resolve(import.meta.dirname, '../output/xianyu-live')
await mkdir(output, { recursive: true })
const browser = createResearchPlaywright(join(output, 'profile'), { source: 'xianyu' })
const service = createResearchService(join(output, 'profile'), { xianyuBrowser: browser })
const controller = new AbortController()
process.once('SIGINT', () => controller.abort())
const readline = createInterface({ input: process.stdin, output: process.stdout })
const records = []
try {
  await service.command({ method: 'login', source: 'xianyu' })
  if (process.argv.includes('--login')) await readline.question('请在闲鱼专用 Chrome 中本人完成登录，完成后按回车继续验收：')
  let decide
  if (process.argv.includes('--ai')) {
    const configDir = join(output, 'agent')
    await mkdir(configDir, { recursive: true })
    decide = createXianyuDecider({ workspace: output, configDir, env: await prepareShell(output) })
  }
  async function run(input) {
    const result = await service.execute(input, controller.signal, true, undefined, decide)
    records.push({ input, result })
    const source = result.sourceResults[0]
    console.log(JSON.stringify({ action: input.action, status: result.status, count: source.returnedCount, error: source.error?.code }))
    return source
  }
  const search = await run({ action: 'search', sources: ['xianyu'], kind: 'product', query: '商用制冰机', limit: 5 })
  if (search.status === 'success' && search.items.length) await run({ action: 'read', sources: ['xianyu'], kind: 'product', target: search.items[0].refId })
  await writeFile(join(output, 'results.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), mode: decide ? 'ai' : 'deterministic-fallback', records }, null, 2), 'utf8')
  if (records.some(row => row.result.status !== 'success')) process.exitCode = 2
  console.log('已保存 output/xianyu-live/results.json。')
  if (process.argv.includes('--keep-open')) await readline.question('按回车关闭验收浏览器：')
} finally {
  readline.close()
  await service.dispose()
}
