import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { createResearchService } from '../desktop-dist/research-service.mjs'
import { createResearchPlaywright } from '../desktop-dist/research-playwright.mjs'
import { createSuningDecider } from '../desktop-dist/research-browser-agent.mjs'
import { prepareShell } from '../desktop-dist/shell-environment.mjs'

// Explicit opt-in live check, separate from the offline test suite. Uses its
// own persistent profile and never reads a person's normal Chrome profile.
const root = resolve(import.meta.dirname, '..')
const output = join(root, 'output', 'suning-live')
const profile = join(output, 'profile')
await mkdir(output, { recursive: true })
const browser = createResearchPlaywright(profile)
let inspection = 0
const inspectingBrowser = { ...browser, async withPage(signal, task) {
  return browser.withPage(signal, async (page) => {
    try { return await task(page) }
    finally {
      if (process.argv.includes('--inspect') && new URL(page.url()).hostname === 'product.suning.com') {
        const structure = await page.evaluate(() => ({
          controls: [...document.querySelectorAll('a,button,[role="tab"]')].filter(el => el instanceof HTMLElement && el.getClientRects().length && /^(?:商品详情|包装及参数|评价|买家评价|用户评价|商品评价|查看全部评论|全部评价)/.test(el.innerText.trim())).slice(0, 20).map(el => ({ text: el.innerText.slice(0, 100), tag: el.tagName, id: el.id, class: el.className, href: (el.getAttribute('href') || '').split('?')[0], parentId: el.parentElement?.id, parentClass: el.parentElement?.className })),
          prices: [...document.querySelectorAll('#mainPrice, #promotionPrice, .mainprice')].map(el => ({ tag: el.tagName, id: el.id, class: el.className, text: el.innerText.slice(0, 200), children: [...el.children].slice(0, 12).map(c => ({ tag: c.tagName, id: c.id, class: c.className, text: c.innerText.slice(0, 100) })) })),
          reviews: [...document.querySelectorAll('[id*="review"], [class*="rv-"], [id*="comment"], [class*="comment"]')].filter(el => el instanceof HTMLElement && el.getClientRects().length).slice(0, 35).map(el => ({ tag: el.tagName, id: el.id, class: el.className, text: el.innerText.slice(0, 500), children: [...el.children].slice(0, 8).map(c => ({ tag: c.tagName, class: c.className })) })),
        })).catch(() => undefined)
        if (structure) await writeFile(join(output, 'structure-' + (++inspection) + '.json'), JSON.stringify(structure, null, 2), 'utf8')
      }
    }
  })
} }
const service = createResearchService(profile, { browser: inspectingBrowser })
const controller = new AbortController()
process.once('SIGINT', () => controller.abort())
const records = []
let readline
try {
  await service.command({ method: 'login', source: 'suning' })
  if (process.argv.includes('--login')) {
    readline = createInterface({ input: process.stdin, output: process.stdout })
    await readline.question('请在苏宁专用 Chrome 中本人完成登录，完成后按回车继续验收：')
  }
  let decide
  if (process.argv.includes('--ai')) {
    if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) throw Error('AI 验收需要模型配置，请使用 Node --env-file 指定本人的本地配置文件。')
    const configDir = join(output, 'agent')
    await mkdir(configDir, { recursive: true })
    const modelDecide = createSuningDecider({ workspace: output, configDir, env: await prepareShell(output) })
    decide = async (observation, signal) => {
      const decision = await modelDecide(observation, signal)
      if (process.argv.includes('--inspect')) console.log(JSON.stringify({ browserStep: observation.step, candidates: observation.candidates, decision }))
      return decision
    }
  }
  async function run(input) {
    const result = await service.execute(input, controller.signal, true, decide)
    records.push({ input, result })
    const source = result.sourceResults[0]
    console.log(JSON.stringify({ action: input.action, status: result.status, count: source.returnedCount, error: source.error?.code }))
    return source
  }
  const search = await run({ action: 'search', sources: ['suning'], kind: 'product', query: '商用制冰机', limit: 5 })
  if (search.status === 'success' && search.items.length) {
    const target = search.items[0].refId
    const detail = await run({ action: 'read', sources: ['suning'], kind: 'product', target })
    // A gate stops this attempt. Do not keep requesting the site with a new route.
    if (detail.status === 'success') await run({ action: 'comments', sources: ['suning'], kind: 'product', target, limit: 10 })
  }
  await writeFile(join(output, 'results.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), records }, null, 2), 'utf8')
  if (records.some(({ result }) => result.status !== 'success')) process.exitCode = 2
  console.log('已保存 output/suning-live/results.json；仅记录实际取得的资料和结构化失败。')
  if (process.argv.includes('--keep-open')) {
    readline ??= createInterface({ input: process.stdin, output: process.stdout })
    await readline.question('浏览器会话已保留；完成本轮核对后按回车关闭：')
  }
} finally {
  readline?.close()
  await service.dispose()
}
