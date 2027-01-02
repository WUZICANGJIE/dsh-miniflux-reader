import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import React, { useSyncExternalStore } from 'react'
import { createMinifluxService, parseRequestJSON, safeLink } from '../src/server/service.js'
import { createReader } from '../src/client/reader.js'
import { createAdapter } from '../src/client/adapter.js'
import { FakeEvent, setVisibility } from './fixtures/dom.mjs'
import { importReader, primitives } from './fixtures/reader.mjs'
import { mount, settle } from './fixtures/mount.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'

test('parseRequestJSON enforces strict duplicate/escape/nesting/syntax checks on small and large bodies', () => {
  assert.throws(() => parseRequestJSON('{"a":1,"\\u0061":2}'), { status: 400 })
  assert.throws(() => parseRequestJSON('{"__proto__":1,"__proto__":2}'), { status: 400 })
  assert.throws(() => parseRequestJSON('{"a":"line1\nline2"}'), { status: 400 })
  assert.throws(() => parseRequestJSON('"trailing\\'), { status: 400 })
  assert.throws(() => parseRequestJSON('{"x":01}'), { status: 400 })
  assert.throws(() => parseRequestJSON('{"x":1} extra'), { status: 400 })
  assert.throws(() => parseRequestJSON('['.repeat(34) + ']'.repeat(34)), { status: 400 })
  assert.deepEqual(parseRequestJSON('{"k\\"1":"v\\"1\\\\","n":-12.5e+2,"b":true,"z":null}'), { 'k"1': 'v"1\\', n: -1250, b: true, z: null })
  const large = JSON.stringify({ entry_id: 99, prompt: '中文文章内容。'.repeat(2000), input_version: 'v1.2.3' })
  const parsed = parseRequestJSON(large, 64 * 1024)
  assert.equal(parsed.entry_id, 99)
  assert.equal(parsed.prompt.length, 14000)
})

test('boundedJSON handles single-chunk, multi-chunk, gzip, invalid UTF-8, and oversized streams', async t => {
  const payload = JSON.stringify({ total: 1, entries: [{ id: 10, title: 'Hello', url: 'https://example.org/a', status: 'unread', starred: false, feed_id: 1, feed: { id: 1, title: 'F' } }] })
  let handler
  const service = createMinifluxService({ baseUrl: 'https://miniflux.example.test', scopeId: 'perf-bounded' }, {
    resolveCredential: async () => ({ value: 'valid-token-value' }),
    fetchImpl: async (...args) => handler(...args)
  })
  t.after(() => service.dispose())

  // Multi-chunk identity stream
  handler = async () => {
    const bytes = Buffer.from(payload)
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 20))
        controller.enqueue(bytes.subarray(20))
        controller.close()
      }
    })
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  assert.equal((await service.entries({ limit: 1 })).entries[0].id, 10)

  // Gzip stream
  handler = async () => new Response(gzipSync(Buffer.from(payload)), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }
  })
  assert.equal((await service.entries({ limit: 1 })).entries[0].title, 'Hello')

  // Invalid UTF-8 inside a valid entry title is rejected only by fatal UTF-8 decoding
  handler = async () => new Response(Buffer.concat([
    Buffer.from('{"total":1,"entries":[{"id":10,"title":"Hello '),
    Buffer.from([0xff]),
    Buffer.from('","url":"https://example.org/a","status":"unread","starred":false,"feed_id":1,"feed":{"id":1,"title":"F"}}]}')
  ]), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })
  await assert.rejects(service.entries({ limit: 1 }), { status: 502 })

  // Oversized chunked identity stream without Content-Length triggers response_too_large shrink
  let cancelled = false
  handler = async () => {
    const chunk = Buffer.alloc(1024 * 1024, 97)
    let sent = 0
    const body = new ReadableStream({
      pull(controller) {
        if (sent++ < 4) controller.enqueue(chunk)
        else controller.close()
      },
      cancel() { cancelled = true }
    })
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  await assert.rejects(service.entries({ limit: 1 }), err => err.status === 502 && err.code === 'response_too_large')
  assert.equal(cancelled, true)
})

test('premature gzip close releases upstream slots and preserves compressed/uncompressed bounds', async t => {
  const validPayload = JSON.stringify({ total: 1, entries: [{ id: 11, title: 'Healthy', url: 'https://example.org/ok', status: 'unread', starred: false, feed_id: 1, feed: { id: 1, title: 'F' } }] })
  const validGzip = gzipSync(Buffer.from(validPayload))
  let calls = 0
  let mode = 'premature'
  const service = createMinifluxService({ baseUrl: 'https://miniflux.example.test', scopeId: 'perf-gzip-close' }, {
    resolveCredential: async () => ({ value: 'valid-token-value' }),
    fetchImpl: async () => {
      calls++
      if (mode === 'premature') {
        class PrematureReadable extends Readable { _read() { this.destroy() } }
        return { status: 200, headers: new Headers({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }), body: new PrematureReadable() }
      }
      if (mode === 'bomb') {
        // Small compressed gzip (~15KB) that expands past the 2 MiB MAX_RESPONSE limit.
        const huge = gzipSync(Buffer.from('{"a":"' + 'x'.repeat(2_500_000) + '"}'))
        return { status: 200, headers: new Headers({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }), body: Readable.from([huge]) }
      }
      if (mode === 'wire-oversize') {
        // Expands to exactly the 2 MiB decoded limit while gzip framing pushes compressed wire bytes over 2 MiB.
        const wireOver = gzipSync(Buffer.from(validPayload.padEnd(2 * 1024 * 1024)), { level: 0 })
        const parts = []
        for (let i = 0; i < wireOver.length; i += 256 * 1024) parts.push(wireOver.subarray(i, i + 256 * 1024))
        return { status: 200, headers: new Headers({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }), body: Readable.from(parts) }
      }
      return { status: 200, headers: new Headers({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }), body: Readable.from([validGzip]) }
    }
  })
  t.after(() => service.dispose())

  // Four premature gzip closes must all fail with 502 and release all 4 upstream slots.
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => service.entries({ limit: 1 })))
  for (const res of results) {
    assert.equal(res.status, 'rejected')
    assert.equal(res.reason.status, 502)
  }

  // A fifth request reaches transport cleanly (no 503 slot exhaustion).
  mode = 'healthy'
  const ok = await service.entries({ limit: 1 })
  assert.equal(ok.entries[0].id, 11)
  assert.equal(calls, 5)

  // Uncompressed gzip bomb and oversized compressed wire stream both reject with response_too_large and release slots.
  mode = 'bomb'
  await assert.rejects(service.entries({ limit: 1 }), err => err.status === 502 && err.code === 'response_too_large')
  mode = 'wire-oversize'
  await assert.rejects(service.entries({ limit: 1 }), err => err.status === 502 && err.code === 'response_too_large')
  mode = 'healthy'
  assert.equal((await service.entries({ limit: 1 })).entries[0].title, 'Healthy')
})

test('safeLink strips secret query and hash parameters while preserving safe parts', () => {
  assert.equal(safeLink('https://example.org/posts/1'), 'https://example.org/posts/1')
  assert.equal(safeLink('https://example.org/posts/1?ok=1&token=secret&api_key=abc&page=2'), 'https://example.org/posts/1?ok=1&page=2')
  assert.equal(safeLink('https://example.org/posts/1#section-2'), 'https://example.org/posts/1#section-2')
  assert.equal(safeLink('https://example.org/posts/1#id_token=secret&state=1'), 'https://example.org/posts/1')
  assert.equal(safeLink('javascript:alert(1)'), '')
  assert.equal(safeLink('https://user:pass@example.org/'), '')
})

test('upstream semaphore bounds concurrency to 4, wakes waiters promptly, and honors abort', async t => {
  let active = 0
  let peak = 0
  const payload = Buffer.from(JSON.stringify({ total: 1, entries: [{ id: 1, title: 'A', url: 'https://example.org/1', status: 'unread', starred: false, feed_id: 1, feed: { id: 1, title: 'F' } }] }))
  const gates = []
  const service = createMinifluxService({ baseUrl: 'https://miniflux.example.test', scopeId: 'perf-sem' }, {
    resolveCredential: async () => ({ value: 'valid-token-value' }),
    fetchImpl: async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => gates.push(resolve))
      active--
      return new Response(payload, { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
  })
  t.after(() => service.dispose())

  const ac = new AbortController()
  const running = Array.from({ length: 6 }, () => service.entries({ limit: 1 }))
  const aborted = service.entries({ limit: 1 }, { signal: ac.signal })
  const waitStart = Date.now()
  while (gates.length < 4) {
    assert.ok(Date.now() - waitStart < 2000, `expected 4 active upstream gates, observed ${gates.length}`)
    await new Promise(r => setImmediate(r))
  }
  assert.equal(peak, 4)

  // Aborting a queued waiter fails promptly before any running slot finishes.
  ac.abort()
  await assert.rejects(aborted, err => err.status === 503 && err.notSent === true)

  while (gates.length) {
    const release = gates.shift()
    release()
    await new Promise(r => setImmediate(r))
  }
  const results = await Promise.all(running)
  assert.equal(results.length, 6)
  assert.equal(peak, 4)
})

test('upstream semaphore preserves strict FIFO admission order across >20ms saturation', async t => {
  const dispatched = []
  const gates = []
  const service = createMinifluxService({ baseUrl: 'https://miniflux.example.test', scopeId: 'perf-sem-fifo' }, {
    resolveCredential: async () => ({ value: 'valid-token-value' }),
    fetchImpl: async (url) => {
      const id = Number(String(url).split('/').pop())
      dispatched.push(id)
      await new Promise(resolve => gates.push(resolve))
      return new Response(JSON.stringify({ id, title: `E${id}`, url: `https://example.org/${id}`, status: 'unread', starred: false, feed_id: 1, feed: { id: 1, title: 'F' }, content: '<p>ok</p>' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
  })
  t.after(() => service.dispose())

  const p1 = service.entry(1)
  const p2 = service.entry(2)
  const p3 = service.entry(3)
  const p4 = service.entry(4)
  const waitStart = Date.now()
  while (gates.length < 4) {
    assert.ok(Date.now() - waitStart < 2000, `expected 4 active upstream gates, observed ${gates.length}`)
    await new Promise(r => setImmediate(r))
  }
  const p5 = service.entry(5)
  await new Promise(r => setTimeout(r, 12))
  const p6 = service.entry(6)
  // Stay saturated past the 20ms timer check before freeing slots.
  await new Promise(r => setTimeout(r, 35))
  const drainStart = Date.now()
  while (dispatched.length < 6) {
    assert.ok(Date.now() - drainStart < 2000, `expected 6 dispatched requests, observed ${dispatched.length}`)
    if (gates.length) gates.shift()()
    await new Promise(r => setImmediate(r))
  }
  while (gates.length) {
    gates.shift()()
    await new Promise(r => setImmediate(r))
  }
  await Promise.all([p1, p2, p3, p4, p5, p6])
  assert.deepEqual(dispatched, [1, 2, 3, 4, 5, 6])
})

test('upstream semaphore immediately cancels queued waiters when service is disposed', async t => {
  const gates = []
  const fakeNow = () => 1_000_000 // frozen clock
  const holder = createMinifluxService({ baseUrl: 'https://miniflux.example.test', scopeId: 'perf-sem-hold' }, {
    now: fakeNow,
    resolveCredential: async () => ({ value: 'valid-token-value' }),
    fetchImpl: async () => {
      await new Promise(resolve => gates.push(resolve))
      return new Response(JSON.stringify({ total: 0, entries: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
  })
  const waiterService = createMinifluxService({ baseUrl: 'https://miniflux.example.test', scopeId: 'perf-sem-waiter' }, {
    now: fakeNow,
    resolveCredential: async () => ({ value: 'valid-token-value' }),
    fetchImpl: async () => new Response(JSON.stringify({ total: 0, entries: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  t.after(async () => {
    waiterService.dispose()
    holder.dispose()
    while (gates.length) gates.shift()()
  })

  const occupied = Array.from({ length: 4 }, () => holder.entries({ limit: 1 }))
  const waitStart = Date.now()
  while (gates.length < 4) {
    assert.ok(Date.now() - waitStart < 2000, `expected 4 active gates, observed ${gates.length}`)
    await new Promise(r => setImmediate(r))
  }
  const queued = waiterService.entries({ limit: 1 })
  await new Promise(r => setImmediate(r))
  const disposeStart = Date.now()
  waiterService.dispose()
  await assert.rejects(queued, err => err.status === 503 && err.notSent === true)
  assert.ok(Date.now() - disposeStart < 200, 'dispose cancels queued waiter without waiting for slot release or 2s timeout')
  while (gates.length) gates.shift()()
  await Promise.all(occupied)
})

test('adapter decodes single-chunk and multi-chunk JSON responses identically', async () => {
  const bytes = Buffer.from(JSON.stringify({ ok: true, items: [1, 2, 3] }))
  const single = createAdapter({ fetchImpl: async () => new Response(bytes, { status: 200 }) })
  assert.deepEqual(await single.request('/status'), { ok: true, items: [1, 2, 3] })

  const multi = createAdapter({
    fetchImpl: async () => new Response(new ReadableStream({
      start(c) {
        c.enqueue(bytes.subarray(0, 7))
        c.enqueue(bytes.subarray(7))
        c.close()
      }
    }), { status: 200 })
  })
  assert.deepEqual(await multi.request('/status'), { ok: true, items: [1, 2, 3] })
})

test('HTML parser, safeHref, decodeEntities, articleText, and normalizeSearch preserve security and output', () => {
  const I = createReader(React, primitives).internals
  // safeHref edge cases
  assert.equal(I.safeHref('https://example.org/a?x=1&amp;y=2'), 'https://example.org/a?x=1&y=2')
  assert.equal(I.safeHref('  \t\n H\rT\tT\nP&#x73;://example.org/path  '), 'H\rT\tT\nPs://example.org/path')
  assert.equal(I.safeHref('&#x6a;avascript:alert(1)'), '')
  assert.equal(I.safeHref('data:text/html,<script>alert(1)</script>'), '')
  assert.equal(I.safeHref('ftp://example.org/file'), '')
  assert.equal(I.safeHref('/relative/path'), '')
  assert.equal(I.safeHref('😀https://example.org/'), '')

  // decodeEntities fast path & entities
  assert.equal(I.decodeEntities('plain text without ampersand'), 'plain text without ampersand')
  assert.equal(I.decodeEntities('A &amp; B &mdash; &#x2605; &#0;'), 'A & B — ★ &#0;')

  // parseArticleHtml: attribute allowlist, dropped subtrees, implied ends, tables
  const html = [
    '<div class="evil" style="color:red" onclick="x()"><p class="lead">First<p>Second',
    '<a href="https://example.org/ok" class="btn" onclick="bad()">Link</a>',
    '<img src="/pic.png" alt="A &amp; B" width="9999">',
    '<time datetime="2026-11-12" class="t">Nov 12</time>',
    '<script>var x = "<p>ignored</p>";</script>',
    '<ul><li>One<li>Two</ul>',
    '<dl><dt>Term<dd>Def</dl>',
    '<table><tr><td colspan="2" rowspan="3" style="width:1px">Cell</td></tr></table></div>'
  ].join('')
  const ast = I.parseArticleHtml(html, 'https://news.example.org/feed')
  assert.equal(ast[0].tag, 'div')
  assert.deepEqual(ast[0].attrs, {})
  const children = ast[0].children
  assert.equal(children[0].tag, 'p')
  assert.equal(children[0].children[0].value, 'First')
  assert.equal(children[1].tag, 'p')
  assert.equal(children[1].children[0].value, 'Second')
  assert.equal(children[1].children[1].tag, 'a')
  assert.deepEqual(children[1].children[1].attrs, { href: 'https://example.org/ok' })
  assert.equal(children[1].children[2].type, 'image')
  assert.equal(children[1].children[2].src, 'https://news.example.org/pic.png')
  assert.equal(children[1].children[2].alt, 'A & B')
  assert.equal(children[1].children[3].tag, 'time')
  assert.deepEqual(children[1].children[3].attrs, { dateTime: '2026-11-12' })
  const ul = children[2]
  assert.equal(ul.tag, 'ul')
  assert.equal(ul.children.length, 2)
  const dl = children[3]
  assert.equal(dl.tag, 'dl')
  assert.equal(dl.children.length, 2)
  const table = children[4]
  assert.equal(table.tag, 'table')
  assert.equal(table.children[0].tag, 'tbody')
  assert.deepEqual(table.children[0].children[0].children[0].attrs, { colSpan: 2, rowSpan: 3 })

  // articleText
  const text = I.articleText('<p>Alpha</p><p>Beta<br>Gamma</p>').text
  assert.equal(text, 'Alpha\n\nBeta\nGamma')

  // normalizeSearch surrogate-safe 200 code-point bound
  const emojis = '😀'.repeat(205)
  const normalized = I.normalizeSearch('\x00  ' + emojis + '\u2028')
  assert.equal(Array.from(normalized).length, 200)
  assert.equal(normalized, '😀'.repeat(200))
})

test('date formatting preserves output across relative ages and day-boundary transitions', () => {
  const I = createReader(React, primitives).internals
  I.applyLocale('en')
  const day1 = new Date(2026, 10, 12, 12, 0, 0).getTime()
  const day2 = new Date(2026, 10, 13, 12, 0, 0).getTime()
  const nov11 = new Date(2026, 10, 11, 10, 30, 0).toISOString()
  const nov12 = new Date(2026, 10, 12, 11, 55, 0).toISOString()
  const lastYear = new Date(2025, 4, 3, 8, 5, 0).toISOString()

  assert.equal(I.formatDate(lastYear), '2025-05-03')
  assert.equal(I.formatDateTime(lastYear), '2025-05-03 08:05')
  assert.equal(I.formatListDate(nov12, day1), '5 min ago')
  assert.equal(I.formatListDate(nov11, day1), 'Yesterday')
  // Moving now to the next day must invalidate the cached day boundary.
  assert.equal(I.formatListDate(nov11, day2), '11-11')
  assert.equal(I.formatListDate(lastYear, day2), '2025-05-03')
  assert.equal(I.formatListDate('not-a-date', day1), '')
})

test('ReaderView region memoization isolates ArticleRegion, ListRegion, and Sidebar CategoryBlock renders', async t => {
  const source = await readFile(new URL('../src/client/reader.js', import.meta.url), 'utf8')
  globalThis.__PERF_REG__ = { article: 0, list: 0, sidebar: 0, category: 0 }
  t.after(() => { delete globalThis.__PERF_REG__ })
  const instrumented = source
    .replace(/(function ArticleRegion\([^)]*\)\s*\{)/, '$1 globalThis.__PERF_REG__.article++;')
    .replace(/(function ListRegion\([^)]*\)\s*\{)/, '$1 globalThis.__PERF_REG__.list++;')
    .replace(/(function SidebarRegion\([^)]*\)\s*\{)/, '$1 globalThis.__PERF_REG__.sidebar++;')
    .replace(/(function CategoryBlock\([^)]*\)\s*\{)/, '$1 globalThis.__PERF_REG__.category++;')
  const { createReader: loadInst } = await importReader(instrumented)
  const I = loadInst(React, primitives).internals
  I.applyLocale('en')

  const lib = createLibrary({ count: 10, newest: 500 })
  const store = I.createReaderStore({ rest: lib.rest, scope: { profile: 'memo-test' }, autoRead: 'off' })
  t.after(() => store.dispose())
  await store.init()
  await store.openEntry(500)
  const categories = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, title: `Cat ${i + 1}`, unread_count: 5 }))
  const feeds = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, category_id: (i % 10) + 1, title: `Feed ${i + 1}`, unread_count: 1 }))
  const actions = I.createReaderActions({ store })
  let state = { ...store.getState(), categories, feeds }
  const render = () => React.createElement(I.ReaderView, { state, actions, layout: 'wide' })
  const m = await mount(render())
  t.after(() => m.unmount())

  // 1. Unrelated list/pending update skips ArticleRegion and SidebarRegion.
  globalThis.__PERF_REG__ = { article: 0, list: 0, sidebar: 0, category: 0 }
  state = { ...state, remaining: state.remaining + 1, pending: { 499: { read: 1 } } }
  await settle(() => m.root.render(render()))
  assert.equal(globalThis.__PERF_REG__.article, 0)
  assert.equal(globalThis.__PERF_REG__.sidebar, 0)
  assert.equal(globalThis.__PERF_REG__.list, 1)

  // 2. Collapsing one category skips ListRegion, ArticleRegion, and the 9 untouched CategoryBlocks.
  globalThis.__PERF_REG__ = { article: 0, list: 0, sidebar: 0, category: 0 }
  state = { ...state, collapsedCategories: [1] }
  await settle(() => m.root.render(render()))
  assert.equal(globalThis.__PERF_REG__.list, 0)
  assert.equal(globalThis.__PERF_REG__.article, 0)
  assert.equal(globalThis.__PERF_REG__.sidebar, 1)
  assert.equal(globalThis.__PERF_REG__.category, 1)

  // 3. Summary update skips ListRegion and SidebarRegion.
  globalThis.__PERF_REG__ = { article: 0, list: 0, sidebar: 0, category: 0 }
  state = { ...state, articleSummary: { status: 'done', entryId: 500, text: '- Bullet.' } }
  await settle(() => m.root.render(render()))
  assert.equal(globalThis.__PERF_REG__.list, 0)
  assert.equal(globalThis.__PERF_REG__.sidebar, 0)
  assert.equal(globalThis.__PERF_REG__.article, 1)

  // 4. Locale switch re-renders all three regions so translated labels apply immediately.
  globalThis.__PERF_REG__ = { article: 0, list: 0, sidebar: 0, category: 0 }
  I.applyLocale('zh')
  t.after(() => I.applyLocale('en'))
  await settle(() => m.root.render(render()))
  assert.equal(globalThis.__PERF_REG__.sidebar, 1)
  assert.equal(globalThis.__PERF_REG__.list, 1)
  assert.equal(globalThis.__PERF_REG__.article, 1)
  assert.match(m.$('[data-sidebar-item="all"]').textContent, /全部订阅/)
})

test('scroll crossing checks avoid redundant visibilityProbe calls per candidate', async t => {
  const I = createReader(React, primitives).internals
  const lib = createLibrary({ count: 50, newest: 1000 })
  const store = I.createReaderStore({ rest: lib.rest, scope: { profile: 'probe-test' }, isVisible: () => true })
  t.after(() => store.dispose())
  await store.init()
  store.resetScrollEvidence(true)
  const batch = store.getState().entries.slice(0, 10).map(e => e.id)
  for (const id of batch) store.noteExposed(id)
  let probes = 0
  const release = store.registerListVisibility(() => { probes++; return true })
  t.after(release)
  store.noteScrollCrossings(batch, store.getState().queryGeneration)
  // At most 1 batch-level check + 1 per candidate + 1 schedule check (previously 2 per candidate).
  assert.ok(probes <= batch.length + 2, `expected <= ${batch.length + 2} visibility probes, got ${probes}`)
  assert.equal(store.getScrollBounds().candidates, 10)
  release()

  // Negative control: a rejecting visibility probe blocks all candidates.
  store.resetScrollEvidence(true)
  for (const id of batch) store.noteExposed(id)
  const releaseReject = store.registerListVisibility(() => false)
  t.after(releaseReject)
  store.noteScrollCrossings(batch, store.getState().queryGeneration)
  assert.equal(store.getScrollBounds().candidates, 0)
})

test('list scroller uses non-passive wheel/touch in scroll mode for strict causality and detaches them in off mode', async t => {
  const I = createReader(React, primitives).internals
  const lib = createLibrary({ count: 50, newest: 2000 })
  const store = I.createReaderStore({ rest: lib.rest, scope: { profile: 'passive-test' }, isVisible: () => true })
  t.after(() => store.dispose())
  await store.init()
  const actions = I.createReaderActions({ store })

  const proto = Object.getPrototypeOf(document.createElement('div'))
  const origAdd = proto.addEventListener
  const added = []
  proto.addEventListener = function (type, listener, options) {
    if (this.hasAttribute?.('data-list-scroller')) added.push({ type, options })
    return origAdd.call(this, type, listener, options)
  }
  t.after(() => { proto.addEventListener = origAdd })

  function Live() {
    const state = useSyncExternalStore(store.subscribe, store.getState, store.getState)
    return React.createElement(I.ReaderView, { state, actions, layout: 'wide' })
  }
  const m = await mount(React.createElement(Live))
  t.after(() => m.unmount())

  for (const type of ['scroll', 'pointermove', 'touchend', 'touchcancel']) {
    const entry = added.find(item => item.type === type)
    assert.ok(entry, `expected ${type} listener in scroll mode`)
    assert.equal(entry.options?.passive, true, `${type} listener must be passive`)
  }
  for (const type of ['wheel', 'touchstart', 'touchmove']) {
    const entry = added.find(item => item.type === type)
    assert.ok(entry, `expected ${type} listener in scroll mode`)
    assert.equal(entry.options?.passive, false, `${type} listener must remain non-passive in scroll mode for pre-scroll causality`)
  }

  // Switching to autoRead=off detaches scroll-authorization listeners so scrolling stays compositor-only.
  added.length = 0
  await settle(() => store.setAutoRead('off'))
  for (const type of ['wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'keydown', 'pointerdown']) {
    assert.equal(added.some(item => item.type === type), false, `unexpected ${type} listener in off mode`)
  }
  assert.equal(added.find(item => item.type === 'scroll')?.options?.passive, true)
})

test('prior programmatic displacement before a zero-motion wheel (cancelable or not) is never retroactively authorized', async t => {
  const I = createReader(React, primitives).internals
  const saved = {
    style: window.getComputedStyle,
    raf: window.requestAnimationFrame,
    caf: window.cancelAnimationFrame,
    ro: globalThis.ResizeObserver
  }
  const proto = Object.getPrototypeOf(document.createElement('div'))
  const origRect = proto.getBoundingClientRect
  const frames = new Map()
  let seq = 0
  let root = null
  const height = 352
  let rowRectCalls = 0
  let scrollerRectCalls = 0
  window.getComputedStyle = el => ({ display: 'block', visibility: 'visible', opacity: '1', ...el.style })
  window.requestAnimationFrame = cb => { const id = ++seq; frames.set(id, cb); return id }
  window.cancelAnimationFrame = id => frames.delete(id)
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  proto.getBoundingClientRect = function () {
    if (this.hasAttribute('data-list-scroller')) {
      scrollerRectCalls++
      return { top: 0, bottom: height, height, width: 320, left: 0, right: 320 }
    }
    if (this.hasAttribute('data-entry-row')) {
      rowRectCalls++
      const top = Number(this.getAttribute('data-row-index')) * 88 - (root?.scrollTop || 0)
      return { top, bottom: top + 88, height: 88, width: 320, left: 0, right: 320 }
    }
    return origRect.call(this)
  }
  t.after(() => {
    window.getComputedStyle = saved.style
    window.requestAnimationFrame = saved.raf
    window.cancelAnimationFrame = saved.caf
    globalThis.ResizeObserver = saved.ro
    proto.getBoundingClientRect = origRect
  })

  setVisibility('visible')
  const lib = createLibrary({ count: 60, newest: 5000 })
  const store = I.createReaderStore({ rest: lib.rest, scope: { profile: 'causal-wheel' }, isVisible: () => true })
  t.after(() => store.dispose())
  await store.init()
  const actions = I.createReaderActions({ store })
  function Live() {
    const state = useSyncExternalStore(store.subscribe, store.getState, store.getState)
    return React.createElement(I.ReaderView, { state, actions, layout: 'wide' })
  }
  const m = await mount(React.createElement(Live))
  t.after(() => m.unmount())
  root = m.$('[data-list-scroller]')
  const tick = () => settle(() => { const all = [...frames.values()]; frames.clear(); all.forEach(fn => fn(0)) })
  const delay = () => settle(() => new Promise(r => setTimeout(r, 180)))
  const readIds = () => writeCalls(lib.fixture).filter(c => c.bare === '/entries/status').flatMap(c => c.opts.body.entry_ids)

  await tick(); await tick()
  assert.equal(store.isExposed(5000), true)
  assert.equal(store.isExposed(4997), true)
  assert.equal(store.isExposed(4996), false)

  // 1. Regression: script moves scrollTop by 1 row (88px) before sample() records it, then a
  // wheel event arrives without causing any further displacement — neither cancelable=false nor
  // cancelable=true may retroactively explain the prior programmatic move.
  for (const cancelable of [false, true]) {
    await settle(() => store.refresh())
    await tick(); await tick()
    await settle(() => {
      root.scrollTop = 88
      const w = new FakeEvent('wheel', { cancelable })
      w.deltaY = 88
      w.deltaMode = 0
      root.dispatchEvent(w)
    })
    await tick(); await tick(); await delay()
    assert.deepEqual(readIds(), [], `prior programmatic move must not be authorized by later wheel (cancelable=${cancelable})`)
  }

  // 2. Positive control: a genuine wheel followed by native motion still marks exposed rows read,
  // sets data-scrolling during motion, skips already-exposed row rects, and clears on pointermove.
  await settle(() => store.refresh())
  await tick(); await tick()
  rowRectCalls = 0
  await settle(() => {
    const w = new FakeEvent('wheel', { cancelable: true })
    w.deltaY = 88
    w.deltaMode = 0
    root.dispatchEvent(w)
    root.scrollTop = 88
    root.dispatchEvent(new FakeEvent('scroll'))
  })
  await tick()
  assert.equal(root.getAttribute('data-scrolling'), 'true', 'active scroll suppresses row hover repaints')
  await tick(); await delay()
  assert.deepEqual(readIds(), [5000])
  assert.ok(rowRectCalls <= 6, `expected already-exposed rows to be skipped, got ${rowRectCalls} row rect reads`)

  await settle(() => root.dispatchEvent(new FakeEvent('pointermove')))
  assert.equal(root.getAttribute('data-scrolling'), null)

  // 3. In autoRead=off mode, scrolling performs zero scroller/row rect reads.
  await settle(() => store.setAutoRead('off'))
  await tick()
  scrollerRectCalls = 0
  rowRectCalls = 0
  for (let top = 176; top <= 616; top += 88) {
    await settle(() => { root.scrollTop = top; root.dispatchEvent(new FakeEvent('scroll')) })
    await tick()
  }
  assert.equal(scrollerRectCalls, 0, 'autoRead=off should use cached viewport height while scrolling')
  assert.equal(rowRectCalls, 0)
})

test('virtual window hysteresis, absolute row geometry, batched store emits, and ExposedRows memo isolation', async t => {
  const source = await readFile(new URL('../src/client/reader.js', import.meta.url), 'utf8')
  globalThis.__SCROLL_PERF__ = { exposedRows: 0 }
  t.after(() => { delete globalThis.__SCROLL_PERF__ })
  const instrumented = source
    .replace(/(const ExposedRows = memo\(function ExposedRows\([\s\S]*?\)\s*\{)/, '$1 globalThis.__SCROLL_PERF__.exposedRows++;')
  const { createReader: loadInst } = await importReader(instrumented)
  const I = loadInst(React, primitives).internals

  // Scoped containment, absolute row positioning, and scroll-time hover suppression.
  assert.match(I.READER_CSS, /\[data-plugin="dsh-miniflux-reader"\]\s*:where\(\[data-list-scroller\]\)\s*\{[^}]*contain:\s*layout style paint[^}]*position:\s*relative/s)
  assert.match(I.READER_CSS, /\[data-plugin="dsh-miniflux-reader"\]\s*:where\(\[data-entry-row\]\)\s*\{[^}]*position:\s*absolute[^}]*contain:\s*layout style paint/s)
  assert.match(I.READER_CSS, /\[data-plugin="dsh-miniflux-reader"\]\s*:where\(\[data-list-scroller\]:not\(\[data-scrolling="true"\]\)\s+\[data-entry-row\]:not\(\[data-selected="true"\]\):hover/s)

  const saved = { raf: window.requestAnimationFrame, caf: window.cancelAnimationFrame, ro: globalThis.ResizeObserver }
  const proto = Object.getPrototypeOf(document.createElement('div'))
  const origRect = proto.getBoundingClientRect
  const frames = new Map()
  let seq = 0
  const height = 352
  window.requestAnimationFrame = cb => { const id = ++seq; frames.set(id, cb); return id }
  window.cancelAnimationFrame = id => frames.delete(id)
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  proto.getBoundingClientRect = function () {
    if (this.hasAttribute('data-list-scroller')) return { top: 0, bottom: height, height, width: 320, left: 0, right: 320 }
    return origRect.call(this)
  }
  t.after(() => {
    window.requestAnimationFrame = saved.raf
    window.cancelAnimationFrame = saved.caf
    globalThis.ResizeObserver = saved.ro
    proto.getBoundingClientRect = origRect
  })

  const lib = createLibrary({ count: 100, newest: 6000 })
  const store = I.createReaderStore({ rest: lib.rest, scope: { profile: 'hysteresis-test' }, autoRead: 'off', isVisible: () => true })
  t.after(() => store.dispose())
  await store.init()

  // Batched store emits: loadMore settles entries + loadingMore=false in one emit (2 total: start + settle).
  let loadMoreEmits = 0
  const unsubLoad = store.subscribe(() => { loadMoreEmits++ })
  await store.loadMore()
  unsubLoad()
  assert.equal(loadMoreEmits, 2, 'loadMore should emit once on start and once on settlement')
  assert.equal(store.getState().loadingMore, false)

  // Batched write emits: setRead settles entries + pending decrement in one emit (2 total: pending + settle).
  let writeEmits = 0
  const unsubWrite = store.subscribe(() => { writeEmits++ })
  await store.setRead(6000, true)
  unsubWrite()
  assert.equal(writeEmits, 2, 'setRead should emit once on enqueue and once on atomic settlement')
  assert.equal(store.getState().pending[6000], undefined)

  const actions = I.createReaderActions({ store })
  function Live() {
    const state = useSyncExternalStore(store.subscribe, store.getState, store.getState)
    return React.createElement(I.ReaderView, { state, actions, layout: 'wide' })
  }
  const m = await mount(React.createElement(Live))
  t.after(() => m.unmount())
  const root = m.$('[data-list-scroller]')
  const tick = () => settle(() => { const all = [...frames.values()]; frames.clear(); all.forEach(fn => fn(0)) })
  await tick(); await tick()

  // 1. Non-scroller toolbar state (shortcuts panel) skips ExposedRows via memo.
  globalThis.__SCROLL_PERF__.exposedRows = 0
  await settle(() => store.toggleShortcuts())
  assert.equal(globalThis.__SCROLL_PERF__.exposedRows, 0, 'shortcuts toggle must not re-render ExposedRows')
  await settle(() => store.toggleShortcuts())

  // 2. Hysteresis virtual windowing: scrolling 10 rows (880px) triggers <= 2 re-windows instead of 10.
  globalThis.__SCROLL_PERF__.exposedRows = 0
  for (let row = 1; row <= 10; row++) {
    await settle(() => { root.scrollTop = row * 88; root.dispatchEvent(new FakeEvent('scroll')) })
    await tick()
  }
  assert.ok(globalThis.__SCROLL_PERF__.exposedRows <= 2, `expected <= 2 virtual window shifts across 10 rows, got ${globalThis.__SCROLL_PERF__.exposedRows}`)

  // 3. Row cap, absolute row tops, and constant combined spacer height.
  const rows = m.$$('[data-entry-row]')
  assert.ok(rows.length <= 12, `DOM rows ${rows.length} exceeded cap 12`)
  for (const row of rows) {
    const idx = Number(row.getAttribute('data-row-index'))
    assert.equal(Number.parseFloat(row.style.top), idx * 88)
  }
  const topH = Number.parseFloat(m.$('[data-top-spacer]').style.height)
  const bottomH = Number.parseFloat(m.$('[data-bottom-spacer]').style.height)
  assert.equal(topH + bottomH, (store.getState().baseIndex + store.getState().entries.length) * 88)
})
