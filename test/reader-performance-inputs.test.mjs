import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import React from 'react'
import { createReader } from '../src/client/reader.js'
import { importReader, primitives } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
import { article, summary } from './fixtures/data.mjs'
import { mount, settle } from './fixtures/mount.mjs'

async function instrumented() {
  globalThis.__SUMMARY_PARSE_COUNT__ = 0
  const source = (await readFile(new URL('../src/client/reader.js', import.meta.url), 'utf8'))
    .replace('function parseArticleHtml(html, sourceUrl) {', 'function parseArticleHtml(html, sourceUrl) { globalThis.__SUMMARY_PARSE_COUNT__++;')
  const { createReader } = await importReader(source)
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

test('sidebar only rebuilds changed feed buttons on count refresh and selection', async t => {
  const rendered = []
  const I = createReader({ ...React, createElement(type, props, ...children) {
    if (props?.['data-feed-id']) rendered.push(props['data-feed-id'])
    return React.createElement(type, props, ...children)
  } }, primitives).internals
  const library = createLibrary()
  let count = 3
  library.fixture.on('/feeds', () => ({ feeds: [
    { id: 1, title: 'First', category_id: 22, unread_count: count },
    { id: 2, title: 'Second', category_id: 22, unread_count: 1 },
    { id: 3, title: 'Orphan', category_id: 99, unread_count: 1 }
  ] }))
  const store = I.createReaderStore({ rest: library.rest, autoRead: 'off' })
  t.after(() => store.dispose())
  await store.init()
  const actions = I.createReaderActions({ store })
  const render = () => React.createElement(I.ReaderView, { state: store.getState(), actions })
  const m = await mount(render())
  t.after(() => m.unmount())
  assert.deepEqual(rendered.splice(0).sort(), ['1', '2', '3'])
  count = 2
  await settle(() => store.refresh())
  await settle(() => m.root.render(render()))
  assert.match(m.$('[data-feed-id="1"]').textContent, /First2/)
  assert.deepEqual(rendered.splice(0), ['1'])
  await store.selectFeed(2)
  await settle(() => m.root.render(render()))
  assert.equal(m.$('[data-feed-id="2"]').getAttribute('aria-current'), 'true')
  assert.deepEqual(rendered, ['2'])
})

test('refresh updates row dates and tooltips after a timezone change even with identical entries', async t => {
  const previousTZ = process.env.TZ
  t.after(() => {
    if (previousTZ === undefined) delete process.env.TZ
    else process.env.TZ = previousTZ
  })
  process.env.TZ = 'UTC'
  let now = Date.parse('2026-05-01T00:00:00Z')
  t.mock.method(Date, 'now', () => now)
  t.mock.timers.enable({ apis: ['setInterval'] })
  const lib = createLibrary({ count: 1 })
  lib.fixture.on('/entries', () => ({
    total: 1, entries: [summary(1000, { published_at: '2025-12-31T20:00:00Z' })], has_more: false, next_cursor: 1000
  }))
  const ReaderPage = createReader(React, primitives)
  const adapter = { locale: 'en', request: lib.rest, readPreference: (key, fallback) => key === 'autoRead' ? 'off' : fallback }
  const page = await mount(React.createElement(ReaderPage, { adapter, scope: { profile: 'A' } }))
  t.after(async () => { await page.unmount(); ReaderPage.dispose() })
  const date = () => {
    const label = page.$('[data-entry-date]')
    return [label.textContent, label.getAttribute('title')]
  }
  const refresh = () => settle(() => page.$('[data-control="refresh"]').click())
  assert.deepEqual(date(), ['2025-12-31', '2025-12-31 20:00'])
  process.env.TZ = 'Asia/Tokyo'
  await refresh()
  const after = date()
  now += 61_000
  await settle(() => t.mock.timers.tick(61_000))
  const afterTick = date()
  await refresh()
  const tokyo = ['01-01', '2026-01-01 05:00']
  assert.equal(lib.fixture.calls.filter(call => call.bare === '/entries').length, 3)
  assert.equal(lib.writes.length, 0)
  assert.deepEqual([after, afterTick, date()], [tokyo, tokyo, tokyo])
})

test('refresh keeps unchanged sidebar inputs but applies fresh fields and resets exposure', async t => {
  const I = createReader(React, primitives).internals
  const lib = createLibrary({ count: 5 })
  const feeds = [{ id: 1, title: 'First', category_id: 22, unread_count: 3 }]
  lib.fixture.on('/feeds', () => ({ feeds: feeds.map(feed => ({ ...feed })) }))
  lib.fixture.on('/categories', () => ({ categories: [{ id: 22, title: 'News' }] }))
  const store = I.createReaderStore({ rest: lib.rest, isVisible: () => true })
  t.after(() => store.dispose())
  await store.init()
  const initial = store.getState()
  assert.ok(store.noteExposed(1000))
  await settle(() => store.refresh())
  const same = store.getState()
  assert.equal(store.isExposed(1000), false)
  assert.notEqual(same.listKey, initial.listKey)
  assert.ok(same.feeds === initial.feeds && same.categories === initial.categories)
  feeds[0].hide_globally = true
  lib.server.get(999).starred = true
  await settle(() => store.refresh())
  const changed = store.getState()
  assert.equal(changed.feeds[0].hide_globally, true)
  assert.equal(changed.entries[1].starred, true)
  assert.equal(lib.fixture.calls.filter(c => c.bare === '/feeds').length, 3)
  assert.equal(lib.writes.length, 0)
})

test('narrow menu reuses items while closed or selecting, but updates counts, collections and language', async t => {
  let menu
  let renders = 0
  let moreMenu
  const P = { ...primitives, Menu: props => {
    if (props.className === 'miniflux-scope-menu') { menu = props; renders++ }
    else if (props.items.some(item => item.id === 'auto-read')) moreMenu = props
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
  const before = renders
  const toolbarMenu = moreMenu
  assert.ok(toolbarMenu)
  state = { ...state, pending: {}, selectedId: 103 }
  await settle(() => m.root.render(render()))
  assert.equal(renders, before, 'pending/selection change rebuilt the scope menu')
  assert.ok(moreMenu === toolbarMenu, 'pending/selection change rebuilt toolbar controls')
  state = { ...state, autoRead: 'scroll' }
  await settle(() => m.root.render(render()))
  assert.equal(moreMenu.selectedId, 'auto-read')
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
