/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * Miniflux's "Hide entries in global unread list": the All feeds count leaves out feeds and
 * categories hidden from the global unread list, as Miniflux's own Unread count does. The list
 * itself is filtered by the backend (tests/python/test_v8_global_unread.py).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { mount, settle } from './fixtures/mount.mjs'

import { internals } from './fixtures/reader.mjs'

const { totalUnreadOf } = internals
const categories = [
  { id: 1, title: 'News', unread_count: 10, feed_count: 2 },
  { id: 2, title: 'Noise', unread_count: 7, feed_count: 1 }
]
const feeds = [
  { id: 11, category_id: 1, unread_count: 4 },
  { id: 12, category_id: 1, unread_count: 6 },
  { id: 21, category_id: 2, unread_count: 7 }
]

test('nothing hidden: the category totals, as before', () => {
  assert.equal(totalUnreadOf(categories, feeds), 17)
  assert.equal(totalUnreadOf([], feeds), 17)
})

test('a hidden feed is left out of the All feeds count', () => {
  assert.equal(totalUnreadOf(categories, feeds.map(f => f.id === 12 ? { ...f, hide_globally: true } : f)), 11)
})

test('a hidden category leaves out every feed in it (both model helper and mounted sidebar)', async () => {
  const hiddenCategories = categories.map(c => c.id === 2 ? { ...c, hide_globally: true } : c)
  assert.equal(totalUnreadOf(hiddenCategories, feeds), 10)
  const state = { status: 'ready', view: 'unread', configured: true, categoryId: null, feedId: null,
    entries: [], total: 0, article: null, articleStatus: 'idle', selectedId: null, autoRead: 'off',
    categories: hiddenCategories,
    feeds: feeds.map(f => ({ ...f, title: 'Feed ' + f.id })) }
  const page = await mount(createElement(internals.ReaderView, { state, actions: { setView() {}, clearScope() {}, selectCategory() {}, selectFeed() {}, refresh() {} } }))
  try {
    assert.equal(page.$('[data-sidebar-item="all"]').querySelector('[data-unread-count]').getAttribute('data-unread-count'), '10')
    assert.match(page.$('[data-category-id="2"]').querySelector('[data-unread-count]').getAttribute('title'), /Hidden from global unread/)
  } finally { await page.unmount() }
})

test('sidebar explains a category count larger than global unread without changing either scope', async () => {
  const state = { status: 'ready', view: 'unread', configured: true, categoryId: null, feedId: null,
    entries: [], total: 0, article: null, articleStatus: 'idle', selectedId: null, autoRead: 'off',
    categories: [{ id: 1, title: 'News', unread_count: 5414 }, { id: 2, title: 'Other', unread_count: 119 }],
    feeds: [{ id: 11, category_id: 1, title: 'Visible', unread_count: 2804 },
      { id: 12, category_id: 1, title: 'Hidden', unread_count: 2610, hide_globally: true },
      { id: 21, category_id: 2, title: 'Other', unread_count: 119 }] }
  const selected = []
  const actions = { setView() {}, clearScope() {}, selectCategory: id => selected.push(id), selectFeed() {}, refresh() {} }
  const page = await mount(createElement(internals.ReaderView, { state, actions }))
  try {
    assert.equal(page.$('[data-sidebar-item="all"]').querySelector('[data-unread-count]').getAttribute('data-unread-count'), '2923')
    const category = page.$('[data-category-id="1"]').querySelector('[data-sidebar-item="category"]')
    assert.equal(category.querySelector('[data-unread-count]').getAttribute('data-unread-count'), '5414')
    assert.match(category.querySelector('[data-unread-count]').getAttribute('title'), /Includes feeds hidden/)
    assert.match(page.$('[data-feed-id="12"]').querySelector('[data-unread-count]').getAttribute('title'), /Hidden from global unread/)
    assert.equal(page.$('[data-hidden-from-unread]'), null, 'Scope hints do not add permanent icons')
    await settle(() => category.click())
    assert.deepEqual(selected, [1], 'The category still opens its complete unread scope')
  } finally { await page.unmount() }
})
