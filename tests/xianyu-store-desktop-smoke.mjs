import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..'), profile = await mkdtemp(join(tmpdir(), 'shop-store-ui-'))
const output = join(root, 'output/xianyu-store'); await mkdir(output, { recursive: true }); await mkdir(join(profile, 'xianyu-store'))
const at = new Date().toISOString()
const product = { itemId: '123', title: '徕芬 SE 高速吹风机', price: 150, floorPrice: 130, facts: '白色，九成新，配件齐全，功能正常。机身有一处轻微划痕，已在商品图中展示。', shipping: '江浙沪包邮，其他地区另议', dispatch: '付款后 2 天内', instructions: '语气自然简洁，不主动降价。', enabled: true }
const conversation = { key: 'synthetic-customer', name: '小林同学', itemId: '123', unread: false, mode: 'auto', updatedAt: at, messages: [
  { key: 'b1', direction: 'buyer', text: '你好，这个吹风机还在吗？配件齐全吗？' },
  { key: 's1', direction: 'seller', text: '在的，配件齐全，功能正常。机身有一处轻微划痕，商品图里有拍到。', delivery: 'confirmed' },
  { key: 'b2', direction: 'buyer', text: '那杭州可以包邮吗？' },
  { key: 's2', direction: 'seller', text: '可以的，杭州在包邮范围内。付款后两天内发出。', delivery: 'confirmed' },
] }
await writeFile(join(profile, 'xianyu-store/state.json'), JSON.stringify({ version: 1, config: { products: [product], intervalSeconds: 15 }, account: '测试店铺（合成资料）', conversations: [conversation], handled: { 'synthetic-customer': ['b2'] }, records: [{ id: 'r1', at, conversationKey: conversation.key, customer: conversation.name, action: 'reply', status: 'confirmed', text: conversation.messages[3].text, basis: '商品运费与发货规则' }] }))
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
let app
const errors = []
try {
  app = await _electron.launch({ executablePath: electron, args: [root, '--user-data-dir=' + profile], env, timeout: 40_000 })
  const page = await app.firstWindow(); page.on('pageerror', e => errors.push(e.message))
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '闲鱼托管', exact: true }).click()
  const surface = page.getByRole('region', { name: '闲鱼托管', exact: true })
  await surface.getByRole('heading', { name: '小林同学' }).waitFor()
  assert.equal(await surface.getByRole('button', { name: '开启托管', exact: true }).isEnabled(), true)
  await surface.getByRole('button', { name: '接手会话', exact: true }).click()
  await surface.getByRole('button', { name: '交回 AI', exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'inbox.png') })
  await surface.getByRole('radio', { name: /商品与规则/ }).click()
  const floor = surface.getByLabel('最低可接受价格（元）', { exact: true })
  await surface.getByLabel('付款后自动交付的文字（可选）', { exact: true }).fill('十八街')
  await floor.fill('180'); await surface.getByRole('button', { name: '保存商品规则' }).click()
  await surface.getByText(/最低售价不能高于展示价格/).waitFor()
  await floor.fill('135'); await surface.getByRole('button', { name: '保存商品规则' }).click()
  await surface.getByText('商品规则已保存，后续新回复将使用这些规则。').waitFor()
  const saved = await page.evaluate(() => window.shopDesktop.xianyuStore.command({ method: 'status' }))
  assert.equal(saved.config.products[0].floorPrice, 135); assert.equal(saved.state, 'stopped')
  assert.equal(saved.config.products[0].deliveryText, '十八街')
  await surface.getByRole('button', { name: '检查消息页（不发送）', exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'rules.png') })
  await surface.getByRole('radio', { name: '执行记录', exact: true }).click()
  await surface.getByText('商品运费与发货规则', { exact: false }).waitFor()
  await page.screenshot({ path: join(output, 'history.png') })
  for (const width of [960, 680, 440]) {
    await page.setViewportSize({ width, height: 900 })
    await surface.getByRole('radio', { name: '接待会话', exact: false }).click()
    const overflow = await surface.evaluate(el => el.scrollWidth > el.clientWidth + 1)
    assert.equal(overflow, false, `surface overflow at ${width}`)
    await page.screenshot({ path: join(output, `inbox-${width}.png`) })
  }
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await surface.getByRole('heading', { name: '小林同学' }).waitFor()
  await surface.getByRole('button', { name: '打开助手', exact: true }).click()
  const assistant = page.getByRole('dialog'); await assistant.waitFor()
  await assistant.getByRole('button', { name: '收起助手', exact: true }).click()
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await surface.getByRole('heading', { name: '小林同学' }).waitFor()
  assert.equal((await page.evaluate(() => window.shopDesktop.xianyuStore.command({ method: 'status' }))).conversations[0].key, conversation.key)
  assert.deepEqual(errors, [])
  console.log('PASS: actual Electron IPC, persisted rule validation, takeover, history, 1440/960/680/440 layouts, sidebar collapse and assistant reopen preserve selection. Synthetic records only; no website traffic or messages.')
} finally { await app?.close() }
