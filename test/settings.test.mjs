import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import { createSettingsPage, modelKey } from '../src/client/settings.js'
import { createSettingsMemory, createSettingsHost } from '../src/client/settings-host.js'
import { createMinifluxService } from '../src/server/service.js'

const dom = new JSDOM('<html><body></body></html>', { url: 'https://fixture.test', pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: callback => callback() })
const require = createRequire(import.meta.url)
const React = require('react'), { createRoot } = require('react-dom/client')
const { act, createElement: h } = React
const P = {
  Button: ({ variant, size, ...props }) => h('button', props),
  Input: ({ className, ...props }) => h('span', { className }, h('input', props)),
  Tag: ({ tone, children }) => h('span', null, children),
  Menu: ({ anchor, open, children }) => h('div', null, anchor, open && h('div', { role: 'menu' }, children)),
  Modal: ({ open, title, description, footer, onClose }) => open ? h('div', { role: 'dialog', 'aria-label': title }, h('p', null, description), footer,
    h('button', { onClick: onClose }, 'Close')) : null,
}
const Settings = createSettingsPage(React, P)
const catalog = () => ({ default: { provider: 'account', model: 'flash' }, groups: [
  { id: 'account', name: 'DeepSeek account', models: [{ id: 'flash', name: 'DeepSeek Flash' }] },
  { id: 'custom', name: 'My provider', models: [{ id: 'chosen', name: 'Chosen model' }] },
], failures: [] })

async function fixture(t, options = {}) {
  const credentials = new Map([['FIXTURE_KEY', 'synthetic-old-key'], ['OTHER_KEY', 'synthetic-other-key']])
  const verified = []
  const calls = [], mutations = [], listeners = new Set(), updates = new Set()
  let value = { baseUrl: 'https://saved.test', apiKeyEnv: 'FIXTURE_KEY', summaryMode: 'default', summaryModel: null, ...options.value }
  let snapshot = { status: 'ready', value, writable: options.writable ?? true, revision: 2 }
  const state = { accepted: true, keyFailure: false, connectionFailure: false, catalog: catalog(), ...options }
  const form = { getSnapshot: () => snapshot, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
    mutate: async (ops, revision) => {
      calls.push('config'); mutations.push({ ops, revision })
      if (state.onMutate) await state.onMutate()
      if (!state.accepted || revision !== snapshot.revision) return false
      const next = { ...value }
      for (const op of ops) { if (op.op === 'unset') delete next[op.path[0]]; else next[op.path[0]] = op.value }
      publish(next)
      return true
    },
  }
  const publish = next => { value = next; snapshot = { ...snapshot, value, revision: snapshot.revision + 1 }; listeners.forEach(fn => fn()) }
  const api = { request: async path => {
    calls.push(path)
    if (path === '/configuration') return { namespace: 'fixture', baseUrl: 'https://old.test', apiKeyEnv: 'OLD_KEY', legacyKeyFile: false, ...options.info }
    if (path === '/status') return { configured: true, base_url: value.baseUrl }
    if (path === '/connection-check') {
      verified.push([value.baseUrl, credentials.get(value.apiKeyEnv)])
      if (state.onCheck) await state.onCheck()
      if (state.connectionFailure) throw Object.assign(new Error('private server details'), { code: 'connection_auth' })
      if (state.checkConnection) return state.checkConnection()
      return { ok: true, base_url: value.baseUrl }
    }
    throw new Error('Unexpected request')
  } }
  const host = { models: async () => state.catalogLoader ? state.catalogLoader() : state.catalog,
    credential: async ref => state.credentialLoader ? state.credentialLoader(ref) : ({ configured: state.credentialConfigured ?? credentials.has(ref), writable: true }),
    subscribe: fn => { updates.add(fn); return () => updates.delete(fn) } }
  const memory = createSettingsMemory(), generation = {}, cache = memory.forConnection(generation, () => true)
  const props = { api, host, forms: { get: () => form }, current: () => true, memory: cache,
    storeCredential: async (ref, token) => {
      calls.push(['key', ref, token])
      if (state.onKey) await state.onKey()
      if (state.keyFailure) throw new Error('secret backend details')
      credentials.set(ref, token)
    } }
  let container, root
  const mount = async () => { container = document.createElement('div'); document.body.append(container); root = createRoot(container); await act(async () => root.render(h(Settings, props))) }
  const unmount = async () => { if (root) { await act(async () => root.unmount()); root = null; container.remove() } }
  await mount(); t.after(unmount)
  const buttons = text => [...container.querySelectorAll('button')].filter(e => e.textContent === text)
  const click = async (text, last = false) => { const button = last ? buttons(text).at(-1) : buttons(text)[0]; assert(button, text); await act(async () => button.click()) }
  const input = field => container.querySelector(`[data-field="${field}"]`)
  const type = async (field, next) => {
    const element = input(field); assert(element, field)
    if (field === 'summaryModel') {
      await act(async () => element.click())
      const choice = [...container.querySelectorAll('[data-model-choice]')].find(e => e.dataset.modelChoice === next)?.closest('button')
      assert(choice, 'Available model choice')
      await act(async () => choice.click())
      return
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(element, next)
      element.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  }
  const choices = async () => {
    await act(async () => input('summaryModel').click())
    const values = [...container.querySelectorAll('[data-model-choice]')].map(e => e.dataset.modelChoice)
    await act(async () => input('summaryModel').click())
    return values
  }
  return { credentials, verified, calls, mutations, state, props, memory, cache, click, input, type, buttons, mount, unmount, choices,
    node: () => container, value: () => value,
    publish: async next => act(async () => publish({ ...value, ...next })),
    refresh: async () => act(async () => updates.forEach(fn => fn())),
    render: async changes => { Object.assign(props, changes); await act(async () => root.render(h(Settings, props))) },
  }
}

test('bundle settings use the full detail column without a second page header or scroll area', async t => {
  const style = document.createElement('style')
  style.textContent = await readFile(new URL('../src/client/styles.css', import.meta.url), 'utf8')
  document.head.append(style)
  t.after(() => style.remove())
  const f = await fixture(t)
  const section = f.node().querySelector('[data-miniflux-settings]')
  const layout = window.getComputedStyle(section)
  assert.equal(layout.width, '100%')
  assert.ok(!layout.maxWidth || layout.maxWidth === 'none', layout.maxWidth)
  assert.ok(!section.querySelector('header'))
  assert.equal(section.querySelectorAll('h2').length, 0)
  assert.equal(window.getComputedStyle(section.querySelector('.mf-settings-body')).gap, '24px')
  for (const [locale, token, model, refresh] of [['en', 'API token', 'Summary model', 'Refresh models'], ['zh', 'API 令牌', '摘要模型', '刷新模型']]) {
    await f.render({ locale })
    assert.equal(f.input('token').labels[0].textContent, token)
    assert.equal(f.input('summaryModel').labels[0].textContent, model)
    assert.equal(f.buttons(refresh).length, 1)
    const action = window.getComputedStyle(f.buttons(refresh)[0])
    assert.ok(parseFloat(action.paddingInline) > 0, 'leave space around the refresh label')
    assert.equal(action.marginInlineEnd, `-${action.paddingInline}`, 'align the label with the picker edge')
  }
  assert.notEqual(window.getComputedStyle(section.querySelector('.mf-settings-body')).overflowY, 'auto')
  await f.render({ api: { request: async () => { throw new Error('Unavailable') } } })
  assert.ok(!f.node().querySelector('.mf-settings-page'))
  assert.ok(f.node().querySelector('[role=alert] button'))
})

test('connection fields and summary picker share the standard DSH settings surface', async t => {
  const style = document.createElement('style')
  style.textContent = await readFile(new URL('../src/client/styles.css', import.meta.url), 'utf8')
  document.head.append(style)
  t.after(() => style.remove())
  const f = await fixture(t)
  f.node().querySelector('details').open = true
  for (const name of ['baseUrl', 'token', 'apiKeyEnv', 'summaryModel']) {
    const field = f.input(name)
    const surface = name === 'summaryModel' ? field : field.closest('.mf-settings-input')
    assert.equal(window.getComputedStyle(surface).background, 'var(--dsw-alias-bg-layer-1)', name)
  }
})

test('read-only bundle settings show the saved configuration but cannot edit it or the token', async t => {
  const f = await fixture(t, { writable: false })
  assert.match(f.node().textContent, /read-only/)
  assert.equal(f.input('baseUrl').value, 'https://saved.test')
  assert.equal(f.input('apiKeyEnv').value, 'FIXTURE_KEY')
  assert.equal(f.input('token').value, '')
  for (const name of ['baseUrl', 'apiKeyEnv', 'token', 'summaryModel']) assert.equal(f.input(name).disabled, true)
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
  assert.ok(!f.calls.some(Array.isArray))
})

test('native snapshot supplies both values and revision; picking a model never overwrites stale configuration fields', async t => {
  const f = await fixture(t)
  assert.equal(f.input('baseUrl').value, 'https://saved.test')
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' }))
  await f.click('Save and test')
  assert.equal(f.mutations[0].revision, 2)
  assert.deepEqual(f.mutations[0].ops.map(op => op.path[0]), ['summaryMode', 'summaryModel'])
  assert.equal(f.value().baseUrl, 'https://saved.test')
  assert.deepEqual(f.value().summaryModel, { provider: 'custom', model: 'chosen' })
  assert.match(f.node().textContent, /Connection verifiedhttps:\/\/saved.test/)
})

test('one action checks unchanged settings, then saves edits before verifying exactly the saved target', async t => {
  const f = await fixture(t)
  assert.equal(f.buttons('Test connection').length, 0)
  assert.equal(f.buttons('Replace token').length, 0)
  const tokenInput = f.input('token')
  assert.equal(tokenInput.value, '')
  assert.match(tokenInput.placeholder, /Leave blank/)
  assert.equal(f.buttons('Save and test')[0].disabled, false)
  await f.click('Save and test')
  assert.equal(f.mutations.length, 0)
  assert(!f.calls.some(call => Array.isArray(call)))
  assert.deepEqual(f.calls.slice(-2), ['/status', '/connection-check'])
  await f.type('baseUrl', ' https://saved.test ')
  await f.click('Save and test')
  assert.equal(f.mutations.length, 0, 'Whitespace-only edits do not rewrite settings')
  assert.equal(f.calls.filter(call => call === '/connection-check').length, 2)
  assert.equal(f.input('baseUrl').value, 'https://saved.test')
  await f.type('baseUrl', 'https://new.test')
  await f.type('token', 'synthetic-new-key')
  await f.click('Save and test')
  assert.deepEqual(f.calls.slice(-4), [['key', f.value().apiKeyEnv, 'synthetic-new-key'], 'config', '/status', '/connection-check'])
  assert.notEqual(f.value().apiKeyEnv, 'FIXTURE_KEY')
  assert(!JSON.stringify(f.mutations).includes('synthetic-new-key'))
  assert.equal(f.input('token'), tokenInput, 'The credential input stays mounted after saving')
  assert.equal(f.input('token').value, '')
  assert.match(f.node().textContent, /Connection verifiedhttps:\/\/new.test/)
  assert.equal(f.memory.dirty(), false)
})

test('external updates expose conflicts before saving; rebase merges untouched fields and never reuses a token on a changed connection', async t => {
  const f = await fixture(t)
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' }))
  await f.type('token', 'old-account-key')
  await f.publish({ baseUrl: 'https://another.test', apiKeyEnv: 'ANOTHER_KEY' })
  assert(f.buttons('Save and test')[0].disabled)
  assert.match(f.node().textContent, /Settings changed elsewhere/)
  await f.click('Save and test')
  assert.equal(f.mutations.length, 0)
  await f.click('Keep my edits')
  assert.equal(f.input('baseUrl').value, 'https://another.test')
  assert.equal(f.input('summaryModel').value, modelKey({ provider: 'custom', model: 'chosen' }))
  assert.equal(f.input('token').value, '')
  assert.match(f.node().textContent, /Enter the new token again/)
  await f.click('Save and test')
  assert(!f.calls.some(call => Array.isArray(call)))
  assert.equal(f.value().apiKeyEnv, 'ANOTHER_KEY')
})

test('same-revision refusal is not mislabeled as a conflict; draft remains editable', async t => {
  const f = await fixture(t, { accepted: false })
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' })); await f.click('Save and test')
  assert.match(f.node().textContent, /DSH did not accept/)
  assert.doesNotMatch(f.node().textContent, /Settings changed elsewhere/)
  assert.equal(f.input('summaryModel').value, modelKey({ provider: 'custom', model: 'chosen' }))
})

test('connection feedback reserves two lines before the first check and throughout a retry', async t => {
  const style = document.createElement('style')
  style.textContent = await readFile(new URL('../src/client/styles.css', import.meta.url), 'utf8')
  document.head.append(style)
  t.after(() => style.remove())
  const f = await fixture(t)
  const row = f.node().querySelector('.mf-settings-action-buttons')
  const feedback = row.querySelector('.mf-settings-result')
  const assertReserved = () => {
    const layout = window.getComputedStyle(row)
    assert.equal(parseFloat(layout.minHeight), 2 * parseFloat(window.getComputedStyle(feedback).lineHeight))
    assert.equal(window.getComputedStyle(feedback).maxHeight, '', 'long errors can grow')
  }
  assertReserved()
  await f.click('Save and test')
  assertReserved()
  const retry = Promise.withResolvers()
  f.state.onCheck = () => retry.promise
  await f.click('Save and test')
  assert.equal(feedback.dataset.connectionResult, 'testing')
  assertReserved()
  await act(async () => retry.resolve())
  assert.equal(feedback.dataset.connectionResult, 'connected')
  assertReserved()
})

test('save and test shows one current result, not interim recovery warnings or stacked receipts', async t => {
  const save = Promise.withResolvers(), check = Promise.withResolvers()
  const f = await fixture(t, { value: { baseUrl: '' }, info: { baseUrl: '', nativeSummary: true, auxiliaryAvailable: true },
    onMutate: () => save.promise, onCheck: () => check.promise })
  const result = () => f.node().querySelector('.mf-settings-result')
  await f.type('baseUrl', 'https://first.test')
  await f.type('token', 'synthetic-first')
  await f.click('Save and test')
  assert.equal(f.buttons('Saving…')[0].disabled, true)
  assert.doesNotMatch(result().textContent, /Activation was not confirmed|MINIFLUX_API_KEY/)
  await act(async () => save.resolve())
  assert.equal(f.buttons('Testing…')[0].disabled, true)
  assert.equal(result().textContent, 'Testing…https://first.test')
  await act(async () => check.resolve())
  assert.match(result().textContent, /Connection verifiedhttps:\/\/first.test/)
  assert.equal(f.buttons('Save and test')[0].disabled, false)
})

test('credential failure and connection failure distinguish already-saved settings from pending token', async t => {
  const f = await fixture(t, { keyFailure: true })
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' }))
  await f.type('token', 'synthetic-key')
  await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'model')
  assert.equal(f.input('token').value, 'synthetic-key')
  assert.match(f.node().textContent, /Settings saved.*Token was not saved/)
  assert(!f.calls.includes('/connection-check'))
  f.state.keyFailure = false; f.state.connectionFailure = true
  await f.click('Save and test')
  assert.match(f.node().textContent, /Settings saved.*Token saved.*server refused the token/)
  assert.equal(f.input('token').value, '')
  assert.doesNotMatch(f.node().textContent, /private|secret backend/)
  assert.equal(f.memory.dirty(), false)
})

test('discard is confirmed; host unmount restores the draft in memory, and locale changes preserve edits', async t => {
  const f = await fixture(t)
  await f.type('token', 'unsaved-memory-token')
  const actions = f.node().querySelector('.mf-settings-action-buttons')
  assert.deepEqual([...actions.querySelectorAll('button')].map(button => button.textContent), ['Discard changes', 'Save and test'])
  await f.click('Discard changes')
  assert(f.node().querySelector('[role=dialog]'))
  await f.click('Continue editing')
  assert.equal(f.input('token').value, 'unsaved-memory-token')
  await f.unmount(); await f.mount()
  assert.equal(f.input('token').value, 'unsaved-memory-token')
  assert.match(f.node().textContent, /Unsaved draft restored/)
  await f.render({ locale: 'zh' })
  assert.match(f.node().textContent, /有未保存的修改/)
  assert.equal(f.input('token').value, 'unsaved-memory-token')
  await f.click('放弃修改'); await f.click('放弃修改', true)
  assert.equal(f.input('token').value, '')
  assert.equal(f.memory.dirty(), false)
})

test('late successful credential settlement clears the cached token but cannot start another operation after unmount', async t => {
  let finish
  const f = await fixture(t, { onKey: () => new Promise(resolve => { finish = resolve }) })
  await f.type('token', 'pending-key')
  await f.click('Save and test')
  assert.equal(typeof finish, 'function')
  await f.unmount()
  await f.mount()
  assert.match(f.node().textContent, /Saving/)
  assert.equal(f.input('token'), null, 'Reopening during a pending write must not expose a second editable draft')
  await act(async () => finish())
  assert.equal(f.memory.dirty(), false)
  assert(!f.calls.includes('/connection-check'))
  assert.equal(f.input('token').value, '')
})

async function pressModelKey(key, shiftKey = false) {
  const event = new dom.window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
  await act(async () => document.activeElement.dispatchEvent(event))
  return event.defaultPrevented
}

test('native tasks replace the reader picker without a second catalog request', async t => {
  let loads = 0
  for (const auxiliaryAvailable of [true, false]) {
    const f = await fixture(t, { info: { nativeSummary: true, auxiliaryAvailable },
      catalogLoader() { loads++; return catalog() } })
    await f.refresh()
    assert.equal(Boolean(f.input('summaryModel')), false)
    assert.equal(f.buttons('Refresh models').length, 0)
    assert.equal(loads, 0)
    assert.equal(f.node().textContent.includes('Article summary settings are unavailable'), !auxiliaryAvailable)
    assert.equal(f.node().textContent.includes('DSH default model'), auxiliaryAvailable)
    await f.render({ locale: 'zh' })
    assert.equal(f.node().textContent.includes('文章摘要设置不可用'), !auxiliaryAvailable)
    assert.equal(f.node().textContent.includes('DSH 默认模型'), auxiliaryAvailable)
    await f.click('保存并测试')
    assert.deepEqual(f.mutations, [])
    assert.equal(f.verified.length, 1)
    await f.unmount()
  }
})

test('adopting the native task is explicit and does not erase legacy choices or edit the task', async t => {
  const pinned = { provider: 'custom', model: 'chosen' }
  for (const [summaryMode, label] of [['model', 'chosen · custom'], ['auxiliary', 'Use auxiliary model'], ['deepseek-api', 'Legacy DeepSeek API']]) {
    const f = await fixture(t, { info: { nativeSummary: true, auxiliaryAvailable: true },
      value: { summaryMode, summaryModel: pinned } })
    assert.equal(Boolean(f.input('summaryModel')), false)
    assert.ok(f.node().textContent.includes(label))
    await f.type('baseUrl', 'https://saved.test/')
    await f.click('Save and test')
    assert.equal(f.value().summaryMode, summaryMode)
    assert.deepEqual(f.mutations[0].ops.map(op => op.path[0]), ['baseUrl'])
    await f.click('Use Article summary settings')
    assert.equal(f.mutations.length, 1)
    await f.render({ locale: 'zh' })
    assert.match(f.node().textContent, /保存后.*文章摘要/)
    await f.click('放弃修改'); await f.click('放弃修改', true)
    await f.click('改用「文章摘要」设置')
    await f.click('保存并测试')
    assert.deepEqual(f.mutations[1], { ops: [{ op: 'set', path: ['summaryMode'], value: 'default' }], revision: 3 })
    assert.deepEqual(f.value().summaryModel, pinned)
    assert.equal(f.buttons('改用「文章摘要」设置').length, 0)
    await f.unmount()
  }
})

test('hosts without explicit auxiliary support hide the choice without migrating a saved selection', async t => {
  for (const auxiliaryAvailable of [undefined, false, 'true']) {
    const f = await fixture(t, { info: { auxiliaryAvailable }, value: { summaryMode: 'auxiliary' } })
    assert.ok(!(await f.choices()).includes('auxiliary'))
    assert.equal(f.input('summaryModel').textContent, 'Use auxiliary model (Unavailable)')
    await f.render({ locale: 'zh' })
    assert.equal(f.input('summaryModel').textContent, '使用辅助模型（不可用）')
    await f.type('baseUrl', 'https://saved.test/')
    await f.click('保存并测试')
    assert.equal(f.value().summaryMode, 'auxiliary')
    assert.deepEqual(f.mutations[0].ops.map(op => op.path[0]), ['baseUrl'])
    await f.type('summaryModel', 'default')
    await f.click('保存并测试')
    assert.equal(f.value().summaryMode, 'default')
    await f.unmount()
  }
})

test('reopening focuses the selected model; Tab leaves without accepting another row', async t => {
  const f = await fixture(t)
  const trigger = f.input('summaryModel')
  const chosen = modelKey({ provider: 'custom', model: 'chosen' })
  await f.type('summaryModel', chosen)
  for (const reverse of [false, true]) {
    await act(async () => trigger.click())
    assert.equal(document.activeElement.textContent, 'Chosen model')
    assert.equal(document.activeElement.getAttribute('aria-checked'), 'true')
    assert.equal(document.activeElement.getAttribute('role'), 'menuitemradio')
    assert.equal(f.node().querySelector('[role=group]').getAttribute('aria-label'), 'Summary model')
    assert.match(trigger.getAttribute('aria-label'), /Summary model.*Chosen model.*My provider/)
    assert.equal(await pressModelKey('ArrowUp'), true)
    assert.equal(document.activeElement.textContent, 'DeepSeek Flash')
    assert.equal(document.activeElement.getAttribute('aria-checked'), 'false')
    assert.equal(await pressModelKey('Tab', reverse), false, 'Allow native Tab traversal from the trigger')
    assert.equal(trigger.getAttribute('aria-expanded'), 'false')
    assert.ok(document.activeElement === trigger)
    assert.equal(trigger.value, chosen)
  }
  const draft = f.cache.get('fixture')
  await f.type('summaryModel', chosen)
  assert.ok(f.cache.get('fixture') === draft, 'Confirming the checked row must not rewrite the draft')
  assert.equal(f.mutations.length, 0)
})

test('mouse presses on provider labels and unavailable models keep keyboard navigation in the menu', async t => {
  const f = await fixture(t, { value: { summaryMode: 'model', summaryModel: { provider: 'offline', model: 'missing' } } })
  await f.type('baseUrl', 'https://draft.test')
  const draft = f.cache.get('fixture')
  const trigger = f.input('summaryModel')
  await act(async () => trigger.click())
  await pressModelKey('ArrowDown')
  const focused = document.activeElement
  const provider = f.node().querySelector('[data-model-provider="custom"]')
  const missing = f.node().querySelector('[role=menuitemradio]:disabled')
  function prevented(target, pointerType, button = 0) {
    // JSDOM has no native pointer focus transfer. Check cancellation before the browser would blur the row.
    const event = new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button })
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  const inert = [provider, missing, missing.querySelector('[data-model-choice]')]
  assert.deepEqual(inert.map(row => prevented(row, 'mouse')), [true, true, true])
  for (const row of inert) {
    assert.equal(prevented(row, 'touch'), false)
    assert.equal(prevented(row, 'mouse', 1), false)
  }
  assert.equal(prevented(focused, 'mouse'), false)
  assert.equal(prevented(f.node().querySelector('[role=group]'), 'mouse'), false)
  assert.ok(document.activeElement === focused)
  await pressModelKey('End')
  assert.equal(document.activeElement.textContent, 'Chosen model')
  await pressModelKey('Tab')
  assert.ok(document.activeElement === trigger)
  assert.ok(f.cache.get('fixture') === draft)
  assert.equal(f.mutations.length, 0)
})

test('large catalogs mount a bounded window and keep the last model reachable and distinct', async t => {
  const groups = ['East', 'West'].map(name => ({ id: name, name,
    models: Array.from({ length: 1500 }, (_, i) => ({ id: String(i), name: `Model ${i}` })) }))
  const f = await fixture(t, { catalog: { groups } })
  const trigger = f.input('summaryModel')
  await act(async () => trigger.click())
  const rows = () => f.node().querySelectorAll('[role=menuitemradio]')
  assert.ok(rows().length < 50, `${rows().length} mounted model buttons`)
  await pressModelKey('End')
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Model 1499 · West')
  assert.equal(document.activeElement.getAttribute('aria-posinset'), '3001')
  await pressModelKey('ArrowDown')
  assert.equal(document.activeElement.getAttribute('aria-checked'), 'true')
  await pressModelKey('ArrowUp')
  await act(async () => document.activeElement.click())
  assert.equal(trigger.value, modelKey({ provider: 'West', model: '1499' }))
  await act(async () => trigger.click())
  assert.equal(document.activeElement.getAttribute('aria-checked'), 'true')
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Model 1499 · West')
  const viewport = f.node().querySelector('[role=group]')
  viewport.scrollTop = 0
  await act(async () => viewport.dispatchEvent(new dom.window.Event('scroll')))
  await pressModelKey('End')
  assert.ok(viewport.scrollTop > 0, 'End reveals the focused row again after scrolling away')
  await pressModelKey('Home')
  assert.equal(document.activeElement.getAttribute('aria-posinset'), '1')
  assert.ok(rows().length < 50)
  assert.equal(f.mutations.length, 0)
})

test('identical model names stay distinguishable even within a provider', async t => {
  const groups = [{ id: 'local', name: 'Local', models: [{ id: 'one', name: 'Demo' }, { id: 'two', name: 'Demo' }] },
    { id: 'empty', name: 'Empty', models: [] }]
  const f = await fixture(t, { catalog: { groups } })
  const trigger = f.input('summaryModel')
  await act(async () => trigger.click())
  const rows = [...f.node().querySelectorAll('[role=menuitemradio]')]
  assert.deepEqual(rows.slice(1).map(row => row.getAttribute('aria-label')), ['Demo (one) · Local', 'Demo (two) · Local'])
  assert.equal(rows[0].getAttribute('aria-setsize'), '3')
  await pressModelKey('End')
  await act(async () => document.activeElement.click())
  assert.equal(trigger.textContent, 'Demo (two)')
  assert.equal(trigger.getAttribute('aria-label'), 'Summary model: Demo (two) · Local')
})

test('model refresh updates friendly default names and reports missing models without changing a draft selection', async t => {
  const f = await fixture(t)
  assert.match(f.node().textContent, /Current default: DeepSeek Flash · DeepSeek account/)
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' }))
  f.state.catalog = { default: { provider: 'account', model: 'flash' }, groups: [], failures: [{ name: 'My provider', message: 'private raw error' }] }
  await f.refresh()
  assert.equal(f.input('summaryModel').value, modelKey({ provider: 'custom', model: 'chosen' }))
  assert.match(f.node().textContent, /Unavailable/)
  assert.doesNotMatch(f.node().textContent, /private raw error/)
  await act(async () => f.input('summaryModel').click())
  const missing = f.node().querySelector('[role=menuitemradio][aria-checked=true]')
  assert.ok(missing.disabled)
  assert.match(missing.textContent, /Unavailable/)
  await pressModelKey('End')
  assert.equal(document.activeElement.textContent, 'Follow DSH default model')
  await pressModelKey('Tab')
  await f.click('Save and test')
  assert.equal(f.mutations.length, 0)
  assert.equal(f.input('summaryModel').getAttribute('aria-invalid'), 'true')
})

test('summary-only edits work before Miniflux setup; validation focuses and explains each invalid connection field', async t => {
  const f = await fixture(t, { value: { baseUrl: '' } })
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' })); await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'model')
  await f.type('baseUrl', 'http://remote.test/path')
  await f.click('Save and test')
  assert.equal(f.input('baseUrl').getAttribute('aria-invalid'), 'true')
  assert.equal(document.activeElement, f.input('baseUrl'))
  await f.type('baseUrl', 'https://new.test'); await f.type('apiKeyEnv', 'invalid-name')
  await f.click('Save and test')
  assert.equal(f.input('apiKeyEnv').closest('details').open, true)
  assert.equal(document.activeElement, f.input('apiKeyEnv'))
})

test('a late model catalog cannot replace a newer refresh', async t => {
  let finish
  const f = await fixture(t, { catalogLoader: () => new Promise(resolve => { finish = resolve }) })
  f.state.catalogLoader = null
  await f.refresh()
  assert.match(f.node().textContent, /DeepSeek Flash · DeepSeek account/)
  await act(async () => finish({ groups: [], failures: [], default: { provider: 'stale', model: 'stale' } }))
  assert.match(f.node().textContent, /DeepSeek Flash · DeepSeek account/)
  assert.doesNotMatch(f.node().textContent, /stale · stale/)
})

test('background refresh preserves an empty token input and focus, plus the previously loaded model choices', async t => {
  const f = await fixture(t, { credentialConfigured: false })
  const input = f.input('token')
  input.focus()
  const pending = []
  f.state.credentialLoader = () => new Promise(resolve => pending.push(() => resolve({ configured: false, writable: true })))
  f.state.catalogLoader = () => new Promise(resolve => pending.push(() => resolve(catalog())))
  await f.refresh()
  assert.equal(f.input('token'), input)
  assert.equal(document.activeElement, input)
  assert.equal((await f.choices()).length, 3)
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' }))
  await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'model', 'An in-flight refresh cannot invalidate a known selection')
  await act(async () => pending.forEach(resolve => resolve()))
  f.state.catalogLoader = async () => { throw new Error('offline') }
  await f.refresh()
  assert.equal((await f.choices()).length, 3)
  assert.match(f.node().textContent, /Showing the last loaded list/)
})

test('legacy mode is absent from choices; existing legacy configuration and credential references are preserved until changed', async t => {
  const f = await fixture(t)
  assert(!(await f.choices()).includes('deepseek-api'))
  assert(f.input('apiKeyEnv'), 'Credential reference remains available')
  await f.publish({ summaryMode: 'deepseek-api' })
  assert.equal(f.input('summaryModel').value, 'deepseek-api')
  assert.match(f.input('summaryModel').textContent, /Legacy DeepSeek API/)
  assert(!(await f.choices()).includes('deepseek-api'))
  await f.type('baseUrl', 'https://saved.test/')
  await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'deepseek-api', 'Connection edits do not silently migrate the summary model')
  assert.equal(f.value().apiKeyEnv, 'FIXTURE_KEY')
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' }))
  await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'model')
  assert(!(await f.choices()).includes('deepseek-api'))
})

for (const keyFailure of [false, true]) test(`closing during config persistence still settles the authorized token write; failure=${keyFailure}`, async t => {
  let finish
  const f = await fixture(t, { onMutate: () => new Promise(resolve => { finish = resolve }), keyFailure })
  await f.type('baseUrl', 'https://saved.test/')
  await f.type('token', 'pending-new-key')
  await f.click('Save and test')
  await f.unmount(); await f.mount()
  assert.match(f.node().textContent, /Saving/)
  await act(async () => finish())
  assert(f.calls.some(call => Array.isArray(call) && call[0] === 'key' && call[2] === 'pending-new-key'))
  assert(!f.calls.includes('/connection-check'), 'Closing does not start a later connection test')
  assert.equal(f.input('baseUrl').value, 'https://saved.test/')
  if (keyFailure) {
    assert.equal(f.input('token').value, 'pending-new-key')
    assert.match(f.node().textContent, /Settings saved.*Token was not saved/)
  } else assert.equal(f.input('token').value, '')
})

test('a slow connection test does not lock a reopened editor or erase its new draft', async t => {
  let finish
  const f = await fixture(t, { onCheck: () => new Promise(resolve => { finish = resolve }) })
  await f.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' })); await f.click('Save and test')
  assert.equal(typeof finish, 'function')
  await f.unmount(); await f.mount()
  assert(f.input('baseUrl'), 'All writes are complete, so the form should be available')
  await f.type('baseUrl', 'https://new-draft.test')
  await act(async () => finish())
  assert.equal(f.input('baseUrl').value, 'https://new-draft.test')
  assert.equal(f.cache.get('fixture').draft.baseUrl, 'https://new-draft.test')
})

test('bundle drafts are isolated by host generation and namespace; the native catalog adapter uses no session creation', async () => {
  const memory = createSettingsMemory(), a = {}, b = {}
  const first = memory.forConnection(a, () => true)
  first.set('fixture', { token: 'memory-only' })
  assert.equal(memory.forConnection(a, () => true).get('fixture').token, 'memory-only')
  assert.equal(first.get('other'), undefined)
  assert.equal(memory.forConnection(b, () => true).get('fixture'), undefined)
  first.set('fixture', { token: 'late-old-value' })
  assert.equal(memory.dirty(), false)
  let connected = true
  const events = [], releases = []
  const host = createSettingsHost({ get: () => undefined, remote: { session: { modelCatalog: async () => ({ ok: true, value: catalog() }) },
    credentials: { describe: async () => ({ ok: true, value: { FIXTURE_KEY: { configured: true, writable: false, value: 'must-not-leak' } } }) },
    $on: (event, fn) => { events.push([event, fn]); return () => releases.push(event) },
  } }, () => connected)
  assert.equal((await host.models()).groups.length, 2)
  assert.deepEqual(await host.credential('FIXTURE_KEY'), { configured: true, writable: false })
  const release = host.subscribe(() => {})
  assert.equal(events.length, 5); release(); assert.equal(releases.length, 5)
  connected = false
  await assert.rejects(host.models(), /Connection changed/)
})

test('settings read the DSH 0.3 catalog and never retry failures on the legacy API', async () => {
  const value = catalog()
  const models = { catalog: async () => ({ ok: true, value }) }
  const remote = {}
  const host = createSettingsHost({ remote, get: name => name === 'remote.models' ? models : undefined }, () => true)
  assert.deepEqual(await host.models(), value)
  let legacyReads = 0
  remote.session = { modelCatalog: async () => { legacyReads++; return { ok: true, value } } }
  models.catalog = async () => ({ ok: false })
  await assert.rejects(host.models(), /Model catalog unavailable/)
  assert.equal(legacyReads, 0)
})

for (const [origin, destination, ref] of [
  ['https://saved.test', 'https://destination.test', 'FIXTURE_KEY'],
  ['https://saved.test', 'https://saved.test:8443', 'FIXTURE_KEY'],
  ['https://localhost', 'http://localhost', 'FIXTURE_KEY'],
  ['https://saved.test', 'https://saved.test', 'DESTINATION_KEY'],
]) test(`connection admission requires explicit input for ${destination} / ${ref}`, async t => {
  const f = await fixture(t, { value: { baseUrl: origin } })
  await f.type('baseUrl', destination)
  await f.type('apiKeyEnv', ref)
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
  assert.deepEqual(f.verified, [])
  assert.equal(f.input('token').getAttribute('aria-invalid'), 'true')
})

test('connection admission prepares the destination while the saved origin still uses its own key', async t => {
  const key = Promise.withResolvers(), config = Promise.withResolvers()
  const f = await fixture(t, { onKey: () => key.promise, onMutate: () => config.promise })
  const origins = new Map([['https://saved.test', 'synthetic-old-key'], ['https://destination.test', 'synthetic-destination']])
  const reads = []
  const service = createMinifluxService(f.value, { env: {},
    resolveCredential: async ref => ({ value: f.credentials.get(ref) }),
    fetchImpl: async (url, options) => {
      const { origin, pathname } = new URL(url)
      assert.equal(pathname, '/v1/me')
      assert.equal(options.method, 'GET')
      assert.equal(options.headers['X-Auth-Token'], origins.get(origin))
      reads.push(origin)
      return Response.json({ id: 1 })
    } })
  f.state.checkConnection = () => service.checkConnection()
  await f.type('baseUrl', 'https://destination.test')
  await f.type('token', 'synthetic-destination')
  await f.click('Save and test')
  const write = f.calls.find(Array.isArray)
  assert.ok(write, 'Prepare credential before activating settings')
  const ref = write[1]
  assert.notEqual(ref, 'FIXTURE_KEY')
  assert.equal(f.mutations.length, 0)
  await service.checkConnection()
  await act(async () => key.resolve())
  await service.checkConnection()
  assert.equal(f.credentials.get(f.value().apiKeyEnv), 'synthetic-old-key')
  assert.equal(f.value().baseUrl, 'https://saved.test')
  assert.deepEqual(f.mutations, [{ revision: 2, ops: [
    { op: 'set', path: ['baseUrl'], value: 'https://destination.test' }, { op: 'set', path: ['apiKeyEnv'], value: ref },
  ] }])
  await act(async () => config.resolve())
  assert.deepEqual(f.verified, [['https://destination.test', 'synthetic-destination']])
  assert.deepEqual(reads, ['https://saved.test', 'https://saved.test', 'https://destination.test'])
})

test('connection admission leaves the previous connection usable on preparation failure or form conflict', async t => {
  const f = await fixture(t, { keyFailure: true })
  await f.type('baseUrl', 'https://destination.test')
  await f.type('token', 'synthetic-destination')
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
  assert.match(f.node().textContent, /Could not confirm the new token/)
  f.state.keyFailure = false
  const config = Promise.withResolvers()
  f.state.onMutate = () => config.promise
  await f.click('Save and test')
  await f.publish({ summaryMode: 'deepseek-api' })
  await act(async () => config.resolve())
  const ref = f.calls.filter(Array.isArray).at(-1)[1]
  assert.match(f.node().textContent, /prepared/i)
  assert.ok(f.node().textContent.includes(ref))
  assert.equal(f.credentials.get(ref), 'synthetic-destination')
  assert.equal(f.value().baseUrl, 'https://saved.test')
  assert.equal(f.credentials.get(f.value().apiKeyEnv), 'synthetic-old-key')
  assert.deepEqual(f.verified, [])
})

test('connection admission refuses an existing unrelated destination reference', async t => {
  const f = await fixture(t)
  await f.type('apiKeyEnv', 'OTHER_KEY')
  await f.type('token', 'synthetic-destination')
  await f.click('Save and test')
  assert.equal(f.credentials.get('OTHER_KEY'), 'synthetic-other-key')
  assert.deepEqual(f.mutations, [])
  assert.equal(f.input('apiKeyEnv').getAttribute('aria-invalid'), 'true')
})

test('connection admission keeps canonical-equivalent addresses on their existing reference', async t => {
  const f = await fixture(t)
  await f.type('baseUrl', 'https://SAVED.test:443/')
  await f.click('Save and test')
  assert.equal(f.value().apiKeyEnv, 'FIXTURE_KEY')
  assert.equal(f.verified.length, 1)
  assert.equal(f.verified[0][1], 'synthetic-old-key')
})

for (const ref of ['OTHER_KEY', 'MINIFLUX_API_KEY']) test(`first address with ${ref} requires a destination token`, async t => {
  const f = await fixture(t, { value: { baseUrl: '', apiKeyEnv: undefined }, info: { baseUrl: '' } })
  await f.type('baseUrl', 'https://first.test')
  if (ref === 'OTHER_KEY') await f.type('apiKeyEnv', ref)
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
  assert.deepEqual(f.calls.filter(Array.isArray), [])
  assert.deepEqual(f.verified, [])
  assert.equal(f.input('token').getAttribute('aria-invalid'), 'true')
  assert.match(f.node().textContent, /Enter the token for the new connection/)
})

test('first address stays unpublished until its unique credential is stored', async t => {
  const key = Promise.withResolvers()
  const f = await fixture(t, { value: { baseUrl: '', apiKeyEnv: undefined }, info: { baseUrl: '' }, onKey: () => key.promise })
  await f.type('baseUrl', 'https://first.test')
  await f.type('token', 'synthetic-first')
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
  assert.equal(f.value().baseUrl, '')
  assert.deepEqual(f.verified, [])
  const write = f.calls.find(Array.isArray)
  assert.ok(write)
  const ref = write[1]
  assert.match(ref, /^MINIFLUX_API_KEY_[0-9a-f]{32}$/)

  // Another app claims the default alias after the editor saw it was unused.
  f.credentials.set('MINIFLUX_API_KEY', 'synthetic-other-app')
  await act(async () => key.resolve())
  assert.deepEqual(f.mutations, [{ revision: 2, ops: [
    { op: 'set', path: ['baseUrl'], value: 'https://first.test' }, { op: 'set', path: ['apiKeyEnv'], value: ref },
  ] }])
  assert.deepEqual(f.calls.filter(Array.isArray), [['key', ref, 'synthetic-first']])
  assert.equal(f.credentials.get('MINIFLUX_API_KEY'), 'synthetic-other-app')
  assert.deepEqual(f.verified, [['https://first.test', 'synthetic-first']])
})

test('first setup and legacy migration keep their intended credential sources', async t => {
  const f = await fixture(t, { value: { baseUrl: '', apiKeyEnv: undefined }, info: { baseUrl: '' } })
  await f.type('baseUrl', 'https://first.test'); await f.type('token', 'synthetic-first')
  await f.click('Save and test')
  assert.match(f.value().apiKeyEnv, /^MINIFLUX_API_KEY_[0-9a-f]{32}$/)
  assert.deepEqual(f.verified, [['https://first.test', 'synthetic-first']])

  const legacy = await fixture(t, { value: { apiKeyEnv: undefined }, info: { legacyKeyFile: true } })
  await legacy.type('summaryModel', modelKey({ provider: 'custom', model: 'chosen' }))
  await legacy.click('Save and test')
  assert.equal(legacy.value().apiKeyEnv, undefined)
  legacy.state.keyFailure = true
  await legacy.type('token', 'synthetic-migration')
  await legacy.click('Save and test')
  assert.equal(legacy.value().apiKeyEnv, undefined)
  legacy.state.keyFailure = false
  await legacy.click('Save and test')
  assert.equal(legacy.credentials.get(legacy.value().apiKeyEnv), 'synthetic-migration')
})

test('a new settings owner cannot render the old form, recover its token or activate its pending switch', async t => {
  const barrier = Promise.withResolvers()
  let owner = 'first'
  const f = await fixture(t, { onKey: () => barrier.promise })
  await f.render({ current: () => owner === 'first' })
  await f.type('baseUrl', 'https://destination.test')
  await f.type('token', 'synthetic-destination'); await f.click('Save and test')
  owner = 'second'
  const metadata = Promise.withResolvers()
  const forms = f.props.forms
  await f.render({ api: { request: () => metadata.promise }, current: () => owner === 'second',
    memory: f.memory.forConnection({}, () => owner === 'second'),
    forms: { get: ns => { assert.equal(ns, 'second'); return forms.get(ns) } } })
  assert.equal(f.input('token'), null)
  await act(async () => metadata.resolve({ namespace: 'second', baseUrl: 'https://saved.test' }))
  assert.equal(f.input('token').value, '')
  await act(async () => barrier.resolve())
  assert.deepEqual(f.mutations, [])
  await f.unmount(); await f.mount()
  assert.equal(f.input('token').value, '')
})

test('competing GUI saves with the same unused reference prefix cannot replace the winning credential', async t => {
  const waits = []
  const first = await fixture(t, { onMutate: () => { const wait = Promise.withResolvers(); waits.push(wait); return wait.promise } })
  const second = await fixture(t)
  await second.render({ api: first.props.api, host: first.props.host, forms: first.props.forms, storeCredential: first.props.storeCredential })
  for (const [editor, name] of [[first, 'first'], [second, 'second']]) {
    await editor.type('baseUrl', 'https://' + name + '.test')
    await editor.type('apiKeyEnv', 'UNUSED')
    await editor.type('token', 'synthetic-' + name)
    await editor.click('Save and test')
  }
  assert.equal(waits.length, 2)
  await act(async () => waits[0].resolve())
  await act(async () => waits[1].resolve())
  assert.equal(first.value().baseUrl, 'https://first.test')
  assert.equal(first.credentials.get(first.value().apiKeyEnv), 'synthetic-first')
  assert.equal(first.credentials.get('FIXTURE_KEY'), 'synthetic-old-key')
  const losingRef = first.calls.filter(Array.isArray).at(-1)[1]
  assert.notEqual(losingRef, first.value().apiKeyEnv)
  assert.equal(first.credentials.get(losingRef), 'synthetic-second')
  assert.ok(second.node().textContent.includes(losingRef))
  assert.deepEqual(first.verified, [['https://first.test', 'synthetic-first']])
})

test('an unsaved token follows only the destination for which it was entered', async t => {
  const f = await fixture(t)
  await f.type('token', 'synthetic-rotation')
  await f.type('baseUrl', 'https://other.test')
  assert.equal(f.input('token').value, '')
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
})

test('first address with an explicit token keeps a preconfigured reference intact', async t => {
  const f = await fixture(t, { value: { baseUrl: '' }, info: { baseUrl: '' } })
  await f.type('baseUrl', 'https://first.test'); await f.type('token', 'synthetic-first')
  await f.click('Save and test')
  assert.equal(f.credentials.get('FIXTURE_KEY'), 'synthetic-old-key')
  assert.deepEqual(f.verified, [['https://first.test', 'synthetic-first']])
})
