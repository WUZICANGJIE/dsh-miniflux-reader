import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import React from 'react'
import { internals } from './fixtures/reader.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { until } from './fixtures/rest.mjs'

const dom = new JSDOM('<html><body></body></html>', { pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
const { createRoot } = createRequire(import.meta.url)('react-dom/client')
const { act } = React

async function fixture(t) {
  const library = createLibrary({ newest: 100, count: 3 })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'fixture' }, autoRead: 'off' })
  await store.init()
  const actions = internals.createReaderActions({ store })
  function List() {
    const state = React.useSyncExternalStore(store.subscribe, store.getState)
    return React.createElement(internals.ReaderView, { state, actions })
  }
  const container = document.createElement('div'), root = createRoot(container)
  document.body.appendChild(container)
  await act(async () => root.render(React.createElement(List)))
  t.after(async () => { await act(async () => root.unmount()); store.dispose(); container.remove() })
  const search = container.querySelector('[data-control=search]'), bulk = container.querySelector('[data-action=mark-all-read]')
  const input = async text => act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(search, text)
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  const compose = type => act(async () => search.dispatchEvent(new dom.window.CompositionEvent(type, { bubbles: true })))
  const key = (key, keyCode) => act(async () => {
    search.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, keyCode, bubbles: true }))
  })
  return { library, store, input, compose, bulk, search, key }
}

test('host Input keeps IME keys local and applies only complete searches', async t => {
  const f = await fixture(t)
  assert.ok(f.search.closest('[data-host-input]'), 'reader search uses DSH Input')
  assert.equal(f.search.type, 'search')
  assert.equal(f.search.maxLength, 200)
  const queries = () => f.library.fixture.calls.filter(c => c.bare === '/entries')
    .map(c => new URLSearchParams(c.query).get('search'))
  f.search.focus()
  await f.compose('compositionstart')
  await f.input('に')
  await f.key('Enter')
  await f.key('Escape')
  assert.equal(f.search.value, 'に')
  await f.input('日本')
  await f.compose('compositionend')
  await f.key('Enter', 229)
  assert.deepEqual(queries(), [null])
  await f.key('Enter')
  assert.deepEqual(queries(), [null, '日本'])
  await f.key('Escape')
  assert.equal(f.search.value, '')
  assert.ok(document.activeElement === f.search)
  await f.key('Escape')
  assert.ok(document.activeElement !== f.search)
  await act(async () => new Promise(resolve => setTimeout(resolve, 425)))
  assert.deepEqual(queries(), [null, '日本', null])
  assert.deepEqual(writeCalls(f.library.fixture), [])
})

for (const composing of [false, true]) test(`bulk search intent disables the mounted action before debounce (composing=${composing})`, async t => {
  const f = await fixture(t)
  const reads = () => f.library.fixture.calls.filter(c => c.bare === '/entries').length
  const initial = reads()
  if (composing) await f.compose('compositionstart')
  await f.input('記事')
  assert.equal(f.bulk.disabled, true)
  await act(async () => f.bulk.click())
  assert.deepEqual(writeCalls(f.library.fixture), [])
  if (composing) await act(async () => new Promise(resolve => setTimeout(resolve, 425)))
  assert.equal(reads(), initial)
  if (composing) await f.compose('compositionend')
  await f.input('')
  assert.equal(f.bulk.disabled, false)
  assert.equal(reads(), initial)
})

test('bulk search intent drops a queued capture after type then clear behind a write', async t => {
  const f = await fixture(t)
  f.library.hold.status = true
  let manual, bulk
  await act(async () => {
    manual = f.store.setRead(100, false)
    bulk = f.store.markAllRead(f.store.captureMarkAll())
    await until(() => f.library.fixture.pending.length === 1)
  })
  await f.input('draft'); await f.input('')
  await act(async () => { f.library.fixture.flush(); await manual; await bulk })
  assert.deepEqual(writeCalls(f.library.fixture).map(call => call.bare), ['/entries/status'])
  assert.equal((await bulk).status, 'stale')
  assert.ok(f.store.captureMarkAll())
})

test('search intent after bulk dispatch preserves unknown-result ownership', async t => {
  const f = await fixture(t), response = Promise.withResolvers()
  f.library.fixture.on('/entries/mark-all-read', () => response.promise)
  let pending
  await act(async () => {
    pending = f.store.markAllRead(f.store.captureMarkAll())
    await until(() => writeCalls(f.library.fixture).length === 1)
  })
  await f.input('draft'); await f.input('')
  await act(async () => { response.reject(new Error('fixture response unavailable')); await pending })
  assert.equal((await pending).status, 'uncertain')
  assert.ok(f.store.getState().bulkHold)
  assert.equal(f.store.captureMarkAll(), null)
  assert.equal(f.bulk.disabled, true)
})
