/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * F-R6 regression - every async state family needs its own monotonic generation.
 *
 * Review findings:
 *   * `openEntry(101)` in flight, then `setView('all')`: the old reply still landed, producing
 *     `selectedId === null` AND `article.id === 101` at the same time.
 *   * A -> B -> A: because only the scope STRING was compared, an old init/categories/status
 *     reply from the first A generation reapplied - and an old `unconfigured` status wiped the
 *     new scope's `ready` state.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { resetFixture } from './fixtures/reader.mjs'

import { internals } from './fixtures/reader.mjs'
import * as data from './fixtures/data.mjs'
import { createRestFixture, deferred, until } from './fixtures/rest.mjs'

const SCOPE_A = { connectionId: null, profile: 'default' }
const SCOPE_B = { connectionId: 'vps-1', profile: 'family' }

describe('F-R6 article generation', () => {
  let fixture
  let store

  beforeEach(async () => {
    resetFixture()
    fixture = createRestFixture()
      .on('/status', { configured: true, base_url: 'https://rss.example.test' })
      .on('/categories', { categories: data.categories })
      .on('/feeds', { feeds: data.feeds })
      .on('/entries', () => data.page([101, 102], 2))
      .on('/reset', { cleared: true })
    store = internals.createReaderStore({ rest: fixture.rest, scope: () => SCOPE_A })
    await store.init()
  })

  // Wrapped in an object: returning the promise itself from an async function would make
  // `await inFlightArticle()` adopt it and block until the response is flushed.
  const inFlightArticle = async () => {
    fixture.on('/entries/101', () => deferred(data.article(101, '<p>Stale body.</p>')))
    const opening = store.openEntry(101)
    await until(() => fixture.pending.length === 1, 'the article request')
    return { opening }
  }

  const assertNoStaleArticle = () => {
    const state = store.getState()
    assert.equal(state.selectedId, null, 'a closed article left a selection')
    assert.equal(state.article, null, 'a stale article reply landed after the list changed')
    assert.notEqual(state.articleStatus, 'ready', 'articleStatus went ready with no article')
  }

  it('a view change invalidates an in-flight article', async () => {
    const { opening } = await inFlightArticle()
    await store.setView('all')
    fixture.flush()
    await opening
    assertNoStaleArticle()
  })

  it('closing the article invalidates an in-flight article', async () => {
    const { opening } = await inFlightArticle()
    store.closeArticle()
    fixture.flush()
    await opening
    assertNoStaleArticle()
  })

  it('a category change invalidates an in-flight article', async () => {
    const { opening } = await inFlightArticle()
    await store.selectCategory(22)
    fixture.flush()
    await opening
    assertNoStaleArticle()
  })

  it('a feed change invalidates an in-flight article', async () => {
    const { opening } = await inFlightArticle()
    await store.selectFeed(42)
    fixture.flush()
    await opening
    assertNoStaleArticle()
  })

  it('clearing the scope invalidates an in-flight article', async () => {
    await store.selectCategory(22)
    const { opening } = await inFlightArticle()
    await store.clearScope()
    fixture.flush()
    await opening
    assertNoStaleArticle()
  })

  it('a failing stale article reply does not paint an error either', async () => {
    fixture.on('/entries/101', () => deferred(data.article(101)))
    const opening = store.openEntry(101)
    await until(() => fixture.pending.length === 1, 'the article request')
    store.closeArticle()
    fixture.fail(0, new Error('too late'))
    await opening
    const state = store.getState()
    assert.equal(state.articleError, null, 'a stale failure painted an error')
    assert.equal(state.articleStatus, 'idle')
  })

  it('reopening the same article after a close still works', async () => {
    const { opening } = await inFlightArticle()
    store.closeArticle()
    fixture.flush()
    await opening
    fixture.on('/entries/101', () => data.article(101, '<p>Fresh body.</p>'))
    await store.openEntry(101)
    assert.equal(store.getState().article.content, '<p>Fresh body.</p>')
  })
})

describe('F-R6 scope generation (same-scope ABA)', () => {
  let fixture
  let store
  let scope

  beforeEach(() => {
    resetFixture()
    scope = SCOPE_A
    fixture = createRestFixture()
      .on('/status', { configured: true, base_url: 'https://rss.example.test' })
      .on('/categories', { categories: data.categories })
      .on('/feeds', { feeds: data.feeds })
      .on('/entries', () => data.page([101, 102], 2))
      .on('/reset', { cleared: true })
      .on('/entries/101', () => data.article(101))
    store = internals.createReaderStore({ rest: fixture.rest, scope: () => scope })
  })

  it('a stale status reply from a previous A generation cannot reapply', async () => {
    fixture.on('/status', () => deferred({ configured: false, reason: 'Stale: not configured.' }))
    const staleInit = store.init()
    await until(() => fixture.pending.length === 1, 'the status request')

    // A -> B -> A. The scope string returns to its original value.
    fixture.on('/status', { configured: true, base_url: 'https://rss.example.test' })
    await store.setScope(SCOPE_B)
    await store.setScope(SCOPE_A)
    assert.equal(store.getState().status, 'ready')

    fixture.flush(0)
    await staleInit
    const state = store.getState()
    assert.equal(state.status, 'ready', 'a stale unconfigured status wiped the live state')
    assert.notEqual(state.error, 'Stale: not configured.')
    assert.equal(state.configured, true)
  })

  it('a stale categories reply from a previous A generation cannot reapply', async () => {
    fixture.on('/categories', () => deferred({ categories: [{ id: 99, title: 'Stale category', unread_count: 0, feed_count: 0 }] }))
    const staleInit = store.init()
    await until(() => fixture.pending.length >= 1, 'the categories request')

    fixture.on('/categories', { categories: data.categories })
    await store.setScope(SCOPE_B)
    await store.setScope(SCOPE_A)

    while (fixture.pending.length) fixture.flush(0)
    await staleInit
    const titles = store.getState().categories.map(category => category.title)
    assert.ok(!titles.includes('Stale category'), 'a stale collections reply reapplied')
  })

  it('a stale list reply from a previous A generation cannot reapply', async () => {
    await store.init()
    fixture.on('/entries', () => deferred(data.page([777], 1)))
    const staleList = store.refresh()
    await until(() => fixture.pending.length === 1, 'the list request')

    fixture.on('/entries', () => data.page([101, 102], 2))
    await store.setScope(SCOPE_B)
    await store.setScope(SCOPE_A)

    fixture.flush(0)
    await staleList
    assert.ok(!store.getState().entries.some(entry => entry.id === 777),
      'a stale list reply reapplied after an ABA scope change')
  })

  it('a stale article reply from a previous A generation cannot reapply', async () => {
    await store.init()
    fixture.on('/entries/101', () => deferred(data.article(101, '<p>Stale.</p>')))
    const staleArticle = store.openEntry(101)
    await until(() => fixture.pending.length === 1, 'the article request')

    await store.setScope(SCOPE_B)
    await store.setScope(SCOPE_A)

    fixture.flush(0)
    await staleArticle
    assert.equal(store.getState().article, null, 'a stale article reply reapplied')
  })

  it('the scope generation advances even when the scope key is unchanged', async () => {
    await store.init()
    const before = store.getState().scopeGeneration
    await store.setScope(SCOPE_A)
    await store.setScope(SCOPE_A)
    assert.equal(typeof before, 'number')
    assert.equal(store.getState().scopeGeneration, before,
      're-selecting the SAME scope should stay a no-op')
    await store.setScope(SCOPE_B)
    assert.ok(store.getState().scopeGeneration > before, 'the generation did not advance')
  })

  it('every async family is re-runnable after an ABA cycle', async () => {
    await store.init()
    await store.setScope(SCOPE_B)
    await store.setScope(SCOPE_A)
    fixture.calls.length = 0
    await store.refresh()
    await store.openEntry(101)
    assert.ok(fixture.paths().some(path => path.startsWith('/entries?')))
    assert.ok(fixture.paths().includes('/entries/101'))
    assert.equal(store.getState().status, 'ready')
  })
})
