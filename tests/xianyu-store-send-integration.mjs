// Actual service -> actual browser adapter -> synthetic site's custom div send control.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { researchBrowserExecutable } from '../desktop-dist/research-browser.mjs'
import { createStoreBrowser } from '../desktop-dist/xianyu-store-browser.mjs'
import { createStoreService } from '../desktop-dist/xianyu-store-service.mjs'
const profile = await mkdtemp(join(tmpdir(), 'shop-send-integrated-'))
const browser = await chromium.launch({ executablePath: researchBrowserExecutable(), headless: true })
let service, page, first = true
const html = `<header><span class="userName--test">测试店主</span></header><aside class="conversation-list--test"><div class="conversation-item--test conversation-item-active--test"><img src="https://example.invalid/avatar.png"><span data-nickname>测试顾客</span></div></aside><main class="chat-main--test"><div class="message-topbar--test"><span data-peer-name>测试顾客</span><a href="https://www.goofish.com/item?id=123">商品</a></div><div id="messages"><div class="message-row--test"><div class="message-text--test message-text-left--test">你好</div></div></div><div class="sendbox--test"><textarea></textarea><div class="sendbox-bottom--test"><div class="button--UXYtLCdD" onclick="sendReply()"><span>发送</span></div></div></div></main><script>window.clicks=0;function sendReply(){window.clicks++;const row=document.createElement('div');row.className='message-row--test';const text=document.createElement('div');text.className='message-text--test message-text-right--test';text.textContent=document.querySelector('textarea').value;row.append(text);const receipt=document.createElement('span');receipt.className='read-status-text--test';receipt.textContent='未读';row.append(receipt);document.querySelector('#messages').append(row);document.querySelector('textarea').value='';}</script>`
async function until(f) { for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 25)) } throw Error('integration timed out') }
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const runtime = { connected: () => true, async openLogin() {}, async withPage(signal, callback) { page = await context.newPage(); await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })); const close = () => void page.close(); signal.addEventListener('abort', close, { once: true }); try { return await callback(page) } finally { signal.removeEventListener('abort', close); await page.close().catch(() => {}) } } }
  service = createStoreService(profile, { browser: createStoreBrowser(runtime, { settleMs: 0 }), intervalMs: 25, decide: async () => { if (first) { first = false; return { action: 'handoff', reason: '合成测试先验证人工回复' } } return { action: 'reply', text: '您好，售价1元。', offerPrice: 1, intent: 'question', basis: '商品售价' } } })
  await service.command({ method: 'save', config: { products: [{ itemId: '123', title: '测试商品', enabled: true, price: 1, floorPrice: 1, facts: '测试商品', shipping: '无', dispatch: '人工核实', instructions: '' }], intervalSeconds: 15 } })
  await service.command({ method: 'start' })
  const human = await until(async () => { const s = await service.command({ method: 'status' }); return s.conversations[0]?.mode === 'human' && s })
  const key = human.conversations[0].key
  const sent = await service.command({ method: 'send', key, text: '人工发送测试' })
  assert.ok(sent.records.some(r => r.text === '人工发送测试' && r.status === 'confirmed' && r.basis === '店主手动回复'))
  await service.command({ method: 'takeover', key, human: false })
  await page.locator('#messages').evaluate(el => { const row = document.createElement('div'); row.className = 'message-row--test'; const text = document.createElement('div'); text.className = 'message-text--test message-text-left--test'; text.textContent = '多少钱？'; row.append(text); el.append(row) })
  await until(async () => (await service.command({ method: 'status' })).records.some(r => r.text === '您好，售价1元。' && r.status === 'confirmed'))
  assert.equal(await page.evaluate(() => window.clicks), 2)
  console.log('PASS: real service/browser integration confirms one manual and one automatic reply through custom div send control, no real platform traffic.')
} finally { await service?.dispose(); await browser.close(); await rm(profile, { recursive: true, force: true }) }
