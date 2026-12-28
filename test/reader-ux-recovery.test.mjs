import assert from 'node:assert/strict'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { internals as I } from './fixtures/reader.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { deferred, until } from './fixtures/rest.mjs'
import * as data from './fixtures/data.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
const article = data.article(106)
const view = overrides => ({ status: 'ready', entries: [data.summary(106)], categories: [], feeds: [], view: 'unread',
  configured: true, selectedId: 106, articleStatus: 'ready', article, ...overrides })

test('failed summaries retain a bounded backend reason, remain deduplicated, and explain the disabled action', async () => {
  for (const detail of ['The summary provider is not configured.', 'x'.repeat(301), null]) {
    let requests = 0
    const controller = I.createHandoffController({ getScope: () => 'A', requestSummary: async () => {
      requests++
      throw Object.assign(new Error('Raw transport diagnostics must not be displayed'), { body: { detail }, status: 503 })
    } })
    try {
      await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
      const summary = Object.values(controller.getSummaries())[0]
      assert.equal(summary.status, 'failed')
      assert.equal(summary.detail, detail?.length <= 300 ? detail : undefined)
      assert.equal((await controller.start({ kind: 'summarize', article, scopeKey: 'A' })).status, 'coalesced')
      assert.equal(requests, 1)
      const html = renderToStaticMarkup(React.createElement(I.ReaderView, { state: view({ articleSummary: summary }), actions: {} }))
      assert.match(html, /data-action="summarize"[^>]*disabled=""/)
      assert.match(html, /data-summary-recovery/)
      assert.doesNotMatch(html, /Raw transport diagnostics/)
      if (typeof detail === 'string' && detail.length <= 300) assert.ok(html.includes(detail))
      controller.dismissSummary(I.summaryKeyForArticle('A', article))
      await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
      assert.equal(requests, 2, 'only an explicit dismissal and new request permits another call')
    } finally { controller.dispose() }
  }
})

test('an unavailable auxiliary model has a localized recovery message without resending', async () => {
  let calls = 0
  const controller = I.createHandoffController({ getScope: () => 'A', requestSummary: async () => {
    calls++
    throw Object.assign(new Error(), { body: { code: 'auxiliary_unavailable', detail: 'Backend fallback text' }, status: 503 })
  } })
  try {
    await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
    const [articleSummary] = Object.values(controller.getSummaries())
    for (const [locale, expected] of [['zh', /辅助模型不可用.*摘要模型/], ['en', /auxiliary model is unavailable.*summary model/]]) {
      I.applyLocale(locale)
      const html = renderToStaticMarkup(React.createElement(I.ReaderView, { state: view({ articleSummary }), actions: {} }))
      assert.match(html.match(/data-summary-error="true"[^>]*>([^<]*)/)?.[1] || '', expected)
      assert.doesNotMatch(html, /Backend fallback text/)
    }
    assert.equal(calls, 1)
  } finally { I.applyLocale('en'); controller.dispose() }
})

test('article retry preserves selection, coalesces double clicks and never repeats click-read writes', async () => {
  const library = createLibrary({ count: 6, newest: 106 })
  const store = I.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => false })
  const actions = I.createReaderActions({ store })
  try {
    await store.init()
    library.fixture.on('/entries/106', () => { throw new Error('Body unavailable') })
    await store.openClickedEntry(106)
    await until(() => store.getState().articleStatus === 'error')
    const writesBefore = writeCalls(library.fixture).length
    assert.equal(writesBefore, 1)
    library.fixture.on('/entries/106', () => deferred(data.article(106, '<p>Recovered body</p>', { status: 'read' })))
    const retry = actions.retryArticle()
    actions.retryArticle()
    assert.equal(store.getState().selectedId, 106)
    assert.equal(store.getState().articleStatus, 'loading')
    assert.equal(library.fixture.pending.length, 1)
    library.fixture.fail(0, new Error('Still unavailable'))
    await retry
    assert.equal(store.getState().articleStatus, 'error')
    assert.match(store.getState().articleError, /Still unavailable/)
    const next = actions.retryArticle()
    library.fixture.flush(); await next
    assert.equal(store.getState().articleStatus, 'ready')
    assert.match(store.getState().article.content, /Recovered body/)
    assert.equal(writeCalls(library.fixture).length, writesBefore)
  } finally { store.dispose() }
})

test('a late article retry cannot reopen a closed article or leak through an A-B-A switch', async () => {
  for (const leave of ['close', 'account']) {
    const library = createLibrary({ count: 6, newest: 106 })
    const originalScope = { profile: 'A' }
    const store = I.createReaderStore({ rest: library.rest, scope: originalScope, autoRead: 'off', isVisible: () => false })
    const actions = I.createReaderActions({ store })
    try {
      await store.init()
      library.fixture.on('/entries/106', () => { throw new Error('Unavailable') })
      await store.openEntry(106)
      library.fixture.on('/entries/106', () => deferred(data.article(106, '<p>Late body</p>')))
      const retry = actions.retryArticle()
      if (leave === 'close') store.closeArticle()
      else { await store.setScope({ profile: 'B' }); await store.setScope(originalScope) }
      library.fixture.flush(); await retry
      assert.equal(store.getState().article, null)
      assert.equal(store.getState().selectedId, null)
      assert.deepEqual(writeCalls(library.fixture), [])
    } finally { store.dispose() }
  }
})
