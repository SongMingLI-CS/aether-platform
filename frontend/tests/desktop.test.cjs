// Run with node --test tests/desktop.test.cjs. Synthetic payloads, no Electron process or network.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { localOrigin, createBackend, trustedSender } = require('../electron/backend.cjs')

const scope = { libraryId: '5f0061a0-5694-43e0-b042-376680315a49', epoch: '2' }
const op = '45021d99-43f6-419d-ba4a-17840cbd444f'
const draft = { contentType: 'TEXT', contentText: '  这是合成笔记  ' }
const url = 'http://127.0.0.1:9090'

test('desktop resolves only a local origin and requires its own top-level document', () => {
  assert.equal(localOrigin('http://localhost:8080/'), 'http://localhost:8080')
  assert.equal(localOrigin(url), url)
  for (const value of ['https://example.invalid', url + '/other', url + '?page=2', 'file:///app.html'])
    assert.throws(() => localOrigin(value))
  const frame = { url: 'file:///fixture/dist/index.html' }
  const sender = { mainFrame: frame }
  const event = { sender, senderFrame: frame }
  assert.equal(trustedSender(event, sender, frame.url), true)
  assert.equal(trustedSender(event, sender, 'file:///different/index.html'), false)
  assert.equal(trustedSender(event, { mainFrame: frame }, frame.url), false)
  assert.equal(trustedSender({ ...event, senderFrame: { ...frame } }, sender, frame.url), false)
})

test('named actions keep the API prefix, fixed headers and idempotency identity', async () => {
  const requests = []
  const request = createBackend(url, async (path, options) => {
    requests.push({ path, options })
    return Response.json({ code: 0, data: { id: 11 } }, { headers: { 'X-Search-Mode': 'text' } })
  })
  await request({ action: 'ping' })
  await request({ action: 'capabilities' })
  await request({ action: 'createAtom', scope, operationId: op, draft })
  await request({ action: 'receipt', scope, operationId: op })
  await request({ action: 'atom', scope, id: 11 })
  await request({ action: 'deleteAtom', scope, id: 11, version: 7 })
  await request({ action: 'connect', scope, sourceAtomId: 11, targetAtomId: 12 })
  await request({ action: 'status', scope, id: 8, status: 'CONFIRMED' })
  const search = await request({ action: 'search', scope, query: 'words & 中文', limit: 8 })
  await request({ action: 'atoms', scope, params: { page: 1, size: 50, keyword: 'sample' } })
  await request({ action: 'connections', scope, params: { page: 0, size: 100, status: 'IGNORED' } })
  await request({ action: 'connections', scope, atomId: 11, params: { page: 0, size: 10 } })
  assert.deepEqual(requests.map(r => new URL(r.path).pathname), [
    '/api/ping', '/api/v1/capabilities', '/api/v1/atoms', '/api/v1/operations/' + op, '/api/v1/atoms/11',
    '/api/v1/atoms/11', '/api/v1/connections', '/api/v1/connections/8', '/api/v1/atoms/search',
    '/api/v1/atoms', '/api/v1/connections', '/api/v1/atoms/11/connections',
  ])
  assert.ok(requests.every(r => new URL(r.path).origin === url && r.options.redirect === 'error' && r.options.signal))
  assert.equal(requests[2].options.method, 'POST')
  assert.deepEqual(JSON.parse(requests[2].options.body), draft)
  assert.equal(requests[2].options.headers['Idempotency-Key'], op)
  assert.ok(requests.slice(2).every(r => r.options.headers['X-Library-Id'] === scope.libraryId))
  assert.equal(requests[5].options.headers['X-Expected-Version'], '7')
  assert.equal(search.searchMode, 'text')
  assert.equal(new URL(requests[8].path).searchParams.get('query'), 'words & 中文')
})

test('desktop receipt deletion requires a complete identity and preserves the version', async () => {
  const calls = []
  const request = createBackend(url, async (path, options) => {
    calls.push({ path, options })
    return Response.json({ code: 0, data: null })
  })
  const command = { action: 'deleteWithReceipt', scope, operationId: op, id: 11, version: 0 }
  await request(command)
  assert.equal(calls[0].path, url + '/api/v1/atoms/11')
  assert.equal(calls[0].options.method, 'DELETE')
  assert.equal(calls[0].options.headers['Idempotency-Key'], op)
  assert.equal(calls[0].options.headers['X-Expected-Version'], '0')
  assert.equal(calls[0].options.body, undefined)
  for (const patch of [{ scope: null }, { operationId: null }, { operationId: 'invalid' }, { id: -1 },
    { version: -1 }, { version: '0' }, { action: 'deleteAtom' }]) {
    await assert.rejects(request({ ...command, ...patch }))
  }
  assert.equal(calls.length, 1)
})

test('invalid actions fail before dispatch without downgrading writes to legacy mode', async () => {
  let calls = 0
  const request = createBackend(url, async () => { calls++ })
  for (const args of [
    { action: 'custom' }, { action: 'createAtom', draft, operationId: op }, { action: 'createAtom', scope, draft },
    { action: 'createAtom', operationId: op, scope, draft: { ...draft, contentText: 'x'.repeat(10001) } },
    { action: 'status', id: 5, scope, status: 'PENDING' }, { action: 'deleteAtom', id: -1, scope },
    { action: 'deleteAtom', scope, id: 11 }, { action: 'deleteAtom', scope, id: 11, version: -1 },
    { action: 'deleteAtom', scope, id: 11, version: 1.5 }, { action: 'deleteAtom', scope, id: 11, version: '0' },
    { action: 'atoms', params: { page: 0, size: 101 } }, { action: 'receipt', operationId: 'bad', scope },
    { action: 'atom', id: 2, scope: { ...scope, epoch: '0' } },
  ]) await assert.rejects(request(args))
  assert.equal(calls, 0)
})

test('structured server errors are kept, unavailable service is distinct from an invalid response', async () => {
  const conflict = createBackend(url, async () => Response.json({ code: 40902 }, { status: 409 }))
  const failure = await conflict({ action: 'createAtom', operationId: op, scope, draft })
  assert.equal(failure.status, 409)
  assert.equal(failure.body.code, 40902)
  const offline = createBackend(url, async () => { throw new TypeError('network') })
  assert.deepEqual(await offline({ action: 'ping' }), { offline: true })
  const malformed = createBackend(url, async () => Response.json({ unexpected: true }))
  await assert.rejects(malformed({ action: 'capabilities' }))
})

test('transient proxy responses preserve status even without an API envelope', async () => {
  for (const status of [429, 503]) {
    const relay = createBackend(url, async () => new Response('retry later', { status }))
    const result = await relay({ action: 'createAtom', operationId: op, scope, draft })
    assert.equal(result.status, status)
    assert.equal(result.body.code, status)
    assert.equal(JSON.stringify(result).includes('retry later'), false)
  }
})

test('the bridge forwards just a bounded retry header on throttling responses', async () => {
  const invoke = async (value, status) => {
    const relay = createBackend(url, async () => new Response('slow down', {
      status, headers: { 'Retry-After': value, 'X-Unrelated': 'ignored' },
    }))
    return relay({ action: 'createAtom', scope, draft, operationId: op })
  }
  for (const status of [429, 503]) {
    const result = await invoke('120', status)
    assert.equal(result.retryAfter, '120')
    assert.equal(result.headers, undefined)
    assert.equal(JSON.stringify(result).includes('ignored'), false)
    assert.equal((await invoke('z'.repeat(100), status)).retryAfter, undefined)
  }
  assert.equal((await invoke('90', 500)).retryAfter, undefined)
})
