import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import { createSettingsPage } from '../src/client/settings.js'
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

async function fixture(t, options = {}) {
  const credentials = new Map([['FIXTURE_KEY', 'synthetic-old-key'], ['OTHER_KEY', 'synthetic-other-key']])
  const verified = []
  const calls = [], mutations = [], listeners = new Set(), updates = new Set()
  let value = { baseUrl: 'https://saved.test', apiKeyEnv: 'FIXTURE_KEY', summaryMode: 'default', summaryModel: null, ...options.value }
  let snapshot = { status: 'ready', value, writable: options.writable ?? true, revision: 2, ...options.snapshot }
  const state = { accepted: true, keyFailure: false, connectionFailure: false, ...options }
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
    if (path === '/configuration') return { namespace: 'fixture', baseUrl: 'https://old.test', apiKeyEnv: 'OLD_KEY', legacyKeyFile: false, auxiliaryAvailable: true, ...options.info }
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
  const workspaceListeners = new Set()
  let workspaces = { phase: 'ready', state: 'idle', items: options.workspaces || [] }
  const host = {
    workspaces: {
      getSnapshot: () => workspaces,
      subscribe: fn => { workspaceListeners.add(fn); return () => workspaceListeners.delete(fn) },
    },
    credential: async ref => state.credentialLoader ? state.credentialLoader(ref) : ({ configured: state.credentialConfigured ?? credentials.has(ref), writable: true }),
    subscribe: fn => { updates.add(fn); return () => updates.delete(fn) },
  }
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
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(element, next)
      element.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  }
  return { credentials, verified, calls, mutations, state, props, memory, cache, click, input, type, buttons, mount, unmount,
    node: () => container, value: () => value,
    updateWorkspaces: async next => act(async () => {
      workspaces = { ...workspaces, ...next }
      workspaceListeners.forEach(fn => fn())
    }),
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
  for (const [locale, token, address, save] of [['en', 'API token', 'Server address', 'Save and test'], ['zh', 'API 令牌', '服务器地址', '保存并测试']]) {
    await f.render({ locale })
    assert.equal(f.input('token').labels[0].textContent, token)
    assert.equal(f.input('baseUrl').labels[0].textContent, address)
    assert.equal(f.buttons(save).length, 1)
  }
  assert.notEqual(window.getComputedStyle(section.querySelector('.mf-settings-body')).overflowY, 'auto')
  await f.render({ api: { request: async () => { throw new Error('Unavailable') } } })
  assert.ok(!f.node().querySelector('.mf-settings-page'))
  assert.ok(f.node().querySelector('[role=alert] button'))
})

test('connection fields share the standard DSH settings surface', async t => {
  const style = document.createElement('style')
  style.textContent = await readFile(new URL('../src/client/styles.css', import.meta.url), 'utf8')
  document.head.append(style)
  t.after(() => style.remove())
  const f = await fixture(t)
  f.node().querySelector('details').open = true
  for (const name of ['baseUrl', 'token', 'apiKeyEnv']) {
    const surface = f.input(name).closest('.mf-settings-input')
    assert.equal(window.getComputedStyle(surface).background, 'var(--dsw-alias-bg-layer-1)', name)
  }
})

const workspaces = [
  { workspaceId: 'one', title: 'Default', path: '/default' },
  { workspaceId: 'two', title: 'Temp', path: '/tmp/a' },
  { workspaceId: 'three', title: 'Temp', path: '/tmp/b' },
]
const recent = 'Most recently used workspace'
const workspaceButton = f => f.input('discussionWorkspaceId')
const choices = f => [...f.node().querySelectorAll('[role=menuitemradio]')]

test('discussion workspace saves only a stable ID through the revisioned form and can return to recent', async t => {
  const f = await fixture(t, { workspaces })
  assert.equal(workspaceButton(f)?.labels[0].textContent, 'Discussion workspace')
  assert.equal(workspaceButton(f).textContent, recent)
  await f.click(recent)
  assert.deepEqual(choices(f).map(row => row.textContent), [recent, 'Default', 'Temp · /tmp/a', 'Temp · /tmp/b'])
  await f.click('Temp · /tmp/b')
  assert.deepEqual(f.mutations, [])
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [{ ops: [{ op: 'set', path: ['discussionWorkspaceId'], value: 'three' }], revision: 2 }])
  await f.unmount(); await f.mount()
  await f.render({ locale: 'zh-CN' })
  assert.equal(workspaceButton(f).labels[0].textContent, '讨论工作区')
  assert.equal(workspaceButton(f).textContent, 'Temp · /tmp/b')
  await f.click('Temp · /tmp/b')
  assert.equal(choices(f)[3].getAttribute('aria-checked'), 'true')
  await f.click('跟随最近使用的工作区')
  await f.click('保存并测试')
  assert.deepEqual(f.mutations[1], { ops: [{ op: 'set', path: ['discussionWorkspaceId'], value: '' }], revision: 3 })
  assert.equal(f.calls.some(Array.isArray), false)
})

async function key(key, shiftKey = false) {
  const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, shiftKey })
  await act(async () => document.activeElement.dispatchEvent(event))
  return event
}

test('workspace keyboard navigation starts at the saved row; Tab, Shift+Tab and Escape never select', async t => {
  const f = await fixture(t, { workspaces, value: { discussionWorkspaceId: 'two' } })
  await f.type('token', 'pending-token')
  for (const [name, shift] of [['Tab', false], ['Tab', true], ['Escape', false]]) {
    workspaceButton(f).focus()
    await f.click('Temp · /tmp/a')
    assert.equal(document.activeElement.getAttribute('aria-checked'), 'true')
    await key('ArrowDown')
    assert.equal(document.activeElement.textContent, 'Temp · /tmp/b')
    const event = await key(name, shift)
    if (name === 'Tab') assert.equal(event.defaultPrevented, false)
    assert.equal(choices(f).length, 0)
    assert.ok(document.activeElement === workspaceButton(f))
    assert.equal(workspaceButton(f).textContent, 'Temp · /tmp/a')
    assert.equal(f.input('token').value, 'pending-token')
  }
  assert.deepEqual(f.mutations, [])
})

test('live workspace updates preserve selection by ID and recover focus when a row disappears', async t => {
  const f = await fixture(t, { workspaces, value: { discussionWorkspaceId: 'two' } })
  await f.click('Temp · /tmp/a')
  await key('End')
  const next = [{ ...workspaces[1], title: 'Renamed' }, workspaces[0], { ...workspaces[0], workspaceId: 'four' }]
  await f.updateWorkspaces({ items: next })
  assert.ok(document.activeElement === choices(f)[1])
  assert.equal(workspaceButton(f).textContent, 'Renamed')
  assert.equal(choices(f)[1].getAttribute('aria-checked'), 'true')
  assert.notEqual(choices(f)[2].textContent, choices(f)[3].textContent)
  await f.updateWorkspaces({ items: next.slice(1) })
  assert.match(workspaceButton(f).textContent, /unavailable/i)
  assert.match(f.node().textContent, /choose another workspace/i)
  assert.equal(choices(f).some(row => row.getAttribute('aria-checked') === 'true'), false)
  assert.equal(f.memory.dirty(), false)
  await f.render({ locale: 'zh' })
  assert.match(f.node().textContent, /请重新选择工作区/)
  await f.updateWorkspaces({ items: workspaces })
  assert.equal(workspaceButton(f).textContent, 'Temp · /tmp/a')
  assert.deepEqual(f.mutations, [])
})

test('an incomplete workspace list or a removed draft choice cannot silently change the saved ID', async t => {
  const f = await fixture(t, { workspaces })
  await f.click(recent)
  await f.click('Default')
  await f.updateWorkspaces({ state: 'loading' })
  assert.ok(workspaceButton(f).disabled)
  assert.match(f.node().textContent, /loading workspaces/i)
  await f.updateWorkspaces({ state: 'error' })
  assert.match(f.node().textContent, /could not load workspaces/i)
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
  await f.updateWorkspaces({ state: 'idle', items: [] })
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
  assert.ok(f.memory.dirty())
  await f.click('Workspace unavailable')
  await f.click(recent)
  assert.equal(f.memory.dirty(), false)
})

test('workspace conflicts show the actual choices and keep the intended ID on rebase', async t => {
  const f = await fixture(t, { workspaces })
  await f.click(recent)
  await f.click('Default')
  await f.publish({ discussionWorkspaceId: 'three' })
  const diff = f.node().querySelector('.mf-settings-diff')
  assert.match(diff.textContent, /Saved elsewhere: Temp · \/tmp\/b/)
  assert.match(diff.textContent, /My draft: Default/)
  await f.click('Keep my edits')
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [{ ops: [{ op: 'set', path: ['discussionWorkspaceId'], value: 'one' }], revision: 3 }])
})

test('a failed form read never displays recent as the saved discussion preference', async t => {
  const f = await fixture(t, { workspaces, snapshot: { status: 'unavailable', value: undefined, writable: false } })
  assert.equal(workspaceButton(f).disabled, true)
  assert.match(workspaceButton(f).textContent, /could not load settings/i)
  assert.deepEqual(f.mutations, [])
})

test('a reordered menu reveals the same focused workspace without stealing focus on an outside refresh', async t => {
  const f = await fixture(t, { workspaces })
  await f.click(recent)
  await key('End')
  const focused = document.activeElement
  const reveals = []
  focused.scrollIntoView = options => reveals.push(options.block)
  await f.updateWorkspaces({ items: [...workspaces] })
  assert.deepEqual(reveals, [])
  await f.updateWorkspaces({ items: [...workspaces].reverse() })
  assert.ok(document.activeElement === focused)
  assert.deepEqual(reveals, ['nearest'])
  f.input('token').focus()
  await f.updateWorkspaces({ items: [] })
  assert.ok(document.activeElement === f.input('token'))
  assert.equal(f.memory.dirty(), false)
})

test('only a registered automatic default-workspace title gets the localized DSH name', async t => {
  const row = { workspaceId: 'first-use', title: 'default-workspace', path: '/automatic' }
  const f = await fixture(t, { workspaces: [row], value: { discussionWorkspaceId: row.workspaceId } })
  assert.equal(workspaceButton(f).textContent, 'Default workspace')
  await f.render({ locale: 'zh' })
  assert.equal(workspaceButton(f).textContent, '默认工作区')
  await f.updateWorkspaces({ items: [{ ...row, title: '临时' }] })
  await f.click('临时')
  assert.deepEqual(choices(f).map(row => row.textContent), ['跟随最近使用的工作区', '临时'])
  assert.deepEqual(f.mutations, [])
})

test('read-only bundle settings show the saved configuration but cannot edit it or the token', async t => {
  const f = await fixture(t, { writable: false, value: { summaryMode: 'model', summaryModel: { provider: 'custom', model: 'chosen' } } })
  assert.match(f.node().textContent, /read-only/)
  assert.equal(f.input('baseUrl').value, 'https://saved.test')
  assert.equal(f.input('apiKeyEnv').value, 'FIXTURE_KEY')
  assert.equal(f.input('token').value, '')
  for (const name of ['baseUrl', 'apiKeyEnv', 'token', 'discussionWorkspaceId']) assert.equal(f.input(name).disabled, true)
  assert.equal(f.buttons('Use Article summary settings')[0].disabled, true)
  await f.click('Save and test')
  assert.deepEqual(f.mutations, [])
  assert.ok(!f.calls.some(Array.isArray))
})

test('native snapshot supplies both values and revision; adopting native task never overwrites stale configuration fields', async t => {
  const pinned = { provider: 'custom', model: 'chosen' }
  const f = await fixture(t, { value: { summaryMode: 'model', summaryModel: pinned } })
  assert.equal(f.input('baseUrl').value, 'https://saved.test')
  await f.click('Use Article summary settings')
  await f.click('Save and test')
  assert.equal(f.mutations[0].revision, 2)
  assert.deepEqual(f.mutations[0].ops.map(op => op.path[0]), ['summaryMode'])
  assert.equal(f.value().baseUrl, 'https://saved.test')
  assert.equal(f.value().summaryMode, 'default')
  assert.deepEqual(f.value().summaryModel, pinned)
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
  const f = await fixture(t, { value: { summaryMode: 'model', summaryModel: { provider: 'custom', model: 'chosen' } } })
  await f.click('Use Article summary settings')
  await f.type('token', 'old-account-key')
  await f.publish({ baseUrl: 'https://another.test', apiKeyEnv: 'ANOTHER_KEY' })
  assert(f.buttons('Save and test')[0].disabled)
  assert.match(f.node().textContent, /Settings changed elsewhere/)
  await f.click('Save and test')
  assert.equal(f.mutations.length, 0)
  await f.click('Keep my edits')
  assert.equal(f.input('baseUrl').value, 'https://another.test')
  assert.match(f.node().textContent, /After saving, summaries will use the Article summary settings/)
  assert.equal(f.input('token').value, '')
  assert.match(f.node().textContent, /Enter the new token again/)
  await f.click('Save and test')
  assert(!f.calls.some(call => Array.isArray(call)))
  assert.equal(f.value().apiKeyEnv, 'ANOTHER_KEY')
  assert.equal(f.value().summaryMode, 'default')
})

test('same-revision refusal is not mislabeled as a conflict; draft remains editable', async t => {
  const f = await fixture(t, { accepted: false, value: { summaryMode: 'model', summaryModel: { provider: 'custom', model: 'chosen' } } })
  await f.click('Use Article summary settings'); await f.click('Save and test')
  assert.match(f.node().textContent, /DSH did not accept/)
  assert.doesNotMatch(f.node().textContent, /Settings changed elsewhere/)
  assert.match(f.node().textContent, /After saving, summaries will use the Article summary settings/)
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
  const f = await fixture(t, { value: { baseUrl: '' }, info: { baseUrl: '', auxiliaryAvailable: true },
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
  const f = await fixture(t, { keyFailure: true, value: { summaryMode: 'model', summaryModel: { provider: 'custom', model: 'chosen' } } })
  await f.click('Use Article summary settings')
  await f.type('token', 'synthetic-key')
  await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'default')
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

test('native tasks replace the reader picker without a client catalog', async t => {
  for (const auxiliaryAvailable of [true, false]) {
    const f = await fixture(t, { info: { auxiliaryAvailable } })
    await f.refresh()
    assert.equal(Boolean(f.input('summaryModel')), false)
    assert.equal(f.buttons('Refresh models').length, 0)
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
    const f = await fixture(t, { info: { auxiliaryAvailable: true },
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

test('unavailable auxiliary service disables adoption without migrating a saved selection', async t => {
  for (const auxiliaryAvailable of [undefined, false, 'true']) {
    const f = await fixture(t, { info: { auxiliaryAvailable }, value: { summaryMode: 'auxiliary' } })
    assert.match(f.node().textContent, /Use auxiliary model \(Unavailable\)/)
    assert.equal(f.buttons('Use Article summary settings')[0].disabled, true)
    await f.render({ locale: 'zh' })
    assert.match(f.node().textContent, /使用辅助模型（不可用）/)
    assert.equal(f.buttons('改用「文章摘要」设置')[0].disabled, true)
    await f.type('baseUrl', 'https://saved.test/')
    await f.click('保存并测试')
    assert.equal(f.value().summaryMode, 'auxiliary')
    assert.deepEqual(f.mutations[0].ops.map(op => op.path[0]), ['baseUrl'])
    await f.unmount()
  }
})

test('summary-only edits work before Miniflux setup; validation focuses and explains each invalid connection field', async t => {
  const f = await fixture(t, { value: { baseUrl: '', summaryMode: 'model', summaryModel: { provider: 'custom', model: 'chosen' } } })
  await f.click('Use Article summary settings'); await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'default')
  await f.type('baseUrl', 'http://remote.test/path')
  await f.click('Save and test')
  assert.equal(f.input('baseUrl').getAttribute('aria-invalid'), 'true')
  assert.equal(document.activeElement, f.input('baseUrl'))
  await f.type('baseUrl', 'https://new.test'); await f.type('apiKeyEnv', 'invalid-name')
  await f.click('Save and test')
  assert.equal(f.input('apiKeyEnv').closest('details').open, true)
  assert.equal(document.activeElement, f.input('apiKeyEnv'))
})

test('background refresh preserves an empty token input and focus', async t => {
  const f = await fixture(t, { credentialConfigured: false })
  const input = f.input('token')
  input.focus()
  const pending = []
  f.state.credentialLoader = () => new Promise(resolve => pending.push(() => resolve({ configured: false, writable: true })))
  await f.refresh()
  assert.equal(f.input('token'), input)
  assert.equal(document.activeElement, input)
  await act(async () => pending.forEach(resolve => resolve()))
})

test('existing legacy deepseek-api configuration and credential references are preserved until explicitly adopted', async t => {
  const f = await fixture(t)
  assert(f.input('apiKeyEnv'), 'Credential reference remains available')
  await f.publish({ summaryMode: 'deepseek-api' })
  assert.match(f.node().textContent, /Legacy DeepSeek API/)
  await f.type('baseUrl', 'https://saved.test/')
  await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'deepseek-api', 'Connection edits do not silently migrate the summary model')
  assert.equal(f.value().apiKeyEnv, 'FIXTURE_KEY')
  await f.click('Use Article summary settings')
  await f.click('Save and test')
  assert.equal(f.value().summaryMode, 'default')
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
  const f = await fixture(t, { onCheck: () => new Promise(resolve => { finish = resolve }),
    value: { summaryMode: 'model', summaryModel: { provider: 'custom', model: 'chosen' } } })
  await f.click('Use Article summary settings'); await f.click('Save and test')
  assert.equal(typeof finish, 'function')
  await f.unmount(); await f.mount()
  assert(f.input('baseUrl'), 'All writes are complete, so the form should be available')
  await f.type('baseUrl', 'https://new-draft.test')
  await act(async () => finish())
  assert.equal(f.input('baseUrl').value, 'https://new-draft.test')
  assert.equal(f.cache.get('fixture').draft.baseUrl, 'https://new-draft.test')
})

test('bundle drafts are isolated by host generation and namespace; settings host checks credentials and subscribes only to settings/credential events', async () => {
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
  const host = createSettingsHost({ remote: {
    credentials: { describe: async () => ({ ok: true, value: { FIXTURE_KEY: { configured: true, writable: false, value: 'must-not-leak' } } }) },
    $on: (event, fn) => { events.push([event, fn]); return () => releases.push(event) },
  } }, () => connected)
  assert.equal('models' in host, false)
  assert.deepEqual(await host.credential('FIXTURE_KEY'), { configured: true, writable: false })
  const release = host.subscribe(() => {})
  assert.deepEqual(events.map(([event]) => event), ['settings/document-updated', 'credentials/record-updated', 'credentials/reference-updated'])
  release(); assert.equal(releases.length, 3)
  connected = false
  await assert.rejects(host.credential('FIXTURE_KEY'), /Connection changed/)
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

  const legacy = await fixture(t, { value: { apiKeyEnv: undefined, summaryMode: 'model', summaryModel: { provider: 'custom', model: 'chosen' } }, info: { legacyKeyFile: true } })
  await legacy.click('Use Article summary settings')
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
