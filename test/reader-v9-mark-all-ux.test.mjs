/**
 * Mark all read UX optimizations:
 * - Client timeout aligned with backend (MARK_ALL_TIMEOUT_MS = 85000).
 * - Concise single-row pending feedback on button and BulkNotice (0s / >=3s elapsed,
 *   no slow-warning essay at >=10s, no data-bulk-outcome while pending).
 * - Concise 2-line hold notice with live M:SS countdown from holdView().until,
 *   deduplicated/localized hold copy, and concise tooltips on disabled controls.
 * - Clean openClickedEntry() during hold: opens article without writeErrors / warning badges
 *   or intent/suppression mutation, while still returning { status: 'uncertain' }.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { click } from './fixtures/dom.mjs'
import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import * as data from './fixtures/data.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { createContextFixture, deferred } from './fixtures/rest.mjs'
import plugin, { ROUTES_AREA, internals, resetFixture } from './fixtures/reader.mjs'

const BULK = '/entries/mark-all-read'
const SERVER_UNKNOWN = 'Miniflux may or may not have applied this change. Changes to these articles are paused for 10 minutes; refresh can show only an observation, not safe clearance.'

const baseState = (overrides = {}) => ({
  status: 'ready', error: null, view: 'unread', categoryId: null, feedId: null, limit: 25, offset: 0,
  total: 2, scopeKey: 'local/default', scopeGeneration: 0, configured: true,
  categories: data.categories, feeds: data.feeds, entries: [data.summary(101), data.summary(102)],
  selectedId: null, article: null, articleStatus: 'idle', articleError: null, pendingHandoff: null,
  ...overrides
})
const inert = new Proxy({}, { get: () => () => {} })

/** Deterministic clock + interval controller (leaves setTimeout untouched for React/mount). */
function mockIntervalClock(t, startAt = 1_700_000_000_000) {
  let at = startAt
  let nextId = 1
  const intervals = new Map()
  t.mock.method(Date, 'now', () => at)
  t.mock.method(globalThis, 'setInterval', (fn, ms) => {
    const id = nextId++
    const handle = { id, fn, ms, nextAt: at + ms, unref() {} }
    intervals.set(id, handle)
    return handle
  })
  t.mock.method(globalThis, 'clearInterval', handle => {
    if (handle && typeof handle === 'object') intervals.delete(handle.id)
    else intervals.delete(handle)
  })
  return {
    now: () => at,
    activeCount: (ms = null) => ms === null ? intervals.size : [...intervals.values()].filter(i => i.ms === ms).length,
    async advance(ms) {
      const target = at + ms
      for (;;) {
        let earliest = null
        for (const entry of intervals.values()) {
          if (entry.nextAt <= target && (!earliest || entry.nextAt < earliest.nextAt)) earliest = entry
        }
        if (!earliest) break
        at = earliest.nextAt
        earliest.nextAt += earliest.ms
        await settle(() => { earliest.fn() })
      }
      at = target
    }
  }
}

let mounted, harness, library
beforeEach(() => {
  resetFixture()
  internals.applyLocale('en')
})
afterEach(async () => {
  if (mounted) await mounted.unmount()
  mounted = null
  if (harness) harness.cleanup()
  harness = null
  internals.applyLocale('en')
})

async function mountReader(answer) {
  library = createLibrary({ count: 3, newest: 103 })
  library.fixture.on(BULK, (query, call) => (answer || (() => {
    const unread = [...library.server.values()].filter(e => e.status === 'unread')
    unread.forEach(e => { e.status = 'read' })
    return { scope: call.opts.body, unread_before: unread.length, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' }
  }))(call.opts.body, call))
  harness = createContextFixture(library.rest)
  plugin.register(harness.ctx)
  mounted = await mount(harness.registered.find(c => c.area === ROUTES_AREA).render())
  await settleUntil(() => mounted.$('[data-entry-id="103"]'), 'rows')
}

describe('Mark all read UX optimizations', () => {
  it('passes timeoutMs: 85000 on PUT /entries/mark-all-read and exposes MARK_ALL_TIMEOUT_MS', async () => {
    assert.equal(internals.MARK_ALL_TIMEOUT_MS, 85000)
    const lib = createLibrary({ count: 3, newest: 103 })
    lib.fixture.on(BULK, (query, call) => ({
      scope: call.opts.body, unread_before: 3, sent: true, uncertain: false,
      remaining_unread: 0, newer_unread: 0, outcome: 'applied'
    }))
    const store = internals.createReaderStore({ rest: lib.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true })
    await store.init()
    const result = await store.markAllRead(store.captureMarkAll())
    assert.equal(result.status, 'applied')
    const bulkCall = writeCalls(lib.fixture).find(c => c.bare === BULK)
    assert.equal(bulkCall.opts.timeoutMs, 85000)
    store.dispose()
  })

  it('hides pending bar under 3s for fast mark-all-read and shows single-row pending bar at >=3s with clean timer teardown', async t => {
    const clock = mockIntervalClock(t)
    let answer
    await mountReader(body => {
      answer = { scope: body, unread_before: 3, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' }
      return deferred(undefined)
    })

    const btn = () => mounted.$('[data-action="mark-all-read"]')
    const pendingBanner = () => mounted.$('[data-bulk-pending="true"]')
    await settle(() => click(btn()))
    await settleUntil(() => btn().getAttribute('aria-busy') === 'true', 'button busy')

    // Button shows plain busy copy with aria-busy and no spinning icon; NO pending bar yet at 0s
    assert.equal(btn().disabled, true)
    assert.equal(btn().getAttribute('aria-busy'), 'true')
    assert.equal(btn().querySelector('[data-spinning="true"]'), null, 'button renders no spinning icon')
    assert.equal(btn().textContent, 'Marking…')
    assert.equal(pendingBanner(), null, 'no layout-jumping pending bar at 0s')
    assert.equal(mounted.$('[data-bulk-outcome]'), null)
    assert.equal(clock.activeCount(1000), 1)

    // 2s: still no pending bar underneath
    await clock.advance(2000)
    assert.equal(pendingBanner(), null, 'no pending bar at 2s')

    // 3s: single compact row appears with scope + elapsed seconds, no spinner, no data-bulk-outcome
    await clock.advance(1000)
    assert.ok(pendingBanner(), 'pending bar appears at 3s')
    assert.equal(mounted.$('[data-bulk-outcome]'), null)
    assert.equal(pendingBanner().getAttribute('role'), null, 'outer pending wrapper is not a live region')
    const pendingStatus = pendingBanner().querySelector('[role="status"]')
    assert.ok(pendingStatus, 'non-ticking pending text carries role="status"')
    assert.equal(pendingStatus.textContent, 'Marking All feeds…')
    assert.equal(mounted.$('[data-bulk-elapsed]').closest('[role="status"]'), null, 'ticking elapsed counter stays outside live region')
    assert.equal(pendingBanner().querySelector('[data-spinning="true"]'), null, 'pending banner renders no spinning icon')
    assert.match(pendingBanner().textContent, /^Marking All feeds…3s$/)
    assert.equal(mounted.$('[data-bulk-elapsed]').textContent, '3s')
    assert.doesNotMatch(pendingBanner().textContent, /Reading still works/i)

    // 12s: elapsed updates; still NO slow-warning essay
    await clock.advance(9000)
    assert.equal(mounted.$('[data-bulk-elapsed]').textContent, '12s')
    assert.equal(mounted.$('[data-bulk-slow-warning]'), null)
    assert.doesNotMatch(pendingBanner().textContent, /time out|Reading still works/i)

    // Settle bulk: pending banner disappears, button restores, interval cleaned up
    library.fixture.pending[0].value = answer
    await settle(() => library.fixture.flush())
    await settleUntil(() => btn().getAttribute('aria-busy') === null, 'settled')
    assert.equal(pendingBanner(), null)
    assert.equal(btn().textContent, 'Mark all read')
    assert.equal(btn().querySelector('[data-spinning="true"]'), null)
    assert.equal(clock.activeCount(1000), 0, 'pending interval cleaned up on settle')
  })

  it('fast mark-all-read completing before 3s never pops up a pending bar and cleans up its timer', async t => {
    const clock = mockIntervalClock(t)
    let answer
    await mountReader(body => {
      answer = { scope: body, unread_before: 3, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' }
      return deferred(undefined)
    })
    const btn = () => mounted.$('[data-action="mark-all-read"]')
    await settle(() => click(btn()))
    await settleUntil(() => btn().getAttribute('aria-busy') === 'true', 'button busy')
    assert.equal(btn().textContent, 'Marking…')
    assert.equal(mounted.$('[data-bulk-pending="true"]'), null)
    await clock.advance(500)
    assert.equal(mounted.$('[data-bulk-pending="true"]'), null)
    library.fixture.pending[0].value = answer
    await settle(() => library.fixture.flush())
    await settleUntil(() => btn().getAttribute('aria-busy') === null, 'settled')
    assert.equal(mounted.$('[data-bulk-pending="true"]'), null)
    assert.equal(clock.activeCount(1000), 0)
  })

  it('cleans up pending interval when unmounted mid-flight', async t => {
    const clock = mockIntervalClock(t)
    mounted = await mount(h(internals.ReaderView, {
      state: baseState({ bulk: { status: 'pending', label: 'All feeds', startedAt: clock.now() } }),
      actions: inert
    }))
    assert.equal(clock.activeCount(1000), 1)
    assert.equal(mounted.$('[data-bulk-pending="true"]'), null)
    await mounted.unmount()
    mounted = null
    assert.equal(clock.activeCount(1000), 0)
  })

  it('exposes holdView().until and renders a live M:SS countdown ticking down and clamping at 0:00', async t => {
    const clock = mockIntervalClock(t)
    const holdMs = 125_000 // 2:05
    const bulkFence = internals.createBulkFence({ holdMs, now: clock.now })
    const lib = createLibrary({ count: 3, newest: 103 })
    lib.fixture.on(BULK, (query, call) => ({
      scope: call.opts.body, unread_before: 3, sent: true, uncertain: true,
      remaining_unread: null, newer_unread: null, outcome: 'unknown', detail: SERVER_UNKNOWN
    }))
    const store = internals.createReaderStore({ rest: lib.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true, bulkFence, now: clock.now })
    await store.init()
    const result = await store.markAllRead(store.captureMarkAll())
    assert.equal(result.status, 'uncertain')
    assert.equal(store.getState().bulkHold.until, clock.now() + holdMs)

    mounted = await mount(h(internals.ReaderView, { state: store.getState(), actions: inert }))
    const holdBanner = mounted.$('[data-bulk-hold="true"]')
    assert.equal(holdBanner.getAttribute('role'), null, 'outer hold wrapper is not a live region')
    assert.ok(holdBanner.querySelector('[role="status"]'), 'non-ticking hold body carries role="status"')
    assert.equal(mounted.$('[data-bulk-countdown]').closest('[role="status"]'), null, 'ticking countdown stays outside live region')
    assert.equal(mounted.$('[data-bulk-countdown]').textContent, '2:05')
    assert.equal(clock.activeCount(1000), 1)

    await clock.advance(1000)
    assert.equal(mounted.$('[data-bulk-countdown]').textContent, '2:04')

    await clock.advance(123_000) // 1s remaining
    assert.equal(mounted.$('[data-bulk-countdown]').textContent, '0:01')

    await clock.advance(1000) // hits 0:00 and stops ticking
    assert.equal(mounted.$('[data-bulk-countdown]').textContent, '0:00')
    assert.equal(clock.activeCount(1000), 0, 'countdown interval stops at 0:00')

    await clock.advance(5000) // stays clamped at 0:00
    assert.equal(mounted.$('[data-bulk-countdown]').textContent, '0:00')

    store.dispose()
    bulkFence.dispose()
  })

  it('renders concise 2-line hold copy in EN and ZH, deduplicates redundant detail, and falls back cleanly without until', () => {
    const untilAt = Date.now() + 599_000
    // EN with countdown: concise 2 lines, no "10m" duplication, redundant bulkUnknown omitted
    const enHold = renderToStaticMarkup(h(internals.ReaderView, {
      state: baseState({ bulkHold: { label: 'All feeds', detail: internals.EN.bulkUnknown, until: untilAt } }),
      actions: inert
    }))
    assert.match(enHold, /data-bulk-scope="true"[^>]*>All feeds</)
    assert.match(enHold, /data-bulk-countdown="true"[^>]*>9:59</)
    assert.match(enHold, /Outcome unknown\. Edits paused; reading still works\./)
    assert.doesNotMatch(enHold, /10 minutes|10m|shorten|data-bulk-detail/)

    // EN without until: concise fallback includes 10m; distinct detail kept
    const enFallback = renderToStaticMarkup(h(internals.ReaderView, {
      state: baseState({ bulkHold: { label: 'Tech', detail: 'HTTP 502' } }),
      actions: inert
    }))
    assert.match(enFallback, /data-bulk-scope="true"[^>]*>Tech</)
    assert.match(enFallback, /Outcome unknown\. Edits paused 10m; reading still works\./)
    assert.match(enFallback, /data-bulk-detail="true"[^>]*>HTTP 502</)
    assert.doesNotMatch(enFallback, /data-bulk-countdown/)

    // EN foreign pending hold: concise 2 lines, redundant bulkInFlight omitted
    const enPendingHold = renderToStaticMarkup(h(internals.ReaderView, {
      state: baseState({ bulkHold: { label: 'All feeds', detail: internals.EN.bulkInFlight, pending: true } }),
      actions: inert
    }))
    assert.match(enPendingHold, /Still running\. Edits paused; reading still works\./)
    assert.doesNotMatch(enPendingHold, /data-bulk-detail/)

    // ZH with countdown: redundant ZH.bulkUnknown, EN.bulkUnknown, and raw English SERVER_UNKNOWN all suppressed
    internals.applyLocale('zh')
    for (const detail of [internals.ZH.bulkUnknown, internals.EN.bulkUnknown, SERVER_UNKNOWN]) {
      const zhHold = renderToStaticMarkup(h(internals.ReaderView, {
        state: baseState({ bulkHold: { label: '全部订阅', detail, until: untilAt } }),
        actions: inert
      }))
      assert.match(zhHold, /data-bulk-scope="true"[^>]*>全部订阅</)
      assert.match(zhHold, /data-bulk-countdown="true"[^>]*>剩余 9:59</)
      assert.match(zhHold, /结果未知，暂停更改，阅读不受影响。/)
      assert.doesNotMatch(zhHold, /10 分钟|切换连接|刷新或重新打开|data-bulk-detail|Miniflux may or may not/)
    }

    // ZH without until: concise fallback mentions 10 分钟
    const zhFallback = renderToStaticMarkup(h(internals.ReaderView, {
      state: baseState({ bulkHold: { label: '全部订阅', detail: internals.ZH.bulkUnknown } }),
      actions: inert
    }))
    assert.match(zhFallback, /结果未知，暂停更改 10 分钟，阅读不受影响。/)
    assert.doesNotMatch(zhFallback, /data-bulk-countdown|data-bulk-detail/)

    // ZH foreign pending hold: concise 2 lines
    const zhPendingHold = renderToStaticMarkup(h(internals.ReaderView, {
      state: baseState({ bulkHold: { label: '全部订阅', detail: internals.ZH.bulkInFlight, pending: true } }),
      actions: inert
    }))
    assert.match(zhPendingHold, /正在处理中，暂停更改，阅读不受影响。/)
    assert.doesNotMatch(zhPendingHold, /data-bulk-detail/)
  })

  it('maps client AbortError on markAllRead cleanly without raw AbortError leakage', async () => {
    internals.applyLocale('zh')
    const lib = createLibrary({ count: 3, newest: 103 })
    lib.fixture.on(BULK, () => {
      const err = new Error('signal is aborted without reason')
      err.name = 'AbortError'
      throw err
    })
    const store = internals.createReaderStore({ rest: lib.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true })
    await store.init()
    const result = await store.markAllRead(store.captureMarkAll())
    assert.equal(result.status, 'uncertain')
    const markup = renderToStaticMarkup(h(internals.ReaderView, { state: store.getState(), actions: inert }))
    assert.doesNotMatch(markup, /signal is aborted/i)
    assert.doesNotMatch(markup, /data-bulk-detail/)
    assert.match(markup, /data-bulk-scope="true"[^>]*>全部订阅</)
    store.dispose()
  })

  it('sets concise tooltips on disabled MarkAllReadControl and EntryActions during hold (EN & ZH)', async () => {
    for (const [locale, expectedHold, expectedSearch] of [
      ['en', 'Edits paused', internals.EN.markAllSearchOff],
      ['zh', '暂停更改中', internals.ZH.markAllSearchOff]
    ]) {
      internals.applyLocale(locale)
      const heldState = baseState({
        selectedId: 101,
        articleStatus: 'ready',
        article: data.article(101),
        bulkHold: { label: locale === 'zh' ? '全部订阅' : 'All feeds', detail: internals.EN.bulkUnknown, until: Date.now() + 60_000 }
      })
      mounted = await mount(h(internals.ReaderView, { state: heldState, actions: inert }))
      const markAllBtn = mounted.$('[data-action="mark-all-read"]')
      const readBtn = mounted.$('[data-action="toggle-read"]')
      const starBtn = mounted.$('[data-action="toggle-star"]')
      assert.equal(markAllBtn.disabled, true)
      assert.equal(markAllBtn.getAttribute('title'), expectedHold)
      assert.equal(readBtn.disabled, true)
      assert.equal(readBtn.getAttribute('title'), expectedHold)
      assert.equal(starBtn.disabled, true)
      assert.equal(starBtn.getAttribute('title'), expectedHold)

      // Foreign pending hold uses the same concise tooltip on mark-all-read
      await settle(() => mounted.root.render(h(internals.ReaderView, {
        state: { ...heldState, bulkHold: { label: 'All feeds', detail: internals.EN.bulkInFlight, pending: true } },
        actions: inert
      })))
      assert.equal(mounted.$('[data-action="mark-all-read"]').getAttribute('title'), expectedHold)

      // Active search tooltip still takes precedence on mark-all-read
      await settle(() => mounted.root.render(h(internals.ReaderView, {
        state: { ...heldState, search: 'rust' },
        actions: inert
      })))
      assert.equal(mounted.$('[data-action="mark-all-read"]').getAttribute('title'), expectedSearch)

      await mounted.unmount()
      mounted = null
    }
  })

  it('openClickedEntry during hold opens unread article cleanly without writeErrors, warning badges, or intent mutation while returning uncertain', async () => {
    const lib = createLibrary({ count: 5, newest: 100 })
    lib.fixture.on(BULK, (query, call) => ({
      scope: call.opts.body, unread_before: 5, sent: true, uncertain: true,
      remaining_unread: null, newer_unread: null, outcome: 'unknown'
    }))
    const bulkFence = internals.createBulkFence({ holdMs: 60_000 })
    const store = internals.createReaderStore({ rest: lib.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true, bulkFence })
    await store.init()

    // Explicitly mark 99 unread before the hold to verify suppressed/intent are preserved during hold
    await store.setRead(99, false)
    const boundsBefore = store.getScrollBounds()
    assert.equal(boundsBefore.suppressed, 1)
    assert.equal(boundsBefore.intents, 1)

    assert.equal((await store.markAllRead(store.captureMarkAll())).status, 'uncertain')
    assert.ok(store.getState().bulkHold)
    const writesBefore = writeCalls(lib.fixture).length

    const res98 = await store.openClickedEntry(98)
    assert.equal(res98.status, 'uncertain')
    assert.equal(store.getState().selectedId, 98)
    assert.equal(store.getState().article.id, 98)
    assert.equal(store.getState().articleStatus, 'ready')
    assert.equal(store.getState().writeErrors[98], undefined, 'no write error stamped on unread click during hold')

    const res99 = await store.openClickedEntry(99)
    assert.equal(res99.status, 'uncertain')
    assert.equal(store.getState().selectedId, 99)
    assert.equal(store.getState().writeErrors[99], undefined)

    // No writes sent, and userIntent / suppressed were NOT mutated
    assert.equal(writeCalls(lib.fixture).length, writesBefore)
    const boundsAfter = store.getScrollBounds()
    assert.equal(boundsAfter.intents, boundsBefore.intents)
    assert.equal(boundsAfter.suppressed, boundsBefore.suppressed)
    assert.equal(boundsAfter.candidates, 0)
    assert.equal(boundsAfter.uncertainty, 0)

    store.dispose()
    bulkFence.dispose()
  })

  it('clicking an unread row in mounted UI during hold opens the article with zero warning triangles', async () => {
    await mountReader(body => ({
      scope: body, unread_before: 3, sent: true, uncertain: true,
      remaining_unread: null, newer_unread: null, outcome: 'unknown', detail: SERVER_UNKNOWN
    }))
    await settle(() => click(mounted.$('[data-action="mark-all-read"]')))
    await settleUntil(() => mounted.$('[data-bulk-hold="true"]'), 'hold banner')

    await settle(() => click(mounted.$('[data-entry-id="103"]')))
    await settleUntil(() => mounted.$('[data-region="article"]').textContent.includes('Body of 103'), 'article body')

    assert.equal(mounted.$('[data-entry-warning="true"]'), null, 'no ⚠️ warning icon stamped on opened unread row')
    assert.equal(mounted.$('[data-entry-notice="103"]'), null, 'no inline write error in article pane')
    assert.equal(mounted.$('[data-action="toggle-read"]').disabled, true)
    assert.equal(mounted.$('[data-action="toggle-read"]').getAttribute('title'), 'Edits paused')
    assert.equal(writeCalls(library.fixture).filter(c => c.bare !== BULK).length, 0)
  })

  it('renders concise localized ZH pending row only at >=3s without extra warning prose or spinner', async t => {
    const clock = mockIntervalClock(t)
    internals.applyLocale('zh')
    mounted = await mount(h(internals.ReaderView, {
      state: baseState({ bulk: { status: 'pending', label: '全部订阅', startedAt: clock.now() } }),
      actions: inert
    }))
    assert.equal(mounted.$('[data-action="mark-all-read"]').textContent, '正在标记…')
    assert.equal(mounted.$('[data-action="mark-all-read"]').querySelector('[data-spinning="true"]'), null)
    assert.equal(mounted.$('[data-bulk-pending="true"]'), null)
    await clock.advance(2000)
    assert.equal(mounted.$('[data-bulk-pending="true"]'), null)
    await clock.advance(1000)
    const pending = mounted.$('[data-bulk-pending="true"]')
    assert.ok(pending)
    assert.equal(pending.querySelector('[data-spinning="true"]'), null)
    assert.equal(pending.textContent, '正在标记“全部订阅”…3 秒')
    assert.equal(mounted.$('[data-bulk-elapsed]').textContent, '3 秒')
    assert.doesNotMatch(pending.textContent, /阅读不受影响/)
    await clock.advance(9000)
    assert.equal(mounted.$('[data-bulk-elapsed]').textContent, '12 秒')
    assert.equal(mounted.$('[data-bulk-slow-warning]'), null)
  })
})
