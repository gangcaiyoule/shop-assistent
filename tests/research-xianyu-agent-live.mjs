import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { createXianyuDecider } from '../desktop-dist/research-browser-agent.mjs'
import { prepareShell } from '../desktop-dist/shell-environment.mjs'

const directory = await mkdtemp(join(tmpdir(), 'shop-xianyu-decider-'))
await mkdir(join(directory, 'agent'))
try {
  const decide = createXianyuDecider({ workspace: directory, configDir: join(directory, 'agent'), env: await prepareShell(directory) })
  const result = await decide({ task: 'search', step: 0, searchSubmitted: false, loadedCount: 0, requestedLimit: 5,
    candidates: [{ id: '0', label: '搜索闲鱼商品', action: 'search' }] }, AbortSignal.timeout(45_000))
  assert.deepEqual(result, { action: 'act', candidateId: '0' })
  console.log('PASS real model -> validated Xianyu page decision; no platform requests')
} finally {
  assert.equal(dirname(directory), resolve(tmpdir()))
  await rm(directory, { recursive: true, force: true })
}
