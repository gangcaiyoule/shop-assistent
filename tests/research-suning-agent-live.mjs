import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { createSuningDecider } from '../desktop-dist/research-browser-agent.mjs'
import { prepareShell } from '../desktop-dist/shell-environment.mjs'

if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
  console.log('SKIP: model credentials not configured')
  process.exit(0)
}
const directory = await mkdtemp(join(tmpdir(), 'shop-suning-decider-'))
await mkdir(join(directory, 'agent'))
try {
  const decide = createSuningDecider({ workspace: directory, configDir: join(directory, 'agent'), env: await prepareShell(directory) })
  const result = await decide({ task: 'comments', step: 0, loadedCount: 0, candidates: [{ id: '17', label: '评价（1000+）', action: 'open_reviews' }] }, AbortSignal.timeout(45_000))
  assert.deepEqual(result, { action: 'click', candidateId: '17' })
  console.log('PASS real model -> bounded, tool-free page decision -> validated candidate; no platform requests')
} finally {
  assert.equal(dirname(directory), resolve(tmpdir()))
  await rm(directory, { recursive: true, force: true })
}
