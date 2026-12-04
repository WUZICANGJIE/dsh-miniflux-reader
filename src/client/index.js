import { createReader } from './reader.js'
import { createAdapter } from './adapter.js'
import { createDiscuss } from './discuss.js'
import { createSettingsPage } from './settings.js'
import { createSettingsHost, createSettingsMemory } from './settings-host.js'
import CSS from './styles.css'

window.__ModuleLoader__.load({
  id: 'dsh-miniflux-reader',
  factory(require) {
    const React = require('react')
    const P = require('@deepseek-ai/dsh-client-ui-primitives')
    const ReaderPage = createReader(React, P)
    const SettingsPage = createSettingsPage(React, P)
    const h = React.createElement
    const PANEL = 'miniflux-reader'
    function Icon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', 'aria-hidden': true },
        h('path', { d: 'M4 4a16 16 0 0 1 16 16M4 11a9 9 0 0 1 9 9' }), h('circle', { cx: 5, cy: 19, r: 1, fill: 'currentColor' }))
    }
    return {
      inject: ['slots', 'locale', 'layout', 'connection', 'sessions', 'workspaces', 'conversation', 'uiWorkspace', 'configForms', 'remote', 'remote.credentials', 'remote.session'],
      apply(ctx) {
        let disposed = false
        const settingsMemory = createSettingsMemory()
        ctx.effect(() => {
          const warn = event => { if (settingsMemory.dirty()) { event.preventDefault(); event.returnValue = '' } }
          const release = ctx.connection.generation.subscribe(() => settingsMemory.clear())
          window.addEventListener('beforeunload', warn)
          return () => { release(); settingsMemory.clear(); window.removeEventListener('beforeunload', warn) }
        }, 'miniflux-reader: settings drafts')
        // Global panels unmount when navigating away. Account identity belongs
        // to the registration, otherwise returning creates a false scope change
        // that clears a pending handoff failure (and completed summary state).
        let account = { id: '', epoch: 0 }
        const accountListeners = new Set()
        const readAccount = () => account
        const subscribeAccount = listener => { accountListeners.add(listener); return () => accountListeners.delete(listener) }
        const changeAccount = id => {
          if (disposed || account.id === id) return
          account = { id, epoch: account.epoch + 1 }
          accountListeners.forEach(listener => listener())
        }
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.pluginStyle = 'dsh-miniflux-reader'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { disposed = true; accountListeners.clear(); ReaderPage.dispose?.(); style.remove() }
        }, 'miniflux-reader: styles')
        function Page() {
          const selectedAccount = React.useSyncExternalStore(subscribeAccount, readAccount)
          const generation = React.useSyncExternalStore(
            callback => ctx.connection.generation.subscribe(callback),
            () => ctx.connection.generation.getSnapshot()
          )
          const current = React.useCallback(() => !disposed && !!generation && ctx.connection.generation.getSnapshot() === generation && account.epoch === selectedAccount.epoch, [generation, selectedAccount.epoch])
          const adapter = React.useMemo(() => ({ ...createAdapter({ current, scope: selectedAccount.id, onScopeChange: changeAccount }),
            openSettings: () => ctx.layout.selectPanel('miniflux-reader-settings'),
          }), [current])
          const discuss = React.useMemo(() => createDiscuss(ctx, { isScopeCurrent: current }), [current])
          const scope = React.useMemo(() => ({ connectionId: `dsh:${generation?.id ?? 'disconnected'}:${selectedAccount.epoch}`, profile: selectedAccount.id || 'default' }), [generation, selectedAccount])
          React.useEffect(() => {
            if (!generation) return
            // The reader store checks status on mount. Poll for subsequent account changes.
            const timer = setInterval(() => { adapter.request('/status').catch(() => {}) }, 15000)
            return () => clearInterval(timer)
          }, [adapter, generation])
          if (!generation) return h('div', { className: 'mf-connection', role: 'status' }, 'Connecting…')
          return h(ReaderPage, { adapter, scope, discuss })
        }
        function Settings({ standalone = false, surface = 'native' }) {
          const generation = React.useSyncExternalStore(callback => ctx.connection.generation.subscribe(callback), () => ctx.connection.generation.getSnapshot())
          const locale = React.useSyncExternalStore(callback => ctx.locale.subscribe(callback), () => ctx.locale.getSnapshot())
          const current = React.useCallback(() => !disposed && !!generation && ctx.connection.generation.getSnapshot() === generation, [generation])
          const api = React.useMemo(() => createAdapter({ current, onScopeChange: changeAccount }), [current])
          const host = React.useMemo(() => createSettingsHost(ctx, current), [current])
          const memory = React.useMemo(() => settingsMemory.forConnection(generation, surface, current), [generation, surface, current])
          const storeCredential = async (ref, value) => {
            if (!current()) throw new Error('The reader connection changed.')
            const result = await ctx.remote.credentials.set(ref, value)
            if (!current() || !result.ok) throw new Error('The credential could not be saved.')
          }
          if (!generation) return h('div', { className: 'mf-connection', role: 'status' }, locale.active.startsWith('zh') ? '正在连接…' : 'Connecting…')
          return h(SettingsPage, { key: generation.id, api, host, memory, current, forms: ctx.configForms, storeCredential,
            locale: locale.active, standalone,
            onBack: standalone ? () => ctx.layout.selectPanel(PANEL) : undefined,
          })
        }
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL }, Page)), 'miniflux-reader: page')
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'miniflux-reader-settings' }, () => h(Settings, { standalone: true, surface: 'reader' }))), 'miniflux-reader: settings page')
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: PANEL, order: 80, label: () => 'Miniflux' }, Settings)), 'miniflux-reader: native settings')
        ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: PANEL }, Icon)), 'miniflux-reader: settings icon')
        ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: 'dsh-miniflux-reader' }, () => h(Settings, { surface: 'plugins' }))), 'miniflux-reader: plugin settings')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL, order: 25, label: () => 'Miniflux' }, Icon)), 'miniflux-reader: navigation')
      }
    }
  }
})
