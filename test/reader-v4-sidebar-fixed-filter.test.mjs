/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { internals } from './fixtures/reader.mjs'
import { mount, settle } from './fixtures/mount.mjs'
import { FakeEvent } from './fixtures/dom.mjs'

const state = {
  status: 'ready', view: 'unread', categories: [{ id: 1, title: 'Group', unread_count: 0 }],
  feeds: Array.from({ length: 40 }, (_, i) => ({ id: i + 1, category_id: 1, title: `Feed ${i + 1}`, unread_count: 0 })),
  categoryId: null, feedId: null, entries: [], total: 0, article: null, articleStatus: 'idle',
  selectedId: null, configured: true, autoRead: 'off'
}

test('sidebar filter is full width outside the independently scrolling subscriptions', async () => {
  const calls = []
  const actions = { setView: value => calls.push(value), clearScope() {}, selectCategory() {}, selectFeed() {}, refresh() {} }
  const page = await mount(createElement(internals.ReaderView, { state, actions }))
  try {
    const sidebar = page.$('[data-region="sidebar"]')
    const header = sidebar.querySelector('[data-sidebar-filter]')
    const subscriptions = sidebar.querySelector('[data-sidebar-subscriptions]')
    assert.ok(header, 'a stationary header is separate from subscription scrolling')
    assert.ok(subscriptions)
    assert.equal(header.parentElement, sidebar)
    assert.equal(subscriptions.parentElement, sidebar)
    assert.equal(sidebar.style.overflow, 'hidden')
    assert.equal(sidebar.style.minHeight, '0')
    assert.equal(header.style.flexShrink, '0')
    assert.equal(subscriptions.style.overflowY, 'auto')
    assert.equal(subscriptions.style.minHeight, '0')
    assert.equal(header.style.paddingLeft, subscriptions.style.paddingLeft)
    assert.equal(header.style.paddingRight, subscriptions.style.paddingRight)
    const control = header.querySelector('[role="tablist"]')
    assert.ok(/(?:^|\s)w-full(?:\s|$)/.test(control.getAttribute('class') || ''), 'use SDK supported className for width, not ignored style')
    assert.equal(subscriptions.querySelector('[role="tablist"]'), null)
    assert.equal(subscriptions.querySelectorAll('[data-feed-id]').length, 40)
    assert.match(subscriptions.textContent, /All feeds/)
    subscriptions.scrollTop = 300
    subscriptions.dispatchEvent(new FakeEvent('scroll'))
    for (const value of ['starred', 'all', 'unread']) {
      await settle(() => control.querySelector(`[data-value="${value}"]`).click())
    }
    assert.deepEqual(calls, ['starred', 'all', 'unread'])
  } finally { await page.unmount() }
})

test('narrow filters keep their current layout and controls', async () => {
  const page = await mount(createElement(internals.ReaderView, { state, actions: { setView() {}, refresh() {} }, narrow: true }))
  try {
    assert.equal(page.$('[data-region="sidebar"]'), null)
    const control = page.$('[role="tablist"]')
    assert.ok(control)
    assert.equal(/(?:^|\s)w-full(?:\s|$)/.test(control.getAttribute('class') || ''), false)
  } finally { await page.unmount() }
})
