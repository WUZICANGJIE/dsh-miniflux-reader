/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/** Slice F3 — view filters, category/feed scoping and bounded server pagination. */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { resetFixture } from './fixtures/reader.mjs'

import { internals } from './fixtures/reader.mjs'
import * as data from './fixtures/data.mjs'
import { createRestFixture } from './fixtures/rest.mjs'

describe('F3 views, scoping and pagination', () => {
  let fixture
  let store
  let served

  beforeEach(async () => {
    resetFixture()
    served = { total: 120, ids: [101, 102] }
    fixture = createRestFixture()
      .on('/status', { configured: true, base_url: 'https://rss.example.test' })
      .on('/categories', { categories: data.categories })
      .on('/feeds', { feeds: data.feeds })
      .on('/entries', () => data.page(served.ids, served.total))
    store = internals.createReaderStore({
      rest: fixture.rest,
      scope: () => ({ connectionId: null, profile: 'default' })
    })
    await store.init()
    fixture.calls.length = 0
  })

  const lastEntriesQuery = () => {
    const call = [...fixture.calls].reverse().find(c => c.bare === '/entries')
    assert.ok(call, 'no /entries request was made')
    return new URLSearchParams(call.query)
  }

  describe('views', () => {
    for (const view of ['unread', 'starred', 'all']) {
      it(`switching to ${view} refetches that view`, async () => {
        // Switch away first: re-selecting the view already shown is deliberately a no-op.
        await store.setView(view === 'unread' ? 'all' : 'unread')
        fixture.calls.length = 0
        await store.setView(view)
        assert.equal(lastEntriesQuery().get('view'), view)
        assert.equal(store.getState().view, view)
      })

      it(`re-selecting ${view} while it is shown does not refetch`, async () => {
        await store.setView(view)
        fixture.calls.length = 0
        await store.setView(view)
        assert.equal(fixture.calls.length, 0)
      })
    }

    it('refuses an unknown view without touching the backend', async () => {
      await store.setView('deleted')
      assert.equal(store.getState().view, 'unread')
      assert.equal(fixture.calls.length, 0)
    })

    it('resets the cursor and stream when the view changes', async () => {
      served = { total: 100, ids: [99, 98] }
      await store.loadMore()
      assert.equal(store.getState().entries.length, 4)
      await store.setView('all')
      assert.equal(lastEntriesQuery().get('before_entry_id'), null)
      assert.equal(store.getState().entries.length, 2)
    })

  })

  describe('category and feed scoping', () => {
    it('scopes the list to a category', async () => {
      await store.selectCategory(22)
      const query = lastEntriesQuery()
      assert.equal(query.get('category_id'), '22')
      assert.equal(query.get('feed_id'), null)
    })

    it('scopes the list to a feed and drops the category filter', async () => {
      await store.selectCategory(22)
      await store.selectFeed(42)
      const query = lastEntriesQuery()
      assert.equal(query.get('feed_id'), '42')
      assert.equal(query.get('category_id'), null)
    })

    it('clears the scope back to all feeds', async () => {
      // `clearScope()` is the verb for this. `selectFeed(null)` left `categoryId` in place
      // (F-R10), so it is no longer a way to clear the scope and is now a no-op.
      await store.selectCategory(22)
      await store.selectFeed(42)
      await store.clearScope()
      const query = lastEntriesQuery()
      assert.equal(query.get('feed_id'), null)
      assert.equal(query.get('category_id'), null)
    })

    it('selectFeed(null) is a no-op rather than a partial scope clear', async () => {
      await store.selectCategory(22)
      fixture.calls.length = 0
      await store.selectFeed(null)
      assert.equal(store.getState().categoryId, 22)
      assert.equal(fixture.calls.length, 0)
    })

    it('resets the stream when the scope changes', async () => {
      served = { total: 100, ids: [99, 98] }
      await store.loadMore()
      await store.selectCategory(22)
      assert.equal(lastEntriesQuery().get('before_entry_id'), null)
      assert.equal(store.getState().baseIndex, 0)
    })

    it('refuses a scope id that is not a positive integer', async () => {
      for (const bad of ['22; drop', -1, 0, 1.5, 'abc', {}]) {
        await store.selectCategory(bad)
        assert.equal(store.getState().categoryId, null, `accepted ${JSON.stringify(bad)}`)
      }
      assert.equal(fixture.calls.length, 0)
    })
  })

  describe('cursor loading', () => {
    it('advances by one bounded page with before_entry_id, limit 25, and no offset', async () => {
      served = { total: 100, ids: [99, 98] }
      await store.loadMore()
      const query = lastEntriesQuery()
      assert.equal(query.get('before_entry_id'), '102')
      assert.equal(query.get('offset'), null)
      assert.equal(query.get('limit'), '25')
    })

    it('stops loading once exhausted by upstream total', async () => {
      served = { total: 30, ids: [10, 9] }
      await store.reload()
      served = { total: 2, ids: [8, 7] }
      await store.loadMore()
      assert.equal(store.getState().exhausted, true)
      fixture.calls.length = 0
      await store.loadMore()
      assert.equal(fixture.calls.length, 0)
    })
  })

  describe('refresh', () => {
    it('refetches from the newest entries with the same filters and no write', async () => {
      await store.setView('starred')
      await store.selectCategory(22)
      served = { total: 100, ids: [99, 98] }
      await store.loadMore()
      fixture.calls.length = 0
      await store.refresh()
      const query = lastEntriesQuery()
      assert.equal(query.get('view'), 'starred')
      assert.equal(query.get('category_id'), '22')
      assert.equal(query.get('before_entry_id'), null)
      assert.deepEqual(fixture.methods(), ['GET'])
    })

    it('refreshing never asks Miniflux to crawl or mark anything', async () => {
      await store.refresh()
      for (const path of fixture.paths()) {
        for (const forbidden of ['refresh', 'mark', 'bookmark', 'fetch-content', 'save']) {
          assert.ok(!path.includes(forbidden), `${path} looks like a write`)
        }
      }
    })
  })
})
