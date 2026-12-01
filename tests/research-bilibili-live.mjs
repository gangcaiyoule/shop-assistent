import { createResearchService } from '../desktop-dist/research-service.mjs'
import { createOpenCliRuntime } from '../desktop-dist/research-runtime.mjs'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Opt-in live probe. Uses one already connected browser, never imports cookies,
// logs in, restarts the daemon or retries a login/risk/rate-limit gate.
const directory = await mkdtemp(join(tmpdir(), 'shop-bilibili-live-'))
const runtime = createOpenCliRuntime(directory)
const connection = await runtime.run(['profile', 'list'], { timeout: 10_000 })
const profiles = connection.profiles.filter(profile => profile.connected)
if (profiles.length !== 1 || connection.daemonStale) throw new Error('请仅连接一个已授权的 OpenCLI 浏览器，并确认连接服务版本可用。')
const service = createResearchService(directory)
const results = []
const query = process.env.BILIBILI_TEST_QUERY ?? '商用咖啡机 评测'
function report(result) {
  results.push(result)
  const source = result.sourceResults[0]
  console.log(JSON.stringify({ action: result.action, status: result.status, error: source.error, returnedCount: source.returnedCount, scope: source.scope, titles: result.action === 'search' ? source.items.map(item => item.title) : undefined }))
}
try {
  await service.command({ method: 'bind', source: 'bilibili', profileId: profiles[0].contextId })
  const search = await service.execute({ action: 'search', sources: ['bilibili'], kind: 'video', query, limit: 2 }, new AbortController().signal)
  report(search)
  const first = search.sourceResults[0].items[0]
  if (first) {
    for (const action of ['read', 'comments', 'subtitle']) {
      const result = await service.execute({ action, sources: ['bilibili'], kind: 'video', target: first.refId, ...(action !== 'read' ? { limit: 3 } : {}) }, new AbortController().signal)
      report(result)
      if (result.sourceResults[0].error) break
    }
  }
  const output = resolve(import.meta.dirname, '../output/bilibili-live')
  await mkdir(output, { recursive: true })
  await writeFile(join(output, 'results.json'), JSON.stringify({ at: new Date().toISOString(), query, results }, null, 2))
  if (results.some(result => result.status === 'failed')) process.exitCode = 1
} finally {
  await service.dispose()
}
