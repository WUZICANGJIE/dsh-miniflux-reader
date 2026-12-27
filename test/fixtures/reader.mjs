/** Pure-reader tests use real React plus lightweight host control fixtures. Live DSH is tested separately. */
import React from 'react'
import { createReader } from '../../src/client/reader.js'

// A data URL has no relative base. Resolve the instrumented reader's sibling modules here.
export function importReader(source) {
  const reader = new URL('../../src/client/reader.js', import.meta.url)
  const resolved = source.replace(/from ['"](\.\/[^'"]+)['"]/g, (_, path) => 'from ' + JSON.stringify(new URL(path, reader).href))
  return import('data:text/javascript;base64,' + Buffer.from(resolved).toString('base64'))
}

const h = React.createElement
export const primitives = {
  Input: ({ className, icon, ...props }) => h('span', { className, 'data-host-input': '' }, icon, h('input', props)),
  Button: ({ variant, size, icon, children, ...props }) => h('button', props, icon, children),
  SegmentedTabs: ({ items, value, onChange, label, className }) => h('div', { role: 'tablist', 'aria-label': label, className }, items.map(item => h('button', { key: item.id, id: item.id, role: 'tab', 'data-value': item.value, 'aria-selected': value === item.value, 'aria-controls': item.panelId, onClick: () => onChange(item.value) }, item.label))),
  Menu: ({ open, items, onSelect, anchor }) => h('div', null, anchor, open ? h('div', { role: 'menu' }, items.map(item =>
    item.type === 'separator' ? h('div', { key: item.id, role: 'separator' }) :
      item.type === 'label' ? h('div', { key: item.id, role: 'presentation' }, item.text) :
        h('button', { key: item.id, role: 'menuitem', 'data-value': item.id, onClick: () => onSelect(item.id) }, item.label))) : null)
}
export const ReaderPage = createReader(React, primitives)
export const internals = ReaderPage.internals
export const createReaderStore = internals.createReaderStore
export const PAGE_SIZE = 25
export const composerCalls = []
function atom(value) {
  const listeners = new Set()
  return { get: () => value, set(next) { value = next; listeners.forEach(fn => fn()) }, listen(fn) { listeners.add(fn); return () => listeners.delete(fn) } }
}
export const host = { state: { profile: atom('default'), connectionId: atom(null), focusedSessionOwner: atom(null), focusedStoredSessionId: atom(null), viewport: atom({ narrow: false }) }, activeConnectionId: () => host.state.connectionId.get() }
export function resetFixture() { composerCalls.length = 0; host.state.profile.set('default'); host.state.connectionId.set(null); host.state.viewport.set({ narrow: false }) }

// These adapters retain upstream regression scenario setup while mounting the production
// DSH page; no legacy host interface is shipped in the client bundle.
export const ROUTES_AREA = 'reader-test-page'
export function setRequestProfile() {}
export function createPageFixture(Page = ReaderPage) {
  return { register(ctx) {
    const adapter = { request: ctx.rest, readPreference: (key, fallback) => ctx.storage?.get(key, fallback) ?? fallback,
      writePreference: (key, value) => ctx.storage?.set(key, value), openExternal: ctx.os?.openExternal,
      copyToClipboard: ctx.os?.writeClipboard }
    function TestPage() {
      const profile = React.useSyncExternalStore(host.state.profile.listen, host.state.profile.get)
      const connectionId = React.useSyncExternalStore(host.state.connectionId.listen, host.state.connectionId.get)
      const viewport = React.useSyncExternalStore(host.state.viewport.listen, host.state.viewport.get)
      const scope = React.useMemo(() => ({ connectionId, profile }), [connectionId, profile])
      return h(Page, { adapter, scope, narrow: viewport.narrow, discuss: async () => { throw new Error('No chat in reader fixture') } })
    }
    ctx.register({ area: ROUTES_AREA, render: () => h(TestPage) })
  } }
}
export default { register(ctx) { return createPageFixture(createReader(React, primitives)).register(ctx) } }
