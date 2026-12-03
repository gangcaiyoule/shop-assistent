import test from 'node:test'
import assert from 'node:assert/strict'
import { noteUrl } from '../desktop-dist/research-service.mjs'
import { updateOpenCliService, cliError, parseCliOutput } from '../desktop-dist/research-runtime.mjs'

const signed = 'https://www.xiaohongshu.com/search_result/test-note?xsec_token=private-note-token&xsec_source=pc_search'
test('only signed HTTPS note links are accepted', () => {
  for (const bad of ['http://www.xiaohongshu.com/explore/abc?xsec_token=x', 'https://evil.xiaohongshu.com/explore/abc?xsec_token=x', 'https://user:pass@www.xiaohongshu.com/explore/abc?xsec_token=x', 'https://www.xiaohongshu.com/explore/abc', 'https://127.0.0.1/explore/abc?xsec_token=x']) assert.throws(() => noteUrl(bad), { code: 'BAD_INPUT' })
  assert.equal(noteUrl(signed + '&cookie=secret'), signed)
})
test('CLI failures do not echo upstream credentials', () => {
  for (const [code, message, expected] of [['AUTH_REQUIRED','login','NEED_LOGIN'], ['RATE_LIMITED','HTTP 429','RATE_LIMITED'], ['TIMEOUT','timed out','TIMEOUT']]) {
    const error=cliError({error:{code,message:message+' Cookie: SECRET_COOKIE_VALUE'}})
    assert.equal(error.code,expected); assert.doesNotMatch(error.message,/SECRET_COOKIE_VALUE/)
  }
  assert.deepEqual(parseCliOutput('Node warning\n{"ok":true,"data":[]}'), {ok:true,data:[]})
})
test('service update refuses an active or unsettled query without stopping the shared daemon', async () => {
  for (const work of [{ pending: 1 }, { commandResultUnknown: 1 }]) {
    const calls = []
    await assert.rejects(updateOpenCliService(async (args) => {
      calls.push(args)
      return { running: true, stale: true, ...work }
    }, async () => { throw Error('must not prepare') }), (error) => error.code === 'BUSY')
    assert.deepEqual(calls, [['daemon', 'status']])
  }
})

test('service update keeps a compatible shared daemon and never force-kills a failed shutdown', async () => {
  const calls = []
  await updateOpenCliService(async (args) => { calls.push(args); return { running: true, stale: false } }, async () => { calls.push(['prepare']) })
  assert.deepEqual(calls, [['daemon', 'status'], ['prepare']])
  const failed = []
  await assert.rejects(updateOpenCliService(async (args) => {
    failed.push(args)
    return { running: true, stale: true }
  }, async () => { throw Error('must not prepare') }), (error) => error.code === 'NEED_SETUP')
  assert.deepEqual(failed, [['daemon', 'status'], ['daemon', 'stop']])
})
