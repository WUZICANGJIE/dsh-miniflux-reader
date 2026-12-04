/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test, afterEach } from 'node:test'
import { readFile } from 'node:fs/promises'
import { mount, settle } from './fixtures/mount.mjs'
import React from 'react'
import { primitives } from './fixtures/reader.mjs'
import { jsx } from 'react/jsx-runtime'
import { createLibrary } from './fixtures/library.mjs'

let mounted
afterEach(async () => { if (mounted) await mounted.unmount(); mounted = null; delete globalThis.__V3_PARSE_CALLS__; delete globalThis.__V3_RENDER_CALLS__ })

test('actual React ArticleRegion memoizes unchanged body and base through list append/status/star updates', async () => {
  const source = await readFile(new URL('../src/client/reader.js', import.meta.url), 'utf8')
  const signature = /function parseArticleHtml\(html(?:, sourceUrl)?\) \{/
  assert.match(source, signature, 'instrument the production parser, not a fixture reimplementation')
  const renderSignature = /function renderArticleNodes\(nodes, options = \{\}\) \{/
  assert.match(source, renderSignature)
  const instrumented = source.replace(signature, match => match + '\n  globalThis.__V3_PARSE_CALLS__ += 1')
    .replace(renderSignature, match => match + '\n  if (options.openExternal) globalThis.__V3_RENDER_CALLS__ += 1')
  globalThis.__V3_PARSE_CALLS__ = 0
  globalThis.__V3_RENDER_CALLS__ = 0
  const { createReader } = await import('data:text/javascript;base64,' + Buffer.from(instrumented.replace("'./ui.js'", JSON.stringify(new URL('../src/client/ui.js', import.meta.url).href))).toString('base64'))
  const { internals } = createReader(React, primitives)
  const library = createLibrary({ count: 3, newest: 100 })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off' })
  await store.init(); await store.openEntry(100)
  let state = { ...store.getState(), article: { ...store.getState().article, url: 'https://news.example.org/posts/story', content: '<p>' + 'Large body '.repeat(12000) + '</p><img src="chart.png" alt="Chart">' } }
  const actions = internals.createReaderActions({ store })
  const render = () => jsx(internals.ReaderView, { state, actions })
  mounted = await mount(render())
  assert.equal(globalThis.__V3_PARSE_CALLS__, 1)
  for (let i = 0; i < 5; i += 1) {
    state = { ...state, entries: [...state.entries, { ...state.entries[0], id: 1000 + i }], total: state.total + 1, article: { ...state.article, status: i % 2 ? 'read' : 'unread', starred: i % 2 === 0 }, pending: { [100]: { read: 1 } } }
    await settle(() => mounted.root.render(render()))
  }
  assert.equal(globalThis.__V3_PARSE_CALLS__, 1, 'unchanged large body must not be reparsed for append or canonical status/star changes')
  assert.equal(globalThis.__V3_RENDER_CALLS__, 1, 'unchanged body element tree must not be rebuilt (and reconciled) on every store update')
  assert.equal(mounted.$('img').getAttribute('src'), 'https://news.example.org/posts/chart.png')
  state = { ...state, article: { ...state.article, url: 'https://another.example.org/story' } }
  await settle(() => mounted.root.render(render()))
  assert.equal(globalThis.__V3_PARSE_CALLS__, 2, 'base URL change must invalidate parse')
  assert.equal(mounted.$('img').getAttribute('src'), 'https://another.example.org/chart.png')
  state = { ...state, article: { ...state.article, content: '<p>Changed body.</p>' } }
  await settle(() => mounted.root.render(render()))
  assert.equal(globalThis.__V3_PARSE_CALLS__, 3, 'body change must invalidate parse')
  assert.equal(globalThis.__V3_RENDER_CALLS__, 3)
  assert.match(mounted.$('[data-article-body]').textContent, /Changed body/)
  assert.equal(mounted.$('img'), null)
})
