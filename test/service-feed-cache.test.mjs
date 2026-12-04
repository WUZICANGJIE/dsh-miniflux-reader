import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

// Count the production projection, including cache hits; no substitute DTO implementation.
const source = (await readFile(new URL('../src/server/service.js', import.meta.url), 'utf8'))
  .replace('function feedDTO(raw) {', 'function feedDTO(raw) { globalThis.__FEED_DTO_COUNT__++;')
const { createMinifluxService } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
const response = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status })
const drain = () => new Promise(resolve => setImmediate(resolve))

function fixture(t) {
  globalThis.__FEED_DTO_COUNT__ = 0
  let clock = 1000, handler
  const calls = []
  const state = { token: 'synthetic-token-A', title: 'Original feed', unread: 8, malformed: false, countersFail: false, status: 'unread' }
  const service = createMinifluxService({ baseUrl: 'https://fixture.example.test', scopeId: 'feed-cache-test' }, {
    now: () => clock, resolveCredential: async () => ({ value: state.token }),
    fetchImpl: async (url, opts) => {
      const path = new URL(url).pathname
      calls.push(path)
      const intercepted = handler?.(path, opts)
      if (intercepted) return intercepted
      if (path === '/v1/feeds') return response(state.malformed ? {} : [{ id: 3, title: state.title,
        site_url: 'https://feed.example.test/?token=private&ok=1', username: 'private', password: 'private',
        scraper_rules: 'unused', category: { id: 4, title: 'Category', hide_globally: true } }])
      if (path === '/v1/feeds/counters') return response({ unreads: { 3: state.unread } }, state.countersFail ? 503 : 200)
      if (path === '/v1/entries' && opts.method === 'PUT') {
        state.status = JSON.parse(opts.body).status; state.unread--
        return response(null, 204)
      }
      if (path === '/v1/entries/10') return response({ id: 10, status: state.status, starred: false })
      throw new Error('Unexpected fixture request: ' + path)
    }
  })
  t.after(() => service.dispose())
  return { service, state, calls, advance: ms => { clock += ms }, intercept: fn => { handler = fn } }
}

test('feed cache projects once, isolates caller mutations, and refreshes counts without reprojecting metadata', async t => {
  const f = fixture(t)
  const first = await f.service.feeds()
  assert.equal(globalThis.__FEED_DTO_COUNT__, 1)
  assert.equal(first.feeds[0].hide_globally, true)
  assert.equal(first.feeds[0].site_url, 'https://feed.example.test/?ok=1')
  assert.doesNotMatch(JSON.stringify(first), /private|scraper_rules|username|password/)
  first.feeds[0].title = 'Caller mutation'
  first.feeds[0].unread_count = -1
  const second = await f.service.feeds()
  assert.equal(second.feeds[0].title, 'Original feed')
  assert.equal(second.feeds[0].unread_count, 8)
  assert.equal(globalThis.__FEED_DTO_COUNT__, 1)
  f.state.title = 'Upstream rename'
  await f.service.setStatus({ entry_ids: [10], status: 'read' })
  const afterWrite = await f.service.feeds()
  assert.equal(afterWrite.feeds[0].unread_count, 7)
  assert.equal(afterWrite.feeds[0].title, 'Original feed')
  assert.equal(f.calls.filter(path => path === '/v1/feeds').length, 1)
  assert.equal(f.calls.filter(path => path === '/v1/feeds/counters').length, 2)
  assert.equal(globalThis.__FEED_DTO_COUNT__, 1)
  f.advance(30_001)
  assert.equal((await f.service.feeds()).feeds[0].title, 'Upstream rename')
  assert.equal(globalThis.__FEED_DTO_COUNT__, 2)
})

test('invalid feed collections are not cached and an explicit retry can recover immediately', async t => {
  const f = fixture(t)
  f.state.malformed = true
  await assert.rejects(f.service.feeds(), /invalid feeds/)
  assert.deepEqual(f.calls, ['/v1/feeds'])
  f.state.malformed = false
  assert.equal((await f.service.feeds()).feeds.length, 1)
  assert.equal(f.calls.filter(path => path === '/v1/feeds').length, 2)
})

test('counter failures cannot masquerade as zero unread; cached metadata survives and the read can recover', async t => {
  const f = fixture(t)
  assert.equal((await f.service.feeds()).feeds[0].unread_count, 8)
  f.advance(30_001)
  f.state.countersFail = true
  await assert.rejects(f.service.feeds(), /Miniflux refused this request/)
  f.state.countersFail = false
  assert.equal((await f.service.feeds()).feeds[0].unread_count, 8)
  assert.equal(globalThis.__FEED_DTO_COUNT__, 2, 'Counter recovery reuses the refreshed feed metadata')
})

test('malformed counter responses are rejected without caching an empty unread map', async t => {
  const f = fixture(t)
  f.intercept(path => path === '/v1/feeds/counters' ? response({}) : undefined)
  await assert.rejects(f.service.feeds(), /invalid feed counters/)
  f.intercept(null)
  assert.equal((await f.service.feeds()).feeds[0].unread_count, 8)
  assert.equal(f.calls.filter(path => path === '/v1/feeds/counters').length, 2)
})

for (const invalidate of ['A → B → A', 'status write', 'reset']) {
  test(`late feed projections cannot repopulate cache after ${invalidate}`, async t => {
    const f = fixture(t)
    let release
    f.intercept(path => path === '/v1/feeds' ? new Promise(resolve => { release = resolve }) : undefined)
    const oldRead = f.service.feeds()
    await drain()
    assert.ok(release)
    if (invalidate === 'A → B → A') {
      f.state.token = 'synthetic-token-B'; await f.service.status()
      f.state.token = 'synthetic-token-A'; await f.service.status()
    } else if (invalidate === 'status write') await f.service.setStatus({ entry_ids: [10], status: 'read' })
    else await f.service.reset()
    f.intercept(null)
    release(response([{ id: 3, title: 'Old response' }]))
    await oldRead
    assert.equal((await f.service.feeds()).feeds[0].title, 'Original feed')
    assert.equal(f.calls.filter(path => path === '/v1/feeds').length, 2)
  })
}
