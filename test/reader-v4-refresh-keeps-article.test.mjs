/**
 * Refresh reloads the stream from the newest entry but keeps the open article, re-reading it in
 * place (as Mark all read already did). The selection and article generation are unchanged, so
 * an in-progress Summarize/Discuss for it is not superseded.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'

import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import { ROUTES_AREA, resetFixture } from './fixtures/reader.mjs'

import plugin, { internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
import { createContextFixture, until } from './fixtures/rest.mjs'

let mounted, harness
beforeEach(() => resetFixture())
afterEach(async () => {
  if (mounted) await mounted.unmount()
  mounted = null
  harness && harness.cleanup()
  harness = null
})

test('refresh keeps the open article and re-reads it without a new generation', async () => {
  const library = createLibrary({ count: 5, newest: 100 })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true })
  await store.init()
  await store.openEntry(98)
  const generation = store.getState().articleGeneration
  library.server.get(98).starred = true // changed elsewhere since it was opened
  const reads = () => library.fixture.calls.filter(c => c.bare === '/entries/98').length
  await store.refresh()
  await until(() => store.getState().article?.starred === true, 'article re-read')
  assert.equal(store.getState().selectedId, 98)
  assert.equal(store.getState().articleStatus, 'ready')
  assert.equal(store.getState().articleGeneration, generation, 'a re-read must not supersede a handoff')
  assert.equal(reads(), 2)
  assert.equal(store.getState().status, 'ready')
  store.dispose()
})

test('refresh does not double-read an article still loading, and retries one that failed', async () => {
  const library = createLibrary({ count: 5, newest: 100 })
  let fail = true
  library.fixture.on('/entries/97', () => { if (fail) throw new Error('synthetic article failure'); return { id: 97, title: 'Back', status: 'unread', starred: false, content: '<p>Body of 97.</p>' } })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true })
  await store.init()
  const opening = store.openEntry(96)
  assert.equal(store.getState().articleStatus, 'loading')
  await store.refresh()
  await opening
  assert.equal(library.fixture.calls.filter(c => c.bare === '/entries/96').length, 1, 'refresh re-read an article still loading')
  await store.openEntry(97)
  assert.equal(store.getState().articleStatus, 'error')
  fail = false
  await store.refresh()
  await until(() => store.getState().articleStatus === 'ready', 'failed article retried by refresh')
  assert.equal(store.getState().selectedId, 97)
  store.dispose()
})

test('mounted: clicking Refresh leaves the article pane open', async () => {
  const library = createLibrary({ count: 3, newest: 103 })
  harness = createContextFixture(library.rest)
  plugin.register(harness.ctx)
  mounted = await mount(harness.registered.find(c => c.area === ROUTES_AREA).render())
  await settleUntil(() => mounted.$('[data-entry-id="102"]'), 'rows')
  await settle(() => mounted.$('[data-entry-id="102"]').click())
  await settleUntil(() => mounted.$('[data-region="article"]').textContent.includes('Body of 102'), 'article open')
  const refresh = mounted.$('[aria-label="Refresh"]')
  await settle(() => refresh.click())
  await settleUntil(() => mounted.$('[data-entry-id="103"]'), 'list reloaded')
  assert.match(mounted.$('[data-region="article"]').textContent, /Body of 102/)
})

test('cached reopen cannot overwrite a newer Refresh or its cached body and star state', async t => {
  const library = createLibrary({ count: 1, newest: 100 })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'fixture' }, autoRead: 'off' })
  t.after(() => store.dispose())
  await store.init()
  await store.openEntry(100)
  store.closeArticle()
  const older = Promise.withResolvers()
  library.fixture.on('/entries/100', () => older.promise)
  const opening = store.openEntry(100)
  const initial = store.getState().article, generation = store.getState().articleGeneration
  assert.match(initial.content, /Body of 100/)
  const fresh = { ...initial, content: '<p>Fresh copy</p>', starred: true }
  library.fixture.on('/entries/100', fresh)
  await store.refresh()
  assert.equal(store.getState().article.content, fresh.content)
  older.resolve({ ...initial, content: '<p>Older copy</p>', starred: false, uncertain: true })
  await opening
  assert.equal(store.getState().article.uncertain, true, 'Late safety evidence still holds the article')
  assert.equal(store.getState().article.content, fresh.content)
  assert.equal(store.getState().article.starred, true)
  assert.equal(store.getState().articleGeneration, generation)
  store.closeArticle()
  const next = Promise.withResolvers()
  library.fixture.on('/entries/100', () => next.promise)
  const reopening = store.openEntry(100)
  assert.equal(store.getState().article.content, fresh.content)
  assert.equal(store.getState().article.starred, true)
  next.resolve(fresh)
  await reopening
  assert.equal(library.writes.length, 0)
})
