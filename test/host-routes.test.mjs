import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoutes, apply, inject, Config } from '../index.js'

function setup() {
  const calls = []
  const service = { status: async () => ({ configured: true, account_scope: 'A' }) }
  for (const key of ['categories', 'feeds', 'entries', 'entry', 'setStatus', 'setStarred', 'markAllRead', 'summary']) service[key] = async (...args) => { calls.push([key, ...args]); return { ok: true } }
  const routes = makeRoutes(service)
  const request = (name, body, headers = {}) => routes.find(r => r.path.endsWith('/' + name)).fetch(new Request('http://localhost/api/miniflux-reader/' + name, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers }, body }))
  return { calls, routes, request, service }
}

test('only semantic routes mount on the authenticated owner-only Connection registry', () => {
  const routes = []
  const effects = []
  apply({ connection: { fetch: { register: route => { routes.push(route); return async () => {} } } }, effect: effect => effects.push(effect()) })
  assert.equal(routes.length, 11)
  assert.ok(routes.every(route => route.path.startsWith('/api/miniflux-reader/') && route.methods.length === 1))
  for (const route of routes) {
    assert.equal(route.requestBody, route.methods[0] === 'GET' ? 'buffered' : 'streaming', 'DSH HTTP bridge cannot construct a GET Request with a streaming body')
  }
})

test('configuration reads the live discussion workspace of this profile, with recent as the upgrade default', async t => {
  function profile() {
    const routes = []
    let id = Config({}).discussionWorkspaceId?.get()
    apply({
      credentials: { resolve: async () => ({ value: 'synthetic-key' }), describe: async () => ({ configured: true, writable: true }) },
      connection: { fetch: { register: route => { routes.push(route); return () => {} } } },
      effect: effect => t.after(effect()),
    }, { baseUrl: 'https://reader.test', discussionWorkspaceId: { get: () => id } })
    const route = routes.find(r => r.path.endsWith('/configuration'))
    return {
      set: value => { id = Config({ discussionWorkspaceId: value }).discussionWorkspaceId.get() },
      read: async () => (await (await route.fetch(new Request('http://localhost' + route.path))).json()).discussionWorkspaceId,
    }
  }
  const a = profile(), b = profile()
  assert.equal(await a.read(), '')
  a.set('chosen-id')
  assert.equal(await a.read(), 'chosen-id')
  assert.equal(await b.read(), '')
  a.set('')
  assert.equal(await a.read(), '')
})

test('host adapter resolves DSH credentials on each request without returning them', async t => {
  assert.ok(inject.includes('credentials'))
  const routes = []
  const refs = []
  let value = 'host-stored-token-A'
  apply({
    credentials: { resolve: async ref => { refs.push(ref); return { value } } },
    connection: { fetch: { register: route => { routes.push(route); return async () => {} } } },
    effect: effect => t.after(effect()),
  }, { baseUrl: 'https://miniflux.example.test', apiKeyEnv: 'MINIFLUX_PERSONAL_KEY', apiKeyFile: '/unused-legacy-key' })
  const route = routes.find(r => r.path.endsWith('/status'))
  const status = () => route.fetch(new Request('http://localhost/api/miniflux-reader/status')).then(r => r.json())
  const a = await status()
  value = 'host-stored-token-B'
  const b = await status()
  assert.equal(a.configured, true)
  assert.equal(b.configured, true)
  assert.notEqual(a.account_scope, b.account_scope)
  assert.deepEqual(refs, ['MINIFLUX_PERSONAL_KEY', 'MINIFLUX_PERSONAL_KEY'])
  assert.doesNotMatch(JSON.stringify([a, b]), /host-stored-token|unused-legacy-key/)
})

test('route rejects oversized and duplicate-key bodies before dispatch', async () => {
  const f = setup()
  assert.equal((await f.request('status-write', '{"status":"read","status":"unread"}')).status, 400)
  assert.equal((await f.request('status-write', JSON.stringify({ text: 'x'.repeat(4100) }))).status, 413)
  assert.equal(f.calls.length, 0)
})

test('summary accepts a full 12000-character Chinese article within its 64KiB limit', async () => {
  const f = setup()
  assert.equal((await f.request('summary', JSON.stringify({ content: '汉'.repeat(12000) }), { 'X-Miniflux-Scope': 'A' })).status, 200)
  assert.equal(f.calls[0][0], 'summary')
  assert.equal(f.calls[0][2].accountScope, 'A')
})

test('account rotation refuses old-account writes before service dispatch', async () => {
  const f = setup()
  const result = await f.request('status-write', '{}', { 'X-Miniflux-Scope': 'old' })
  assert.equal(result.status, 409)
  assert.equal((await result.json()).code, 'scope_changed')
  assert.equal(f.calls.length, 0)
})

test('account rotation during a read withholds the response', async () => {
  const f = setup()
  let read = 0
  f.service.status = async () => ({ configured: true, account_scope: ++read === 1 ? 'A' : 'B' })
  const result = await f.request('entries')
  assert.equal(result.status, 409)
  assert.equal((await result.json()).account_scope, 'B')
})

test('write refusal identity and outcome survive the HTTP boundary', async () => {
  const f = setup()
  f.service.setStatus = async () => { throw Object.assign(new Error('failure'), { status: 409, detail: 'Nothing was changed.', outcome: 'not_applied', uncertain: false, code: 'scope_changed', account_scope: 'B' }) }
  const result = await f.request('status-write', '{}')
  assert.deepEqual(await result.json(), { detail: 'Nothing was changed.', outcome: 'not_applied', uncertain: false, code: 'scope_changed', account_scope: 'B' })
})
