import assert from 'node:assert/strict'
import { test } from 'node:test'
import { internals as I } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
import { deferred } from './fixtures/rest.mjs'
import { article } from './fixtures/data.mjs'

const drain = () => new Promise(resolve => setImmediate(resolve))
const gets = library => library.fixture.calls.filter(call => call.bare === '/entries/105')

async function prefetch(t, extra = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const library = createLibrary({ count: 6, newest: 106 })
  let scope = { profile: 'A' }
  const store = I.createReaderStore({ rest: library.rest, scope: () => scope, autoRead: 'off', isVisible: () => true })
  t.after(() => store.dispose())
  library.fixture.on('/entries/105', () => deferred(article(105, '<p>Prefetched body</p>', { status: 'unread', starred: false, ...extra })))
  await store.init()
  await store.openEntry(106)
  t.mock.timers.tick(I.PREFETCH_DELAY)
  await drain()
  assert.equal(gets(library).length, 1)
  return { library, store, async changeScope(profile) { scope = { profile }; await store.setScope(scope) } }
}

test('opening an in-flight prefetch shares one GET and preserves writes since prefetch dispatch', async t => {
  const { library, store } = await prefetch(t)
  await store.setRead(105, true)
  await store.setStarred(105, true)
  const opening = store.openEntry(105)
  assert.equal(gets(library).length, 1)
  library.fixture.flush()
  await opening
  assert.equal(store.getState().article.status, 'read')
  assert.equal(store.getState().article.starred, true)
  assert.match(store.getState().article.content, /Prefetched body/)
  // Settlement releases the prefetch slot, so the next neighbour can be fetched.
  await drain()
  t.mock.timers.tick(I.PREFETCH_DELAY)
  await drain()
  assert.ok(library.fixture.calls.some(call => call.bare === '/entries/104'))
  // A completed cache hit retains the existing fresh-read contract.
  store.closeArticle()
  library.fixture.on('/entries/105', () => article(105, '<p>Fresh body</p>', library.server.get(105)))
  await store.openEntry(105)
  assert.equal(gets(library).length, 2)
  assert.match(store.getState().article.content, /Fresh body/)
})

test('a failed shared prefetch falls back to a GET without repeating the click write', async t => {
  const { library, store } = await prefetch(t)
  const opening = store.openClickedEntry(105)
  library.fixture.on('/entries/105', () => article(105, '<p>Recovered</p>', library.server.get(105)))
  library.fixture.fail()
  await opening
  assert.equal(gets(library).length, 2)
  assert.equal(library.writes.length, 1)
  assert.equal(store.getState().article.status, 'read')
  assert.match(store.getState().article.content, /Recovered/)
})

test('a superseded opener does not start a fallback GET when its prefetch fails', async t => {
  const { library, store } = await prefetch(t)
  const opening = store.openEntry(105)
  store.closeArticle()
  library.fixture.fail()
  await opening
  assert.equal(gets(library).length, 1)
  assert.equal(store.getState().article, null)
})

test('A → B → A never joins or applies the first account generation prefetch', async t => {
  const { library, store, changeScope } = await prefetch(t)
  const oldOpening = store.openEntry(105)
  await changeScope('B')
  await changeScope('A')
  library.fixture.on('/entries/105', () => deferred(article(105, '<p>New generation</p>')))
  const newOpening = store.openEntry(105)
  assert.equal(gets(library).length, 2)
  library.fixture.flush()
  await oldOpening
  assert.equal(store.getState().article, null)
  library.fixture.flush()
  await newOpening
  assert.match(store.getState().article.content, /New generation/)
})

test('late shared-prefetch uncertainty is observed without replacing another selected article', async t => {
  const { library, store } = await prefetch(t, { uncertain: true })
  const opening = store.openEntry(105)
  await store.openEntry(104)
  library.fixture.flush()
  await opening
  assert.equal(store.getState().article.id, 104)
  assert.equal(store.getState().entries.find(row => row.id === 105).uncertain, true)
  assert.equal((await store.setStarred(105, true)).status, 'uncertain')
  assert.equal(library.writes.length, 0)
})

test('bulk completion during a shared prefetch requires fresh reads and never restores pre-bulk state', async t => {
  const { library, store } = await prefetch(t)
  const opening = store.openEntry(105)
  library.fixture.on('/entries/105', () => article(105, '<p>After bulk</p>', library.server.get(105)))
  library.fixture.on('/entries/mark-all-read', (_, call) => {
    for (const row of library.server.values()) row.status = 'read'
    return { scope: call.opts.body, unread_before: 6, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' }
  })
  assert.equal((await store.markAllRead(store.captureMarkAll())).status, 'applied')
  await drain()
  assert.equal(gets(library).length, 2, 'bulk reread must not join the old prefetch')
  library.fixture.flush()
  await opening
  assert.equal(gets(library).length, 3, 'the waiting opener must reject a pre-bulk epoch')
  assert.equal(store.getState().article.status, 'read')
  assert.match(store.getState().article.content, /After bulk/)
})
