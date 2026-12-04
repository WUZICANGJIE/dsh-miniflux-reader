import React from 'react'
import { primitives, createPageFixture } from './fixtures/reader.mjs'
/** v12 — frontend-only performance regressions on the mounted, full ReaderPage.
 * Synthetic SDK + REST only. The production source is instrumented (as in v3-article-memo) so the
 * counters measure the real parser / ReaderView, not a reimplementation. */
import assert from 'node:assert/strict'
import { test, afterEach } from 'node:test'
import { readFile } from 'node:fs/promises'
import { click } from './fixtures/dom.mjs'
import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import { host, resetFixture, ROUTES_AREA, setRequestProfile } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
import { createContextFixture } from './fixtures/rest.mjs'
import { article as articleDto } from './fixtures/data.mjs'

const counters = globalThis.__V12__ = { parse: 0, view: 0 }
let m, ctx, lib
afterEach(async () => {
  if (m) await m.unmount()
  m = null
  if (ctx) { ctx.disposers.filter(x => typeof x === 'function').forEach(x => x()); ctx.cleanup() }
  ctx = null
})

async function load() {
  const source = await readFile(new URL('../src/client/reader.js', import.meta.url), 'utf8')
  const parse = /function parseArticleHtml\(html, sourceUrl\) \{/
  const view = /function ReaderView\(\{ state, actions, narrow = false, layout = undefined, rootRef = undefined \}\) \{/
  assert.match(source, parse, 'instrument the production parser')
  assert.match(source, view, 'instrument the production ReaderView')
  const instrumented = source
    .replace(parse, match => match + '\n  globalThis.__V12__.parse += 1')
    .replace(view, match => match + '\n  globalThis.__V12__.view += 1')
  const { createReader } = await import('data:text/javascript;base64,' + Buffer.from(instrumented.replace("'./ui.js'", JSON.stringify(new URL('../src/client/ui.js', import.meta.url).href))).toString('base64'));
  return createPageFixture(createReader(React, primitives))
}

const BODY = '<p>' + 'Long synthetic body. '.repeat(4000) + '</p>'

async function setup(plugin) {
  resetFixture()
  setRequestProfile(async (route, method) => { throw new Error('unexpected chat RPC ' + method) })
  lib = createLibrary({ count: 3, newest: 103 })
  lib.fixture.on('/entries/103', () => articleDto(103, BODY, lib.server.get(103)))
  lib.fixture.on('/summary', (query, call) => {
    const p = call.opts.body
    return { entry_id: p.entry_id, input_version: p.input_version, text: 'Main claim: X.', model: 'deepseek-flash', provider: 'deepseek', truncated: false }
  })
  ctx = createContextFixture(lib.rest); plugin.register(ctx.ctx)
  m = await mount(ctx.registered.find(c => c.area === ROUTES_AREA).render())
  await settleUntil(() => m.$('[data-entry-id="103"]'))
  counters.parse = 0
  await settle(() => click(m.$('[data-entry-id="103"]')))
  await settleUntil(() => m.$('[data-action="summarize"]'))
}
const posts = () => lib.fixture.calls.filter(c => c.bare === '/summary')

test('without a summary record, opening and read/star updates parse only the visible body', async () => {
  const plugin = await load()
  await setup(plugin)
  assert.equal(counters.parse, 1, 'open parsed the body more than once (summary lookup parses it again)')
  assert.match(m.$('[data-article-body]').textContent, /Long synthetic body/)
  assert.equal(m.$('[data-article-summary]'), null)
  await settle(() => click(m.$('[data-action="toggle-star"]')))
  await settleUntil(() => m.$('[data-action="toggle-star"]').getAttribute('aria-pressed') === 'true')
  const readBefore = m.$('[data-action="toggle-read"]').getAttribute('aria-pressed')
  await settle(() => click(m.$('[data-action="toggle-read"]')))
  await settleUntil(() => m.$('[data-action="toggle-read"]').getAttribute('aria-pressed') !== readBefore)
  assert.equal(counters.parse, 1, 'a status/star-only article update reparsed the body')
  assert.equal(posts().length, 0)
})

test('repeated observations of the same classified layout do not re-execute ReaderView; real changes still apply', async () => {
  const plugin = await load()
  const observers = []
  const saved = globalThis.ResizeObserver
  globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this) } observe(target) { this.target = target } disconnect() { this.dead = true } }
  try {
    resetFixture()
    lib = createLibrary({ count: 3, newest: 103 })
    ctx = createContextFixture(lib.rest); plugin.register(ctx.ctx)
    m = await mount(ctx.registered.find(c => c.area === ROUTES_AREA).render())
    await settleUntil(() => m.$('[data-entry-id="103"]'))
    const resize = width => settle(() => observers.filter(o => !o.dead && o.target?.hasAttribute?.('data-plugin')).forEach(o => o.cb([{ contentRect: { width } }])))
    const sidebar = () => Boolean(m.$('[data-region="sidebar"]'))
    const article = () => Boolean(m.$('[data-region="article"]'))
    const scroller = m.$('[data-list-scroller]')
    assert.ok(sidebar(), 'initial unknown layout is the wide fallback')
    await resize(800)
    assert.deepEqual([sidebar(), article()], [false, true], 'split')
    const views = counters.view
    for (const width of [800, 801, 799.4, 950, 959.4, 800]) await resize(width)
    assert.equal(counters.view, views, 'same-layout observations re-executed ReaderView')
    await resize(959.6) // rounds to 960 → wide
    assert.equal(sidebar(), true)
    await resize(600)
    assert.deepEqual([sidebar(), article()], [false, false], 'single')
    await resize(0.4) // rounds to 0 → unknown fallback
    assert.equal(sidebar(), true)
    await resize(640)
    assert.deepEqual([sidebar(), article()], [false, true], 'split at 640')
    assert.ok(m.$('[data-list-scroller]') === scroller, 'list remounted')
    // viewport.narrow outranks the measured width, and further observations are no-ops.
    await settle(() => host.state.viewport.set({ width: 500, height: 800, narrow: true }))
    assert.deepEqual([sidebar(), article()], [false, false], 'narrow override')
    const narrowViews = counters.view
    await resize(700); await resize(900) // still the split class measured last (640)
    assert.equal(counters.view, narrowViews)
    await resize(1500) // a real class change is stored but narrow still wins
    assert.deepEqual([sidebar(), article()], [false, false])
    await settle(() => host.state.viewport.set({ width: 1280, height: 800, narrow: false }))
    assert.equal(sidebar(), true, 'measured wide applies once narrow clears')
  } finally {
    globalThis.ResizeObserver = saved
    await settle(() => host.state.viewport.set({ width: 1280, height: 800, narrow: false }))
  }
})

test('an existing summary still shows across status changes and hides for another entry; click sends one request', async () => {
  const plugin = await load()
  await setup(plugin)
  counters.parse = 0
  await settle(() => click(m.$('[data-action="summarize"]')))
  await settleUntil(() => m.$('[data-article-summary]') && m.$('[data-article-summary]').getAttribute('data-article-summary') === 'done')
  assert.equal(posts().length, 1)
  assert.equal(counters.parse, 1, 'summary prompt and version must share one parse')
  counters.parse = 0
  await settle(() => click(m.$('[data-action="toggle-star"]')))
  await settleUntil(() => m.$('[data-action="toggle-star"]').getAttribute('aria-pressed') === 'true')
  assert.ok(m.$('[data-article-summary]'), 'summary lost on same-body status change')
  const readBefore = m.$('[data-action="toggle-read"]').getAttribute('aria-pressed')
  await settle(() => click(m.$('[data-action="toggle-read"]')))
  await settleUntil(() => m.$('[data-action="toggle-read"]').getAttribute('aria-pressed') !== readBefore)
  await settle(() => click(m.$('[data-control="refresh"]')))
  assert.ok(m.$('[data-article-summary]'), 'same-input refresh lost its summary')
  assert.equal(counters.parse, 0, 'star/read/refresh reparsed unchanged summary input')
  await settle(() => click(m.$('[data-entry-id="102"]')))
  await settleUntil(() => m.$('[data-entry-row="102"]')?.getAttribute('data-selected') === 'true')
  await settleUntil(() => !m.$('[data-article-summary]'))
  assert.equal(posts().length, 1, 'no extra summary request')
})
