/**
 * 0.3.3 reading/UX pass: article typography and selection, the article cache and look-ahead,
 * keyboard shortcuts, search, refresh that keeps its rows, sidebar counts and folding, the
 * narrow scope picker, relative dates and Mark all read copy.
 *
 * Synthetic SDK/transport and the minimal test DOM only; native Desktop layout, fonts, the real
 * host stylesheet and real key handling are not exercised here.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createElement as h, useSyncExternalStore } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import { FakeEvent } from './fixtures/dom.mjs'
import { ROUTES_AREA, composerCalls, resetFixture } from './fixtures/reader.mjs'
import plugin, { internals } from './fixtures/reader.mjs'
import * as data from './fixtures/data.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { createContextFixture, deferred, until } from './fixtures/rest.mjs'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const articleGets = library => library.fixture.calls.filter(call => /^\/entries\/\d+$/.test(call.bare)).map(call => Number(call.bare.split('/')[2]))
const listQueries = library => library.fixture.calls.filter(call => call.bare === '/entries').map(call => new URLSearchParams(call.query))

async function readyStore(options = {}) {
  const library = createLibrary({ count: 6, newest: 106 })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true, ...options })
  await store.init()
  return { library, store }
}

const baseState = (overrides = {}) => ({
  status: 'ready', error: null, view: 'unread', categoryId: null, feedId: null, limit: 25, offset: 0,
  total: 2, scopeKey: 'local/default', scopeGeneration: 0, configured: true,
  categories: data.categories, feeds: data.feeds, entries: [data.summary(101), data.summary(102)],
  selectedId: null, article: null, articleStatus: 'idle', articleError: null, pendingHandoff: null,
  ...overrides
})
const inert = new Proxy({}, { get: () => () => {} })
const html = (overrides = {}, narrow = false, actions = inert) =>
  renderToStaticMarkup(h(internals.ReaderView, { state: baseState(overrides), actions, narrow }))

beforeEach(() => resetFixture())

describe('0.3.3 article reading', () => {
  it('the article opts back into text selection and sits in a bounded reading column', () => {
    const markup = html({ selectedId: 101, articleStatus: 'ready', article: data.article(101, '<h2>Part</h2><ul><li>one</li></ul>') })
    assert.match(markup, /<article data-selectable-text="true"[^>]*max-width:46rem/)
    // The scroll pane owns both gutters and the title's entire top inset.
    assert.match(markup, /data-region="article"[^>]*padding:16px 24px/)
    assert.doesNotMatch(markup, /<article data-selectable-text="true"[^>]*padding/)
    assert.match(markup, /<h2>Part<\/h2>/)
    assert.match(markup, /<ul><li>one<\/li><\/ul>/)
  })

  it('one scoped stylesheet restores body typography using declared tokens only', () => {
    const css = internals.READER_CSS
    for (const rule of css.split('\n')) assert.ok(rule.startsWith('[data-plugin="dsh-miniflux-reader"] '), `unscoped rule: ${rule}`)
    for (const needle of [':where(ul) { list-style: disc', ':where(ol) { list-style: decimal', ':where(blockquote)', ':where(pre) { overflow-x: auto',
      ':where(table) { display: block', ':where(a[data-href]) { color: var(--dsw-alias-state-business-primary); cursor: pointer']) {
      assert.ok(css.includes(needle), needle)
    }
    const markup = html({ selectedId: 101, articleStatus: 'ready', article: data.article(101) })
    assert.equal((markup.match(/data-reader-styles/g) || []).length, 1)
  })

  it('while a body loads, the list row supplies its title and byline but no actions', () => {
    const markup = html({ selectedId: 102, articleStatus: 'loading', entries: [data.summary(102, { title: 'Known title', reading_time: 7 })] })
    assert.match(markup, /data-article-preview="true"/)
    assert.match(markup, /Known title/)
    assert.match(markup, /7 min read/)
    assert.match(markup, /aria-busy="true"/)
    assert.doesNotMatch(markup, /data-article-toolbar|data-article-body="true"/)
  })

  it('the byline shows local date and time plus reading time', () => {
    const markup = html({ selectedId: 101, articleStatus: 'ready', article: data.article(101, '<p>x</p>', { reading_time: 4 }) })
    assert.match(markup, new RegExp('<time dateTime="2026-10-01T10:00:00Z">' + internals.formatDateTime('2026-10-01T10:00:00Z') + '</time>'))
    assert.match(markup, /4 min read/)
  })

  it('a newly selected article starts at its top', async () => {
    const state = baseState({ selectedId: 101, articleStatus: 'ready', article: data.article(101) })
    const mounted = await mount(h(internals.ReaderView, { state, actions: inert }))
    const region = mounted.$('[data-region="article"]')
    region.scrollTop = 900
    await settle(() => mounted.root.render(h(internals.ReaderView, { state: { ...state, selectedId: 102, article: data.article(102) }, actions: inert })))
    assert.equal(region.scrollTop, 0)
    await mounted.unmount()
  })
})

describe('0.3.3 dates', () => {
  const now = new Date(2026, 9, 11, 15, 0, 0).getTime()
  it('rows read relative within a day, then Yesterday, month-day, full date', () => {
    const at = (...args) => new Date(...args).toISOString()
    assert.equal(internals.formatListDate(at(2026, 9, 11, 14, 59, 30), now), 'just now')
    assert.equal(internals.formatListDate(at(2026, 9, 11, 14, 35), now), '25 min ago')
    assert.equal(internals.formatListDate(at(2026, 9, 11, 3, 0), now), '12 h ago')
    assert.equal(internals.formatListDate(at(2026, 9, 10, 9, 0), now), 'Yesterday')
    assert.equal(internals.formatListDate(at(2026, 2, 4, 9, 0), now), '03-04')
    assert.equal(internals.formatListDate(at(2025, 11, 31, 9, 0), now), '2025-12-31')
    assert.equal(internals.formatListDate(at(2026, 9, 12, 9, 0), now), 'just now', 'future dates never read as negative ages')
    assert.equal(internals.formatListDate('not a date', now), '')
    assert.equal(internals.formatDateTime(at(2026, 9, 11, 9, 5)), '2026-10-11 09:05')
  })
})

describe('0.3.3 article cache and look-ahead', () => {
  it('reopening a cached article shows it at once and re-reads it in place', async () => {
    const { library, store } = await readyStore()
    await store.openEntry(106)
    await store.openEntry(105)
    library.fixture.on('/entries/106', () => deferred(data.article(106, '<p>Fresh.</p>', { status: 'read' })))
    const reopening = store.openEntry(106)
    assert.equal(store.getState().articleStatus, 'ready', 'a cached body needs no loading state')
    assert.equal(store.getState().article.id, 106)
    assert.match(store.getState().article.content, /Body of 106/)
    library.fixture.flush()
    await reopening
    assert.match(store.getState().article.content, /Fresh/)
    assert.equal(store.getState().article.status, 'read')
    assert.deepEqual(writeCalls(library.fixture), [])
    store.dispose()
  })

  it('a failed re-read keeps the cached copy instead of an error', async () => {
    const { library, store } = await readyStore()
    await store.openEntry(106)
    await store.openEntry(105)
    library.fixture.on('/entries/106', () => { throw new Error('offline') })
    await store.openEntry(106)
    assert.equal(store.getState().articleStatus, 'ready')
    assert.equal(store.getState().article.id, 106)
    store.dispose()
  })

  it('the next row is fetched ahead once an article is on screen, then opens instantly', async () => {
    const { library, store } = await readyStore()
    await store.openEntry(106)
    assert.deepEqual(articleGets(library), [106])
    await wait(internals.PREFETCH_DELAY + 50)
    assert.deepEqual(articleGets(library), [106, 105], 'the next row was not fetched ahead')
    library.fixture.on('/entries/105', () => deferred(data.article(105)))
    const opening = store.openEntry(105)
    assert.equal(store.getState().articleStatus, 'ready')
    library.fixture.flush()
    await opening
    assert.deepEqual(writeCalls(library.fixture), [], 'look-ahead is read-only')
    assert.deepEqual(composerCalls, [])
    store.dispose()
  })

  it('no look-ahead after leaving the article, while hidden, or after dispose', async () => {
    let visible = false
    const { library, store } = await readyStore({ isVisible: () => visible })
    await store.openEntry(106)
    await wait(internals.PREFETCH_DELAY + 50)
    assert.deepEqual(articleGets(library), [106], 'a hidden page fetched ahead')
    visible = true
    await store.openEntry(104)
    store.closeArticle()
    await wait(internals.PREFETCH_DELAY + 50)
    assert.deepEqual(articleGets(library), [106, 104])
    await store.openEntry(103)
    store.dispose()
    await wait(internals.PREFETCH_DELAY + 50)
    assert.deepEqual(articleGets(library), [106, 104, 103])
  })

  it('a look-ahead that started before Mark all read cannot cache a pre-bulk copy', async () => {
    const { library, store } = await readyStore()
    library.fixture.on('/entries/mark-all-read', (query, call) => {
      for (const state of library.server.values()) state.status = 'read'
      return { scope: call.opts.body, unread_before: 6, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' }
    })
    library.fixture.on('/entries/105', () => deferred(data.article(105, '<p>pre-bulk</p>', { status: 'unread' })))
    await store.openEntry(106)
    await until(() => library.fixture.pending.some(p => p.call.bare === '/entries/105'), 'look-ahead in flight', 600)
    const result = await store.markAllRead(store.captureMarkAll())
    assert.equal(result.status, 'applied')
    library.fixture.flush(library.fixture.pending.findIndex(p => p.call.bare === '/entries/105'))
    await wait(10)
    const opening = store.openEntry(105)
    assert.equal(store.getState().articleStatus, 'loading', 'a pre-bulk look-ahead repopulated the cache')
    library.fixture.flush(library.fixture.pending.findIndex(p => p.call.bare === '/entries/105'))
    await opening
    store.dispose()
  })

  it('an account switch drops every cached body', async () => {
    const { library, store } = await readyStore()
    await store.openEntry(106)
    await store.setScope({ connectionId: 'other', profile: 'default' })
    library.fixture.on('/entries/106', () => deferred(data.article(106)))
    const opening = store.openEntry(106)
    assert.equal(store.getState().articleStatus, 'loading', 'a body from another account was reused')
    library.fixture.flush()
    await opening
    store.dispose()
  })

  it('the cache is bounded and never stores uncertainty flags', async () => {
    const library = createLibrary({ count: 40, newest: 140 })
    const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => false, uncertaintyHoldMs: 30 })
    await store.init()
    library.fixture.on('/entries/140', () => data.article(140, '<p>x</p>', { uncertain: true }))
    await store.openEntry(140)
    assert.equal(store.getState().article.uncertain, true)
    await wait(80) // the hold has expired
    for (let id = 139; id > 139 - internals.ARTICLE_CACHE_SIZE + 1; id -= 1) await store.openEntry(id)
    library.fixture.on('/entries/140', () => deferred(data.article(140)))
    const reopening = store.openEntry(140)
    assert.equal(store.getState().articleStatus, 'ready', 'still cached at the bound')
    assert.notEqual(store.getState().article.uncertain, true, 'a cached copy resurrected an expired hold')
    library.fixture.flush()
    await reopening
    await store.openEntry(100)
    await store.openEntry(99)
    library.fixture.on('/entries/138', () => deferred(data.article(138)))
    const evicted = store.openEntry(138)
    assert.equal(store.getState().articleStatus, 'loading', 'the oldest body was evicted')
    library.fixture.flush()
    await evicted
    store.dispose()
  })
})

describe('0.3.3 keyboard', () => {
  const root = { contains: target => target?.inside === true, querySelector: () => field }
  let field
  const press = (key, { target = { inside: true, tagName: 'DIV' }, ...extra } = {}) => {
    const event = { key, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...extra }
    return { event, acted: null }
  }
  const run = (key, actions, state, options) => {
    const { event } = press(key, options)
    const acted = internals.readerShortcut(event, { root, actions, state })
    return { acted, prevented: event.defaultPrevented }
  }
  const recorder = () => {
    const calls = []
    const handler = { get: (_t, name) => (...args) => { calls.push([name, ...args]); return name === 'openAdjacent' ? 1 : undefined } }
    return { calls, actions: new Proxy({}, handler) }
  }
  const reading = (overrides = {}) => baseState({ selectedId: 101, articleStatus: 'ready', article: data.article(101), pending: {}, ...overrides })

  it('maps the reader keys to the same actions as its buttons', () => {
    field = { focused: false, focus() { this.focused = true } }
    const { calls, actions } = recorder()
    for (const key of ['j', 'n', 'k', 'p', 'm', 's', 'f', 'v', 'o', 'r', '/', '?', 'Escape']) {
      assert.equal(run(key, actions, reading()).prevented, true, key)
    }
    assert.deepEqual(calls, [
      ['openAdjacent', 1], ['openAdjacent', 1], ['openAdjacent', -1], ['openAdjacent', -1],
      ['setRead', 101, true], ['setStarred', 101, true], ['setStarred', 101, true],
      ['openExternal', 'https://example.org/101'], ['openExternal', 'https://example.org/101'],
      ['refresh'], ['toggleShortcuts'], ['closeArticle']
    ])
    assert.equal(field.focused, true)
  })

  it('never acts in a text field, with a modifier, outside the reader or during IME composition', () => {
    const { calls, actions } = recorder()
    for (const target of [{ inside: true, tagName: 'INPUT' }, { inside: true, tagName: 'TEXTAREA' }, { inside: true, isContentEditable: true }, { inside: false, tagName: 'DIV' }]) {
      assert.equal(run('j', actions, reading(), { target }).acted, false)
    }
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'isComposing']) {
      assert.equal(run('j', actions, reading(), { [modifier]: true }).acted, false, modifier)
    }
    assert.equal(run('j', actions, reading(), { defaultPrevented: true }).acted, false)
    assert.deepEqual(calls, [])
  })

  it('write keys respect pending, uncertain and held articles exactly like the disabled buttons', () => {
    const { calls, actions } = recorder()
    for (const state of [
      reading({ pending: { 101: { read: 1, starred: 1 } } }),
      reading({ article: data.article(101, '<p>x</p>', { uncertain: true }) }),
      reading({ bulkHold: { label: 'All feeds', detail: 'unknown' } }),
      reading({ articleStatus: 'loading' })
    ]) {
      assert.equal(run('m', actions, state).acted, false)
      assert.equal(run('s', actions, state).acted, false)
    }
    assert.deepEqual(calls, [])
  })

  it('Escape closes the shortcuts panel before the article', () => {
    const { calls, actions } = recorder()
    run('Escape', actions, reading({ showShortcuts: true }))
    assert.deepEqual(calls, [['toggleShortcuts']])
  })

  it('J/K open rows like a click: an unread row is marked read; none open starts at the first row in view', async () => {
    const { library, store } = await readyStore()
    store.setListViewport(2, 176)
    assert.equal(store.openAdjacent(1), 104, 'with nothing open, J opens the first row in view')
    await until(() => writeCalls(library.fixture).length === 1)
    assert.deepEqual(writeCalls(library.fixture)[0].opts.body, { entry_ids: [104], status: 'read' })
    assert.equal(store.openAdjacent(1), 103)
    assert.equal(store.openAdjacent(-1), 104)
    await until(() => store.getState().selectedId === 104 && store.getState().articleStatus === 'ready')
    assert.equal(writeCalls(library.fixture).filter(call => call.bare === '/entries/status').length, 2, '104 was already read')
    store.dispose()
  })

  it('J near the end of the loaded rows asks for more', async () => {
    const library = createLibrary({ count: 60, newest: 160 })
    const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true })
    await store.init()
    const before = listQueries(library).length
    await store.openEntry(139)
    store.openAdjacent(1)
    await until(() => listQueries(library).length === before + 1, 'load more')
    assert.equal(listQueries(library).at(-1).get('before_entry_id'), '136')
    store.dispose()
  })

  it('the mounted page listens only while mounted', async () => {
    const library = createLibrary({ count: 3, newest: 103 })
    const harness = createContextFixture(library.rest)
    plugin.register(harness.ctx)
    const render = () => harness.registered.find(c => c.area === ROUTES_AREA).render()
    const mounted = await mount(render())
    await settleUntil(() => mounted.$('[data-entry-id="103"]'))
    await settle(() => document.body.dispatchEvent(new FakeEvent('keydown', { key: 'j' })))
    await settleUntil(() => mounted.$('[data-article-body="true"]'), 'J opened an article')
    assert.equal(mounted.$('[data-entry-row="103"]').getAttribute('data-selected'), 'true')
    await settle(() => document.body.dispatchEvent(new FakeEvent('keydown', { key: '?' })))
    assert.ok(mounted.$('[data-shortcuts-help]'))
    await mounted.unmount()
    harness.cleanup()
  })
})

describe('0.3.3 search', () => {
  it('normalizes text the way the backend accepts it', () => {
    assert.equal(internals.normalizeSearch('  rust\tlang  '), 'rust lang')
    assert.equal(internals.normalizeSearch('a b'), 'a b')
    assert.equal(internals.normalizeSearch('x'.repeat(250)).length, 200)
    assert.equal(internals.normalizeSearch(null), '')
  })

  it('a search reloads from the newest match, closes the article and is cleared by an account switch', async () => {
    const { library, store } = await readyStore()
    await store.openEntry(106)
    await store.setSearch('  feed  readers ')
    assert.equal(listQueries(library).at(-1).get('search'), 'feed  readers')
    assert.equal(listQueries(library).at(-1).get('before_entry_id'), null)
    assert.equal(store.getState().selectedId, null)
    assert.equal(store.captureMarkAll(), null, 'Mark all read never narrows to a search')
    await store.setSearch('')
    assert.equal(listQueries(library).at(-1).get('search'), null)
    await store.setSearch('again')
    await store.setScope({ connectionId: 'other', profile: 'default' })
    assert.equal(store.getState().search, '')
    store.dispose()
  })

  it('a backend that ignores the search filter is reported, never shown as matches', async () => {
    const { library, store } = await readyStore()
    library.fixture.on('/entries', { total: 6, entries: [data.summary(106)] }) // pre-0.3.3: no echo
    await store.setSearch('rust')
    assert.equal(store.getState().status, 'error')
    assert.match(store.getState().error, /does not support search/)
    assert.equal(store.getState().entries.length, 0)
    store.dispose()
  })

  it('the toolbar search applies after a pause, Enter applies at once, Escape clears', async () => {
    const searches = []
    const actions = { setSearch: text => searches.push(text), toggleShortcuts() {}, refresh() {} }
    const mounted = await mount(h(internals.ReaderView, { state: baseState(), actions }))
    const input = mounted.$('[data-control="search"]')
    assert.equal(input.getAttribute('aria-label'), 'Search articles')
    // Typing changes the value underneath React's tracker, as a real keystroke does.
    const type = text => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, text); input.dispatchEvent(new FakeEvent('input')) }
    await settle(() => type('news'))
    assert.deepEqual(searches, [])
    await settle(() => wait(450))
    assert.deepEqual(searches, ['news'])
    await settle(() => type('news today'))
    await settle(() => input.dispatchEvent(new FakeEvent('keydown', { key: 'Enter' })))
    assert.deepEqual(searches, ['news', 'news today'])
    await settle(() => input.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })))
    assert.deepEqual(searches, ['news', 'news today', ''])
    await settle(() => wait(450))
    assert.equal(searches.length, 3, 'no duplicate apply after the pause')
    await mounted.unmount()
  })

  it('an empty result names the search; Mark all read is unavailable while it applies', () => {
    const markup = html({ search: 'zzz', entries: [] }, false, { ...inert, markAllRead() {}, captureMarkAll() {}, setSearch() {} })
    assert.match(markup, /No articles match “zzz”/)
    assert.match(markup, /data-action="mark-all-read"[^>]*disabled=""/)
  })
})

describe('0.3.3 refresh keeps its rows', () => {
  it('passive reads stay off while the replacement page loads', async () => {
    const library = createLibrary({ count: 6, newest: 106 })
    const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'scroll', isVisible: () => true })
    await store.init()
    store.registerListVisibility(() => true)
    store.resetScrollEvidence(true)
    library.fixture.on('/entries', () => deferred({ total: 1, entries: [data.summary(106)] }))
    const refreshing = store.refresh()
    assert.equal(store.getState().status, 'loading')
    assert.equal(store.getState().refreshing, true)
    assert.equal(store.getState().entries.length, 6, 'rows stay on screen')
    store.noteExposed(106)
    store.noteScrollCrossings([106], store.getState().queryGeneration)
    assert.equal(store.getScrollBounds().candidates, 0, 'a crossing during a refresh authorized a read')
    assert.equal(await store.loadMore(), undefined)
    library.fixture.flush()
    await refreshing
    assert.equal(store.getState().refreshing, false)
    assert.deepEqual(store.getState().entries.map(e => e.id), [106])
    assert.deepEqual(writeCalls(library.fixture), [])
    store.dispose()
  })
})

describe('0.3.3 sidebar', () => {
  it('counts appear only when non-zero, and All feeds carries the total', () => {
    const markup = html()
    assert.match(markup, /data-sidebar-item="all"[^>]*>.*?All feeds.*?data-unread-count="5"/)
    assert.match(markup, /data-category-id="22".*?data-unread-count="5"/)
    assert.doesNotMatch(markup, /data-unread-count="0"/)
  })

  it('a folded category hides its feeds unless one of them is selected, and the choice persists', async () => {
    const library = createLibrary({ count: 3, newest: 103 })
    const harness = createContextFixture(library.rest)
    plugin.register(harness.ctx)
    const render = () => harness.registered.find(c => c.area === ROUTES_AREA).render()
    let mounted = await mount(render())
    await settleUntil(() => mounted.$('[data-entry-id="103"]'))
    assert.ok(mounted.$('[data-category-feeds="22"]'))
    await settle(() => mounted.$('[data-category-toggle="22"]').click())
    assert.equal(mounted.$('[data-category-feeds="22"]'), null)
    assert.equal(mounted.$('[data-category-toggle="22"]').getAttribute('aria-expanded'), 'false')
    assert.deepEqual(harness.ctx.storage.get('collapsedCategories'), [22])
    await mounted.unmount()
    mounted = await mount(render())
    await settleUntil(() => mounted.$('[data-entry-id="103"]'))
    assert.equal(mounted.$('[data-category-feeds="22"]'), null, 'folding did not survive a remount')
    assert.deepEqual(writeCalls(library.fixture), [])
    await mounted.unmount()
    harness.cleanup()
    const selected = html({ collapsedCategories: [22], feedId: 42 })
    assert.match(selected, /data-category-feeds="22"/, 'the selected feed stays visible')
  })
})

describe('0.3.3 narrow scope picker', () => {
  it('one scope picker lists categories with their feeds and drives the same actions', async () => {
    const calls = []
    const actions = { ...Object.fromEntries(['setView', 'refresh', 'closeArticle'].map(n => [n, () => {}])),
      clearScope: () => calls.push('all'), selectCategory: id => calls.push('category ' + id), selectFeed: id => calls.push('feed ' + id) }
    // Re-choosing the current scope is a no-op (as in the SDK's Radix Select), so start inside Tech.
    const mounted = await mount(h(internals.ReaderView, { state: baseState({ categoryId: 22 }), actions, narrow: true }))
    const open = () => settle(() => mounted.$('[data-control="narrow-scope"]').click())
    await open()
    assert.deepEqual(document.body.querySelectorAll('[role="menuitem"]').map(option => option.textContent), ['All feeds · 5', 'All of Tech · 5', 'Example Feed · 3', 'All of News', 'Other Feed'])
    await settle(() => document.body.querySelector('[role="menuitem"][data-value="category:22"]').click())
    assert.deepEqual(calls, [])
    for (const value of ['feed:42', 'category:23', 'all']) {
      await open()
      await settle(() => document.body.querySelector(`[role="menuitem"][data-value="${value}"]`).click())
    }
    assert.deepEqual(calls, ['feed 42', 'category 23', 'all'])
    await mounted.unmount()
  })
})

describe('0.3.3 rows', () => {
  it('a row whose read write is pending shows it without claiming success', () => {
    const markup = html({ pending: { 101: { read: 1, starred: 0 } } })
    assert.match(markup, /data-entry-row="101"[^>]*data-pending="true"/)
    assert.match(markup, /data-entry-saving="true"/)
    assert.match(markup, /data-entry-id="101"[^>]*data-entry-status="unread"/)
    assert.match(markup, /data-entry-row="102"[^>]*data-pending="false"/)
  })
})

describe('Mark all read notice', () => {
  it('a bulk that went through shows nothing above the list; a refusal shows its reason', () => {
    for (const bulk of [
      { status: 'pending', label: 'Tech' },
      { status: 'applied', label: 'Tech', unreadBefore: 42, remaining: 0, newer: 0 },
      { status: 'nothing', label: 'Tech' },
      { status: 'mismatch', label: 'Tech', unreadBefore: 5, remaining: 2, newer: null },
      { status: 'unverified', label: 'Tech', message: 'x' }
    ]) assert.doesNotMatch(html({ bulk }), /data-bulk-outcome/, bulk.status)
    assert.match(html({ bulk: { status: 'refused', label: 'Tech', message: 'Nothing was marked read. Busy.' } }),
      /data-bulk-outcome="refused"[^]*Nothing was marked read\. Busy\./)
  })
})

describe('0.3.3 Chinese labels', () => {
  afterEach(() => internals.applyLocale('en'))

  it('the Chinese set has exactly the English keys and value types', () => {
    assert.deepEqual(Object.keys(internals.ZH).sort(), Object.keys(internals.EN).sort())
    for (const [key, value] of Object.entries(internals.EN)) {
      assert.equal(typeof internals.ZH[key], typeof value, key)
      if (typeof value === 'function') assert.equal(typeof internals.ZH[key]('Tech', 3), 'string', key)
    }
    assert.equal(internals.ZH.shortcutList.length, internals.EN.shortcutList.length)
  })

  it('follows the app language stamped on <html lang>, and English otherwise', () => {
    const root = document.documentElement
    try {
      root.setAttribute('lang', 'zh-CN')
      assert.equal(internals.detectLocale(), 'zh')
      root.setAttribute('lang', 'zh-Hant-TW')
      assert.equal(internals.detectLocale(), 'zh')
      root.setAttribute('lang', 'en-GB')
      assert.equal(internals.detectLocale(), 'en')
    } finally {
      root.setAttribute('lang', 'en')
    }
  })

  it('switches every rendered label and back', () => {
    internals.applyLocale('zh')
    const zh = html({ selectedId: 101, articleStatus: 'ready', article: data.article(101) }, false, { ...inert, setSearch() {}, toggleShortcuts() {}, markAllRead() {}, captureMarkAll() {}, setRead() {} })
    for (const text of ['全部订阅', '搜索这个视图…', '全部标为已读', '打开原文', '约 3 分钟读完']) assert.ok(zh.includes(text), text)
    assert.doesNotMatch(zh, /All feeds|Search this view|Mark all read|min read/)
    assert.equal(internals.formatListDate(new Date(Date.now() - 5 * 60000).toISOString()), '5 分钟前')
    internals.applyLocale('en')
    const en = html()
    assert.match(en, /All feeds/)
    assert.doesNotMatch(en, /全部订阅/)
  })
})
