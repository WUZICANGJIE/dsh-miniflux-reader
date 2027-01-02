/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * F-R10 regression - "All feeds" must clear the category scope too.
 *
 * Review finding: the control called `selectFeed(null)`, which left `categoryId` untouched, so
 * the next request still carried `category_id` and the list stayed filtered.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { resetFixture } from './fixtures/reader.mjs'
import { renderToStaticMarkup } from 'react-dom/server'
import { mount, settle } from './fixtures/mount.mjs'
import { click } from './fixtures/dom.mjs'

import { internals } from './fixtures/reader.mjs'
import * as data from './fixtures/data.mjs'
import { createRestFixture } from './fixtures/rest.mjs'

describe('F-R10 clearing the scope', () => {
  let fixture
  let store

  beforeEach(async () => {
    resetFixture()
    fixture = createRestFixture()
      .on('/status', { configured: true, base_url: 'https://rss.example.test' })
      .on('/categories', { categories: data.categories })
      .on('/feeds', { feeds: data.feeds })
      .on('/entries', () => data.page([101, 102], 120))
      .on('/reset', { cleared: true })
    store = internals.createReaderStore({
      rest: fixture.rest,
      scope: () => ({ connectionId: null, profile: 'default' })
    })
    await store.init()
  })

  const lastQuery = () => {
    const call = [...fixture.calls].reverse().find(c => c.bare === '/entries')
    return new URLSearchParams(call.query)
  }

  it('clearing the scope after a category removes category_id', async () => {
    await store.selectCategory(22)
    assert.equal(lastQuery().get('category_id'), '22')
    await store.clearScope()
    const query = lastQuery()
    assert.equal(query.get('category_id'), null, 'the category filter survived "All feeds"')
    assert.equal(query.get('feed_id'), null)
    assert.equal(store.getState().categoryId, null)
    assert.equal(store.getState().feedId, null)
  })

  it('clearing the scope after a feed removes feed_id', async () => {
    await store.selectFeed(42)
    await store.clearScope()
    const query = lastQuery()
    assert.equal(query.get('feed_id'), null)
    assert.equal(query.get('category_id'), null)
  })

  it('clearing the scope after a category AND a feed removes both', async () => {
    await store.selectCategory(22)
    await store.selectFeed(42)
    await store.clearScope()
    const query = lastQuery()
    assert.equal(query.get('feed_id'), null)
    assert.equal(query.get('category_id'), null)
  })

  it('clearing the scope returns to the newest page without a cursor', async () => {
    await store.selectCategory(22)
    fixture.on('/entries', q => q.get('before_entry_id') ? data.page([99, 98], 100) : data.page([101, 102], 120))
    await store.loadMore()
    assert.equal(store.getState().entries.length, 4)
    assert.equal(lastQuery().get('before_entry_id'), '102')
    await store.clearScope()
    assert.equal(store.getState().entries.length, 2)
    assert.equal(lastQuery().get('before_entry_id'), null)
  })

  it('clearing an already-clear scope does not refetch', async () => {
    fixture.calls.length = 0
    await store.clearScope()
    assert.equal(fixture.calls.length, 0)
  })

  it('selecting a feed still narrows from a category', async () => {
    await store.selectCategory(22)
    await store.selectFeed(42)
    const query = lastQuery()
    assert.equal(query.get('feed_id'), '42')
    assert.equal(query.get('category_id'), null)
  })

  it('the All feeds control is wired to clearScope, not to selectFeed(null)', async t => {
    const calls = []
    const actions = new Proxy(
      {
        clearScope: () => calls.push('clearScope'),
        selectFeed: id => calls.push(`selectFeed(${String(id)})`),
        selectCategory: id => calls.push(`selectCategory(${String(id)})`)
      },
      { get: (target, key) => target[key] ?? (() => {}) }
    )
    const element = internals.ReaderView({
      state: {
        status: 'ready', error: null, view: 'unread', categoryId: 22, feedId: null,
        limit: 25, offset: 0, total: 2, scopeKey: 'local/default', configured: true,
        categories: data.categories, feeds: data.feeds, entries: [data.summary(101)],
        selectedId: null, article: null, articleStatus: 'idle', articleError: null,
        pendingHandoff: null
      },
      actions
    })
    const html = renderToStaticMarkup(element)
    assert.match(html, /All feeds/)

    // Mount through React: directly invoking memoized components bypasses their hooks.
    const page = await mount(element)
    t.after(() => page.unmount())
    const button = page.$('[data-sidebar-item="all"]')
    assert.ok(button, 'the All feeds control was not found')
    await settle(() => click(button))
    assert.deepEqual(calls, ['clearScope'])
  })
})
