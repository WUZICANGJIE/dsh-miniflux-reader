import assert from 'node:assert/strict'
import { test, afterEach } from 'node:test'
import { click } from './fixtures/dom.mjs'
import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import plugin, { internals, resetFixture, ROUTES_AREA } from './fixtures/reader.mjs'
import { createContextFixture } from './fixtures/rest.mjs'

// Independent transport modeling only the documented REST promise and DTO shape.
const defer = () => { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j }); return { promise, resolve, reject } }
const flush = async () => { for (let n = 0; n < 20; n++) await Promise.resolve() }
const dto = (id, extra = {}) => ({ id, title: `Independent ${id}`, url: 'https://news.example.org/posts/story', content: '<p>Stored</p>', status: 'unread', starred: false, feed_id: 1, feed_title: 'Independent', ...extra })

function driver() {
  const calls = [], server = new Map(Array.from({ length: 15 }, (_, i) => [100 - i, dto(100 - i)]))
  const bodyGates = new Map(), bodyFlags = new Map(), writeGates = []
  let hold = false
  const rest = async (path, opts = {}) => {
    calls.push({ path, method: opts.method || 'GET', body: opts.body })
    const bare = path.split('?')[0]
    if (opts.method === 'PUT') {
      if (hold) { const gate = defer(); writeGates.push(gate); await gate.promise }
      if (bare === '/entries/status') {
        const entries = opts.body.entry_ids.map(id => { const e = server.get(id); e.status = opts.body.status; return { id, status: e.status, starred: e.starred } })
        return { entries, missing: [], outcome: 'applied', uncertain: false }
      }
      const id = Number(bare.split('/')[2]); const e = server.get(id); e.starred = opts.body.starred
      return { entry: { id, status: e.status, starred: e.starred }, outcome: 'applied', uncertain: false }
    }
    if (bare === '/status') return { configured: true }
    if (bare === '/reset') return { cleared: true }
    if (bare === '/categories') return { categories: [] }
    if (bare === '/feeds') return { feeds: [] }
    if (bare === '/entries') return { total: server.size, entries: [...server.values()].map(({ content, ...e }) => ({ ...e })) }
    const id = Number(bare.split('/')[2])
    if (bodyGates.has(id)) await bodyGates.get(id).promise
    return { ...server.get(id), ...(bodyFlags.get(id) || {}) }
  }
  return { rest, calls, server, bodyGates, bodyFlags, writeGates, setHold: v => { hold = v }, puts: () => calls.filter(c => c.method === 'PUT') }
}

async function setup() {
  const d = driver()
  let scope = { profile: 'default', connectionId: 'A' }
  const s = internals.createReaderStore({ rest: d.rest, scope: () => scope, autoRead: 'off', isVisible: () => true })
  await s.init()
  return { d, s }
}

let mounted
afterEach(async () => { if (mounted) await mounted.unmount(); mounted = null })

test('capacity refusal opens body and does not silently dispatch the ninth queued write', async () => {
  const { d, s } = await setup()
  d.setHold(true)
  const queued = []
  for (let id = 99; id >= 92; id--) queued.push(s.setStarred(id, true))
  await flush()
  const clicked = s.openClickedEntry(100)
  await flush()
  assert.equal(s.getState().article.id, 100)
  assert.match(s.getState().writeErrors[100], /too many/i)
  d.setHold(false)
  d.writeGates[0].resolve()
  await Promise.all([...queued, clicked])
  assert.equal(d.puts().length, 8)
  assert.ok(!d.puts().some(c => c.path === '/entries/status'))
  s.dispose()
})

// Adversarial data can change between a list snapshot and a detail GET.
// Success control: absent a flagged detail, distinct click authorization must survive B.
for (const flagged of [false, true]) {
  test(`detail uncertainty arrives before selecting B and survives selection replacement; flagged=${flagged}`, async () => {
    const { d, s } = await setup()
    d.setHold(true)
    const occupying = s.setStarred(98, true)
    await flush()
    if (flagged) d.bodyFlags.set(100, { uncertain: true })
    const a = s.openClickedEntry(100)
    await flush()
    assert.equal(s.getState().article.id, 100)
    if (flagged) assert.equal(s.getState().article.uncertain, true)
    const b = s.openClickedEntry(99)
    await flush()
    assert.equal(s.getState().article.id, 99)
    d.setHold(false)
    d.writeGates[0].resolve()
    await Promise.all([occupying, a, b])
    const status = d.puts().filter(c => c.path === '/entries/status').map(c => c.body.entry_ids)
    assert.deepEqual(status, flagged ? [[99]] : [[100], [99]], 'once detail explicitly reports uncertain, selecting B must not reauthorize queued A')
    s.dispose()
  })
}

for (const flagged of [false, true]) {
  test(`mounted ReaderPage uncertainty versus positive control; flagged=${flagged}`, async () => {
    resetFixture()
    const d = driver(), context = createContextFixture(d.rest)
    context.ctx.storage.set('autoRead', 'off')
    plugin.register(context.ctx)
    mounted = await mount(context.registered.find(c => c.area === ROUTES_AREA).render())
    try {
      await settleUntil(() => mounted.$('[data-entry-id="98"]'))
      await settle(() => click(mounted.$('[data-entry-id="98"]')))
      d.setHold(true)
      await settle(() => click(mounted.$('[data-action="toggle-star"]')))
      assert.equal(d.writeGates.length, 1)
      if (flagged) d.bodyFlags.set(100, { uncertain: true })
      await settle(() => click(mounted.$('[data-entry-id="100"]')))
      assert.match(mounted.$('[data-article-body]').textContent, /Stored/)
      if (flagged) assert.match(mounted.$('[data-region="article"]').textContent, /earlier change may still finish/i)
      await settle(() => click(mounted.$('[data-entry-id="99"]')))
      d.setHold(false)
      await settle(() => d.writeGates[0].resolve())
      await flush()
      const status = d.puts().filter(c => c.path === '/entries/status').map(c => c.body.entry_ids)
      assert.deepEqual(status, flagged ? [[98], [99]] : [[98], [100], [99]], 'UI selection change must preserve observed per-entry uncertainty')
    } finally {
      if (mounted) { await mounted.unmount(); mounted = null }
      context.cleanup()
      context.disposers.filter(x => typeof x === 'function').forEach(x => x())
    }
  })
}
