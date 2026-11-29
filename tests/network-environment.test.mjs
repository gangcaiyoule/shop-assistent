import assert from 'node:assert/strict'
import { test } from 'node:test'
import { systemProxyEnvironment } from '../desktop-dist/network-environment.mjs'

const routes = { preflight: 'PROXY proxy.example:8080; DIRECT', publicWeb: 'PROXY proxy.example:8080', model: 'PROXY proxy.example:8080' }

test('SDK inherits a matching existing HTTP system proxy and bypasses local IPC', () => {
  const env = systemProxyEnvironment({ NO_PROXY: 'internal.example' }, routes)
  assert.equal(env.HTTPS_PROXY, 'http://proxy.example:8080')
  assert.equal(env.HTTP_PROXY, env.HTTPS_PROXY)
  assert.equal(env.NO_PROXY, 'internal.example,localhost,127.0.0.1,::1')
})

test('explicit proxy configuration wins; direct, SOCKS and mixed PAC routes remain unchanged', () => {
  assert.deepEqual(systemProxyEnvironment({ HTTPS_PROXY: 'http://user-configured:80' }, routes), {})
  assert.deepEqual(systemProxyEnvironment({ all_proxy: 'socks5://user-configured:80' }, routes), {})
  for (const route of ['DIRECT', 'SOCKS5 localhost:1080', 'PROXY user:secret@host:8080', 'PROXY bad/path']) {
    assert.deepEqual(systemProxyEnvironment({}, { ...routes, preflight: route }), {})
  }
  assert.deepEqual(systemProxyEnvironment({}, { ...routes, publicWeb: 'PROXY different:8080' }), {})
})

test('a model gateway configured for direct access retains its bypass', () => {
  const env = systemProxyEnvironment({ ANTHROPIC_BASE_URL: 'https://gateway.example/v1', no_proxy: 'local.example' }, { ...routes, model: 'DIRECT' })
  assert.equal(env.HTTPS_PROXY, 'http://proxy.example:8080')
  assert.match(env.NO_PROXY, /gateway\.example/)
  assert.match(env.NO_PROXY, /local\.example/)
})
