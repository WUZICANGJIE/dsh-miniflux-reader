import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import React from 'react'
import { createReader } from '../src/client/reader.js'
import { primitives } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
import { article } from './fixtures/data.mjs'
import { mount, settle } from './fixtures/mount.mjs'

async function instrumented() {
  globalThis.__SUMMARY_PARSE_COUNT__ = 0
  const source = (await readFile(new URL('../src/client/reader.js', import.meta.url), 'utf8'))
    .replace('function parseArticleHtml(html, sourceUrl) {', 'function parseArticleHtml(html, sourceUrl) { globalThis.__SUMMARY_PARSE_COUNT__++;')
    .replace("'./ui.js'", JSON.stringify(new URL('../src/client/ui.js', import.meta.url).href))
  const { createReader } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  return createReader(React, primitives).internals
}

test('summary input tracks every prompt field, reuses status-only clones, and retains only one input', async () => {
  const I = await instrumented()
  const base = article(42, '<p>Original content</p>')
  const key = I.summaryKeyForArticle('A', base)
  assert.equal(globalThis.__SUMMARY_PARSE_COUNT__, 1)
  assert.equal(I.summaryKeyForArticle('A', { ...base, status: 'read', starred: true, uncertain: true }), key)
  assert.equal(globalThis.__SUMMARY_PARSE_COUNT__, 1)
  const changes = { content: '<p>New content</p>', title: 'New title', feed_title: 'New feed', author: 'New author',
    published_at: '2026-11-12T12:00:00Z', url: 'https://new.example.org/', id: 43 }
  for (const [field, value] of Object.entries(changes)) {
    assert.notEqual(I.summaryKeyForArticle('A', { ...base, [field]: value }), key, field)
  }
  const count = globalThis.__SUMMARY_PARSE_COUNT__
  assert.equal(I.summaryKeyForArticle('A', base), key)
  assert.equal(globalThis.__SUMMARY_PARSE_COUNT__, count + 1, 'earlier article inputs must not be retained as a history')
})

test('summary input is released on view detachment, account generation changes and disposal', async () => {
  const I = await instrumented()
  const base = article(42, '<p>Stored</p>')
  let scope = 'A'
  const controller = I.createHandoffController({ getScope: () => scope })
  const detach = controller.attachView()
  const key = I.summaryKeyForArticle(scope, base)
  detach()
  assert.equal(I.summaryKeyForArticle(scope, base), key)
  assert.equal(globalThis.__SUMMARY_PARSE_COUNT__, 2)
  scope = 'B'; controller.changeScope()
  scope = 'A'; controller.changeScope()
  assert.equal(I.summaryKeyForArticle(scope, base), key)
  assert.equal(globalThis.__SUMMARY_PARSE_COUNT__, 3)
  controller.dispose()
  I.summaryKeyForArticle(scope, base)
  assert.equal(globalThis.__SUMMARY_PARSE_COUNT__, 4)
})

test('narrow menu reuses items while closed or selecting, but updates counts, collections and language', async t => {
  let menu
  const P = { ...primitives, Menu: props => {
    if (props.className === 'miniflux-scope-menu') menu = props
    return React.createElement(primitives.Menu, props)
  } }
  const I = createReader(React, P).internals
  I.applyLocale('en')
  const library = createLibrary({ count: 3, newest: 103 })
  const store = I.createReaderStore({ rest: library.rest, scope: { profile: 'A' }, autoRead: 'off' })
  t.after(() => store.dispose())
  await store.init()
  const categories = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, title: 'Category ' + (i + 1), unread_count: 25 }))
  const feeds = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, category_id: i % 20 + 1, title: 'Feed ' + (i + 1), unread_count: 1 }))
  feeds.push({ id: 501, category_id: 999, title: 'Orphan', unread_count: 2 })
  let state = { ...store.getState(), categories, feeds }
  const actions = I.createReaderActions({ store })
  const render = () => React.createElement(I.ReaderView, { state, actions, layout: 'split' })
  const m = await mount(render())
  t.after(() => m.unmount())
  const initial = menu.items
  assert.equal(menu.open, false)
  assert.deepEqual(initial.slice(0, 5).map(item => item.id), ['all', 'separator:1', 'category:1', 'feed:1', 'feed:21'])
  assert.equal(initial.at(-1).id, 'feed:501')
  state = { ...state, pending: { 103: { read: 1 } }, feedId: 21 }
  await settle(() => m.root.render(render()))
  assert.equal(menu.items, initial)
  assert.equal(menu.selectedId, 'feed:21')
  assert.match(m.$('[data-control="narrow-scope"]').getAttribute('aria-label'), /Feed 21 · 1/)
  state = { ...state, feeds: feeds.map(feed => feed.id === 21 ? { ...feed, unread_count: 99 } : feed) }
  await settle(() => m.root.render(render()))
  assert.notEqual(menu.items, initial)
  assert.match(m.$('[data-control="narrow-scope"]').getAttribute('aria-label'), /Feed 21 · 99/)
  state = { ...state, feedId: null, categoryId: 1, categories: categories.map(category => category.id === 1 ? { ...category, title: 'Renamed' } : category) }
  await settle(() => m.root.render(render()))
  assert.match(m.$('[data-control="narrow-scope"]').getAttribute('aria-label'), /Renamed/)
  const english = menu.items
  I.applyLocale('zh')
  await settle(() => m.root.render(render()))
  assert.notEqual(menu.items, english)
  assert.ok(menu.items[0].text.startsWith(I.ZH.allFeeds))
  assert.equal(menu.items.find(item => item.id === 'label:other').text, I.ZH.otherFeeds)
})
