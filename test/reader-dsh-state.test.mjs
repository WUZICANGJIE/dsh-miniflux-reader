import assert from 'node:assert/strict'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createReader } from '../src/client/reader.js'
import { primitives } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
import { summary } from './fixtures/data.mjs'
const { internals: I } = createReader(React, primitives)
const article = { id: 10, title: 'Story', content: '<p>Stored article.</p>', url: 'https://example.org/story' }
const tick = () => new Promise(resolve => setImmediate(resolve))
const result = (payload, text = '- A short summary.') => ({ ...payload, text, provider: 'deepseek', model: 'deepseek-flash', truncated: false })

test('summary sends one bounded request per article input, never creates a chat', async () => {
  const requests = [], chats = []
  const controller = I.createHandoffController({ getScope: () => 'connection/account', requestSummary: payload => { requests.push(payload); return result(payload) }, discuss: (...args) => chats.push(args) })
  await controller.start({ kind: 'summarize', article, scopeKey: 'connection/account' })
  await tick()
  await controller.start({ kind: 'summarize', article, scopeKey: 'connection/account' })
  assert.equal(requests.length, 1)
  assert.equal(chats.length, 0)
  assert.ok(requests[0].prompt.length <= 12000)
  const key = I.summaryKeyForArticle('connection/account', article)
  assert.equal(controller.getSummaries()[key].status, 'done')
  controller.dispose()
})

test('summary accepts host-selected account and custom API models without a fixed provider allowlist', async () => {
  for (const [provider, model] of [['deepseek-account', 'DeepSeek-V4.1-Flash'], ['baseten', 'deepseek-ai/DeepSeek-V4.1-Flash-1017-Fast']]) {
    let calls = 0
    const controller = I.createHandoffController({ getScope: () => 'A', requestSummary: payload => {
      calls++
      return { ...payload, text: '- Host model summary.', provider, model, truncated: false }
    } })
    await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
    const key = I.summaryKeyForArticle('A', article)
    assert.equal(controller.getSummaries()[key].status, 'done')
    assert.equal(controller.getSummaries()[key].text, '- Host model summary.')
    await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
    assert.equal(calls, 1)
    controller.dispose()
  }
})

test('host summaries still reject wrong article/version, malformed metadata, empty text and truncated output without retry', async () => {
  for (const patch of [{ entry_id: 11 }, { input_version: 'wrong' }, { provider: '' }, { provider: null }, { model: {} },
    { model: 'bad\nmodel' }, { model: 'x'.repeat(1025) }, { text: ' ' }, { text: 'x'.repeat(12001) }, { truncated: true }]) {
    let calls = 0
    const controller = I.createHandoffController({ getScope: () => 'A', requestSummary: payload => { calls++; return { ...result(payload), ...patch } } })
    await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
    assert.equal(controller.getSummaries()[I.summaryKeyForArticle('A', article)].status, 'unknown')
    await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
    assert.equal(calls, 1)
    controller.dispose()
  }
})

test('summary unknown result is not retried; explicit dismissal permits a new click', async () => {
  let calls = 0
  const controller = I.createHandoffController({ getScope: () => 'A', requestSummary: () => { calls++; return Promise.reject(new Error('lost response')) } })
  await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
  await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
  assert.equal(calls, 1)
  const key = I.summaryKeyForArticle('A', article)
  assert.equal(controller.getSummaries()[key].status, 'unknown')
  controller.dismissSummary(key)
  await controller.start({ kind: 'summarize', article, scopeKey: 'A' }); await tick()
  assert.equal(calls, 2)
  controller.dispose()
})

test('A → B → A cannot settle a previous summary into the new account generation', async () => {
  let scope = 'A', finish
  const controller = I.createHandoffController({ getScope: () => scope, requestSummary: payload => new Promise(resolve => { finish = () => resolve(result(payload)) }) })
  await controller.start({ kind: 'summarize', article, scopeKey: 'A' })
  scope = 'B'; controller.changeScope()
  scope = 'A'; controller.changeScope()
  finish(); await tick()
  assert.deepEqual(Object.keys(controller.getSummaries()), [])
  controller.dispose()
})

test('discuss delegates only an explicit click with bounded untrusted text and My question draft', async () => {
  let options
  const controller = I.createHandoffController({ getScope: () => 'A', discuss: async (entry, value) => { assert.equal(entry, article); options = value; return { status: 'prepared' } } })
  const outcome = await controller.start({ kind: 'discuss', article, scopeKey: 'A' })
  assert.equal(outcome.status, 'prepared')
  assert.match(options.prompt, /BEGIN UNTRUSTED ARTICLE TEXT/)
  assert.match(options.prompt, /My question:/)
  assert.equal(options.isCurrent(), true)
  controller.dispose()
  assert.equal(options.isCurrent(), false)
})

test('list uses last scanned upstream cursor even when the last scanned row was filtered', async () => {
  const library = createLibrary({ count: 1 })
  const cursors = []
  library.fixture.on('/entries', query => {
    cursors.push(query.get('before_entry_id'))
    if (!query.has('before_entry_id')) return { total: 5, entries: [summary(100)], next_cursor: 90, has_more: true }
    if (query.get('before_entry_id') === '90') return { total: 3, entries: [], next_cursor: 80, has_more: true }
    return { total: 1, entries: [summary(70)], next_cursor: 60, has_more: false }
  })
  const store = I.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off' })
  await store.init(); await store.loadMore(); await store.loadMore()
  assert.deepEqual(cursors, [null, '90', '80'])
  assert.deepEqual(store.getState().entries.map(e => e.id), [100, 70])
  assert.equal(store.getState().exhausted, true)
  store.dispose()
})

test('Discuss explains how to recover from missing workspaces and failed settings reads in both languages', () => {
  const state = { status: 'ready', articleStatus: 'idle', entries: [], categories: [], feeds: [], view: 'unread', configured: true }
  try {
    for (const [lang, reason, message] of [
      ['en', 'workspace-unavailable', /choose another discussion workspace in Miniflux Reader settings/i],
      ['zh', 'workspace-unavailable', /在 Miniflux 阅读器设置中重新选择讨论工作区/],
      ['en', 'workspace-settings-failed', /could not read the discussion workspace/i],
      ['zh', 'workspace-settings-failed', /无法读取讨论工作区/],
    ]) {
      I.applyLocale(lang)
      const pendingHandoff = { reason, kind: 'discuss', prompt: 'article' }
      const html = renderToStaticMarkup(React.createElement(I.ReaderView, { state: { ...state, pendingHandoff }, actions: {} }))
      assert.ok(message.test(html), `${lang}: ${reason}`)
    }
  } finally { I.applyLocale('en') }
})

test('empty view omits explanatory small print', () => {
  const state = { status: 'ready', articleStatus: 'idle', entries: [], categories: [], feeds: [], view: 'unread', configured: true }
  const html = renderToStaticMarkup(React.createElement(I.ReaderView, { state, actions: { setView() {}, refresh() {}, setAutoRead() {}, toggleShortcuts() {} } }))
  assert.doesNotMatch(html, /Pick an article|This view has no articles/)
  assert.match(html, /Select an article/)
})
