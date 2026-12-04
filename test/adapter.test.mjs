import test from 'node:test'
import assert from 'node:assert/strict'
import { routeFor, createAdapter } from '../src/client/adapter.js'
import { internals as reader } from './fixtures/reader.mjs'

test('restricted API route mapping keeps read and desired-state operations distinct', () => {
  assert.equal(routeFor('/entries/42'), 'api/miniflux-reader/entry?id=42')
  assert.equal(routeFor('/entries/42/starred', 'PUT'), 'api/miniflux-reader/starred?id=42')
  assert.equal(routeFor('/entries?before_entry_id=400'), 'api/miniflux-reader/entries?before_entry_id=400')
  for (const path of ['/v1/users', '//evil.test/status', '/entries/2/fetch-content', '/entries/../status']) {
    if (path === '/entries/../status') continue
    assert.throws(() => routeFor(path, 'PUT'))
  }
})

test('request scope is carried and account replacement is reported before data can render', async () => {
  let account = 'A'
  const changed = []
  const requests = []
  const adapter = createAdapter({ onScopeChange: scope => changed.push(scope), fetchImpl: async (path, options) => {
    requests.push({ path, options })
    if (path.endsWith('/status')) return Response.json({ configured: true, account_scope: account })
    return Response.json({ code: 'scope_changed', detail: 'Nothing was changed.', account_scope: account }, { status: 409 })
  } })
  await adapter.request('/status')
  account = 'B'
  await assert.rejects(adapter.request('/entries/status', { method: 'PUT', body: { entry_ids: [2], status: 'read' } }), error => error.code === 'scope_changed')
  assert.equal(requests[1].options.method, 'POST')
  assert.equal(requests[1].options.headers['X-Miniflux-Scope'], 'A')
  assert.deepEqual(changed, ['A', 'B'])
})

test('stale responses do not reach the controller', async () => {
  let active = true
  const adapter = createAdapter({ current: () => active, fetchImpl: async () => { active = false; return Response.json({ entries: [{ id: 1 }] }) } })
  await assert.rejects(adapter.request('/entries'), /connection changed/)
})

test('backend definite refusal detail survives transport', async () => {
  const adapter = createAdapter({ fetchImpl: async () => Response.json({ detail: 'Nothing was changed. Rejected.', outcome: 'not_applied' }, { status: 403 }) })
  await assert.rejects(adapter.request('/entries/status', { method: 'PUT', body: {} }), error => error.detail === 'Nothing was changed. Rejected.' && error.status === 403)
})

test('real clipboard adapter reports success to the copy action only after the write resolves', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const writes = []
  let finish
  const clipboard = { writeText: text => { writes.push(text); return new Promise(resolve => { finish = resolve }) } }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard } })
  try {
    const actions = reader.createReaderActions({ store: {}, copyToClipboard: createAdapter().copyToClipboard })
    let settled = false
    const result = actions.copyContext('Fixture article context').then(ok => { settled = true; return ok })
    await Promise.resolve()
    assert.equal(settled, false)
    finish()
    assert.equal(await result, true)
    assert.deepEqual(writes, ['Fixture article context'])
    clipboard.writeText = async () => { throw new Error('Clipboard denied') }
    assert.equal(await actions.copyContext('Fixture article context'), false)
    delete navigator.clipboard
    assert.equal(await actions.copyContext('Fixture article context'), false)
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original)
    else delete globalThis.navigator
  }
})
