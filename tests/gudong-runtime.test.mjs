import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createGudongRuntime } from '../desktop-dist/gudong-runtime.mjs'
import { gudongCommandSchema } from '../desktop-dist/gudong-contract.js'

const root = resolve(import.meta.dirname, '..')
const ready = existsSync(join(root, '.gudong-venv/dianzhi-ready.json'))
const exec = promisify(execFile)
async function until(runtime, state) {
  const deadline = Date.now() + 65_000
  while (Date.now() < deadline) {
    const snapshot = await runtime.command({ method: 'status' })
    if (snapshot.state === state) return snapshot
    if (snapshot.state === 'error') throw new Error(snapshot.message)
    await delay(100)
  }
  throw new Error('Timed out waiting for ' + state)
}
async function session(runtime) {
  const result = await runtime.command({ method: 'session' })
  const response = await fetch(result.sessionUrl)
  assert.equal(response.status, 200)
  const html = await response.text()
  const data = JSON.parse(html.match(/const s=(.*?);localStorage/)[1])
  return { origin: result.url, ticketUrl: result.sessionUrl, headers: { Authorization: 'Bearer ' + data.token } }
}

test('IPC accepts only service lifecycle operations; old send/start payloads cannot invoke old engine', () => {
  assert.equal(gudongCommandSchema.safeParse({ method: 'start' }).success, true)
  for (const input of [{ method: 'send', text: 'hello' }, { method: 'start', account: '123' }, { method: 'session', url: 'https://example.com' }]) {
    assert.equal(gudongCommandSchema.safeParse(input).success, false)
  }
})

test('a fresh runtime reports setup requirements without creating or changing legacy trading data', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'gudong-missing-'))
  await mkdir(join(profile, 'managed-stores/xianyu'), { recursive: true })
  const legacy = join(profile, 'managed-stores/xianyu/state.json')
  await writeFile(legacy, '{"deliveryOrderIds":["123"]}')
  const runtime = createGudongRuntime(profile, { root: join(profile, 'not-installed') })
  t.after(async () => { await runtime.dispose(); await rm(profile, { recursive: true, force: true }) })
  assert.equal((await runtime.command({ method: 'status' })).state, 'not-installed')
  await assert.rejects(runtime.command({ method: 'start' }), /先准备/)
  await assert.rejects(runtime.command({ method: 'session' }), /先启动/)
  assert.equal(await readFile(legacy, 'utf8'), '{"deliveryOrderIds":["123"]}')
})

test('real pinned Python backend supports desktop sign-in, protected APIs, restart persistence and shutdown', { skip: !ready, timeout: 150_000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'gudong-integration-'))
  const runtime = createGudongRuntime(profile)
  t.after(async () => { await runtime.dispose(); await rm(profile, { recursive: true, force: true }) })
  await runtime.command({ method: 'start' })
  const running = await until(runtime, 'running')
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal((await fetch(running.url + '/dianzhi/health')).status, 401)
  assert.equal((await fetch(running.url + '/dianzhi/session', { method: 'POST' })).status, 401)
  assert.equal((await fetch(running.url + '/dianzhi/session', { method: 'POST', headers: { Origin: 'https://example.com' } })).status, 403)
  const signedIn = await session(runtime)
  assert.equal((await fetch(signedIn.ticketUrl)).status, 401, 'desktop ticket can only be consumed once')
  const verification = await fetch(running.url + '/verify', { headers: signedIn.headers }).then(r => r.json())
  assert.equal(verification.authenticated ?? verification.valid ?? verification.success, true)
  for (const path of ['/api/update/apply', '/api/update/restart']) {
    assert.equal((await fetch(running.url + path, { method: 'POST', headers: signedIn.headers })).status, 409, 'upstream cannot replace or restart a desktop-managed pinned engine')
  }
  for (const path of ['/cookies/details', '/api/chat/accounts', '/delivery-rules', '/api/orders', '/ai-reply-settings']) {
    const response = await fetch(running.url + path, { headers: signedIn.headers })
    assert.equal(response.status, 200, path)
  }
  assert.match(await fetch(running.url).then(r => r.text()), /static\/js\/app\.js/)
  const serviceOrigin = running.url
  await runtime.command({ method: 'stop' })
  assert.equal((await runtime.command({ method: 'status' })).state, 'stopped')
  await assert.rejects(fetch(serviceOrigin + '/health', { signal: AbortSignal.timeout(1000) }))

  // Seed a synthetic account directly into the isolated SQLite database. A
  // restart must pause it before creating the manager; never contact Xianyu.
  const directory = join(profile, 'gudong-xianyu')
  const source = join(directory, 'source/7dd6fc253b9c0e6dda3eca46fce9a9adfdebc9b8')
  const python = join(root, '.gudong-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  await exec(python, ['-c', "from db_manager import db_manager as d; u=d.get_user_by_username('admin'); d.save_cookie('paused-fixture','unb=123;',u['id']); d.save_cookie_status('paused-fixture',True)"], {
    cwd: source, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', SQL_LOG_ENABLED: 'false', DB_PATH: join(directory, 'data/xianyu_data.db') }, windowsHide: true,
  })
  await runtime.command({ method: 'start' }); await until(runtime, 'running')
  const restarted = await session(runtime)
  const accounts = await fetch(restarted.origin + '/cookies/details', { headers: restarted.headers }).then(r => r.json())
  assert.match(JSON.stringify(accounts), /paused-fixture/)
  const result = await exec(python, ['-c', "import os,sqlite3; c=sqlite3.connect(os.environ['DB_PATH']); assert c.execute(\"select enabled from cookie_status where cookie_id='paused-fixture'\").fetchone()[0]==0"], {
    env: { ...process.env, DB_PATH: join(directory, 'data/xianyu_data.db') }, windowsHide: true,
  })
  assert.equal(result.stderr, '')
})

test('backend exits when its owning desktop worker disappears without cleanup', { skip: !ready, timeout: 90_000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'gudong-parent-exit-'))
  const module = pathToFileURL(join(root, 'desktop-dist/gudong-runtime.mjs')).href
  const script = `import { createGudongRuntime } from ${JSON.stringify(module)};
    const runtime = createGudongRuntime(${JSON.stringify(profile)});
    await runtime.command({ method: 'start' });
    for (let i = 0; i < 600; i++) {
      const status = await runtime.command({ method: 'status' });
      if (status.state === 'running') { console.log(status.url); process.exit(0) }
      if (status.state === 'error') throw new Error(status.message);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    process.exit(1);`
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', script], { cwd: root, windowsHide: true })
  const origin = stdout.trim()
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  let stopped = false
  for (let i = 0; i < 100; i++) {
    try { await fetch(origin + '/', { signal: AbortSignal.timeout(1000) }); await delay(100) }
    catch { stopped = true; break }
  }
  assert.ok(stopped, 'worker death does not leave an automated trading backend running')
  await delay(300)
  t.after(() => rm(profile, { recursive: true, force: true }))
})
