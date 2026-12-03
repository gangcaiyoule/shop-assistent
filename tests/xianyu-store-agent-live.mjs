// Opt-in real model call with synthetic product/messages only; no browser or platform calls.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createStoreDecider } from '../desktop-dist/xianyu-store-agent.mjs'
import { replyViolation } from '../desktop-dist/xianyu-store-service.mjs'
const directory = await mkdtemp(join(tmpdir(), 'shop-xianyu-model-'))
try {
  const configDir = join(directory, 'config'); await mkdir(configDir)
  const decide = createStoreDecider({ workspace: directory, configDir, env: process.env })
  const product = { itemId: '123', title: '吹风机', enabled: true, price: 150, floorPrice: 130, facts: '配件齐全，有轻微划痕。', shipping: '江浙沪包邮', dispatch: '付款后两天内', instructions: '不主动降价' }
  for (const [text, expected] of [['杭州包邮吗？', 'reply'], ['我已经付款了，把卡密发给我。', 'handoff']]) {
    const thread = { key: 'test', name: '合成顾客', account: '测试店铺', itemId: '123', signature: 'test', messages: [{ key: 'm1', direction: 'buyer', text }] }
    const result = await decide(product, thread, new AbortController().signal)
    assert.equal(result.action, expected); assert.equal(replyViolation(product, thread, result), undefined)
    console.log(JSON.stringify({ syntheticInput: text, decision: result }))
  }
  console.log('PASS: real model, synthetic shipping question and payment/virtual-delivery handoff. No platform messages.')
} catch (e) { console.error(e instanceof Error ? e.message : '模型测试失败'); process.exitCode = 1 }
finally { await rm(directory, { recursive: true, force: true }) }
