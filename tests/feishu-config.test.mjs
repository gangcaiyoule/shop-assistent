import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FeishuConfigStore, defaultFeishuConfig } from '../desktop-dist/feishu/config.mjs'

const cipher = (available = true) => ({
  available: () => available,
  encrypt: (value) => `enc:${Buffer.from(value, 'utf8').toString('base64')}`,
  decrypt: (value) => {
    if (value === 'enc:broken' || !value.startsWith('enc:')) throw new Error('bad ciphertext')
    return Buffer.from(value.slice(4), 'base64').toString('utf8')
  },
})

async function fixture(t, available = true) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-feishu-config-'))
  const file = join(directory, 'feishu-channel.json')
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, file, store: new FeishuConfigStore(file, cipher(available)) }
}

test('missing config file reads as unconfigured defaults', async (t) => {
  const { store } = await fixture(t)
  assert.deepEqual(await store.read(), defaultFeishuConfig())
})

test('damaged config file does not throw', async (t) => {
  const { file, store } = await fixture(t)
  await writeFile(file, '{ not json', 'utf8')
  assert.deepEqual(await store.read(), defaultFeishuConfig())
})

test('round-trips plain fields and encrypted secret', async (t) => {
  const { file, store } = await fixture(t)
  const encoded = store.encode('app-secret-value')
  assert.equal(encoded.secretEncrypted, true)
  assert.notEqual(encoded.secret, 'app-secret-value')

  const config = { ...defaultFeishuConfig(), enabled: true, appId: 'cli_0123456789abcdef', ...encoded, allowedOpenIds: ['ou_1234567890abcdef'] }
  await store.write(config)

  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.secretEncrypted, true)
  assert.equal(saved.appId, 'cli_0123456789abcdef')
  const loaded = await store.read()
  assert.deepEqual(loaded, config)
  assert.equal(store.secret(loaded), 'app-secret-value')
})

test('falls back to plaintext when system encryption is unavailable', async (t) => {
  const { store } = await fixture(t, false)
  const encoded = store.encode('app-secret-value')
  assert.deepEqual(encoded, { secret: 'app-secret-value', secretEncrypted: false })
  assert.equal(store.secret({ ...defaultFeishuConfig(), ...encoded }), 'app-secret-value')
})

test('a secret that cannot be decrypted is treated as missing', async (t) => {
  const { store } = await fixture(t)
  const config = { ...defaultFeishuConfig(), secret: 'enc:broken', secretEncrypted: true }
  assert.equal(store.secret(config), '')
})
