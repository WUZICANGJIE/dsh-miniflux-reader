import { settingsCopy } from './settings-copy.js'

export function validateConnection(baseUrl, ref) {
  try {
    const url = new URL(baseUrl)
    if (/[\s\\]/.test(baseUrl) || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return false
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return false
  } catch { return false }
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)
}

const fields = ['baseUrl', 'apiKeyEnv', 'summaryMode', 'summaryModel']
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const changed = (a, b) => fields.filter(field => !same(a[field], b[field]))
export const modelKey = model => JSON.stringify([model.provider, model.model])
export function settingsValue(value = {}) {
  return { baseUrl: value.baseUrl || '', apiKeyEnv: value.apiKeyEnv ?? 'MINIFLUX_API_KEY',
    summaryMode: value.summaryMode || 'default', summaryModel: value.summaryModel ? { provider: value.summaryModel.provider, model: value.summaryModel.model } : null }
}
const isDirty = editor => changed(editor.base, editor.draft).length > 0 || !!editor.token
const validRef = value => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
const validToken = value => !value || /^[A-Za-z0-9._~+\/-]{8,4096}={0,2}$/.test(value)
function origin(address) {
  try { return new URL(address).origin } catch { return '' }
}
function connectionEdits({ base, draft, token }, info, snapshot) {
  const refEdited = draft.apiKeyEnv.trim() !== base.apiKeyEnv
  // A blank address in the revision-checked form has no origin, including on first setup.
  const switchConnection = refEdited || origin(draft.baseUrl) !== origin(base.baseUrl)
  const legacy = snapshot.value?.apiKeyEnv == null && info.legacyKeyFile && !refEdited
  const prepareKey = switchConnection || (legacy && !!token.trim())
  return { legacy, refEdited, switchConnection, prepareKey }
}

export function createSettingsPage(React, P) {
  const h = React.createElement
  const { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useId } = React
  function ModelRows({ items, size, value, field, close, onChange }) {
    const [cursor, setCursor] = useState(value)
    const focused = useRef(null)
    const viewport = useRef(null)
    const [first, setFirst] = useState(0)
    const active = React.useMemo(() => Math.max(0, items.findIndex(item => item.id === cursor && !item.disabled)), [items, cursor])
    const checkedIndex = React.useMemo(() => items.findIndex(item => item.id === value), [items, value])
    const rowHeight = 34
    function reveal() {
      const list = viewport.current
      const top = active * rowHeight
      if (top < list.scrollTop) list.scrollTop = top
      else if (top + rowHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + rowHeight - list.clientHeight
      setFirst(Math.floor(list.scrollTop / rowHeight))
      focused.current?.focus({ preventScroll: true })
    }
    useLayoutEffect(reveal, [active, items[active].id])

    function navigate(event) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
      // DSH Menu normally activates the focused row on Tab. Instead let the
      // browser traverse from the trigger, not the end of the portal.
      if (event.key === 'Tab') {
        event.stopPropagation()
        close()
        return
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
      event.stopPropagation()
      event.preventDefault()
      const step = event.key === 'ArrowUp' || event.key === 'End' ? -1 : 1
      let next = event.key === 'Home' ? -1 : event.key === 'End' ? items.length : active
      do { next = (next + step + items.length) % items.length } while (items[next].disabled)
      if (next === active) reveal()
      else setCursor(items[next].id)
    }

    // Disabled buttons can suppress mousedown but still blur the focused model.
    function keepModelFocus(event) {
      if (event.pointerType === 'mouse' && event.button === 0) event.preventDefault()
    }

    // The 360px menu shows at most 12 partial rows. Keep the focused and
    // checked rows mounted even when the mouse scrolls far away from them.
    const visible = new Set([active])
    if (checkedIndex >= 0) visible.add(checkedIndex)
    for (let i = Math.max(0, first - 6); i < Math.min(items.length, first + 18); i++) visible.add(i)
    const rows = [...visible].sort((a, b) => a - b).map(index => {
      const item = items[index]
      const style = { top: index * rowHeight, height: rowHeight }
      const onPointerDown = item.disabled ? keepModelFocus : undefined
      if (item.provider) return h('div', { key: item.id, style, onPointerDown, 'data-model-provider': item.provider, title: item.text }, item.text)
      const checked = value === item.id
      return h(P.Button, { key: item.id, style, onPointerDown, type: 'button', variant: 'ghost', role: 'menuitemradio',
        'aria-checked': checked, 'aria-label': item.label, title: item.label, tabIndex: -1, disabled: item.disabled,
        'aria-posinset': item.position, 'aria-setsize': size,
        ref: index === active ? focused : null,
        onClick: () => { if (!checked) onChange(item.id); close() } },
        h('span', { className: 'mf-settings-model-value', 'data-model-choice': item.id }, item.text),
        checked && P.IconCheckOutlineRegular && h(P.IconCheckOutlineRegular, { size: 14, 'aria-hidden': true }))
    })
    return h('div', { ref: viewport, role: 'group', 'aria-label': field, onKeyDown: navigate,
      onScroll: event => setFirst(Math.floor(event.currentTarget.scrollTop / rowHeight)) },
      h('div', { style: { position: 'relative', height: items.length * rowHeight } }, rows))
  }

  function ModelPicker({ items, size, value, label, field, disabled, onChange, ...attrs }) {
    const [open, setOpen] = useState(false)
    const anchor = useRef(null)
    const close = () => {
      setOpen(false)
      anchor.current?.focus({ preventScroll: true })
    }
    useEffect(() => { if (disabled) setOpen(false) }, [disabled])
    return h(P.Menu, { open, portal: true, autoFocus: false, minWidthFromAnchor: true,
      className: 'mf-settings-model-picker', listClassName: 'mf-settings-model-menu',
      onClose: () => setOpen(false), returnFocus: () => anchor.current,
      anchor: h(P.Button, { ...attrs, ref: anchor, type: 'button', variant: 'outline', className: 'mf-settings-model-trigger',
        value, disabled, 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setOpen(previous => !previous),
        onKeyDown: event => {
          if (!event.nativeEvent.isComposing && !open && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setOpen(true) }
        } }, h('span', { className: 'mf-settings-model-value', title: label }, label),
        P.IconChevronDownOutlineRegular && h(P.IconChevronDownOutlineRegular, { size: 16, 'aria-hidden': true })) },
      h(ModelRows, { items, size, value, field, close, onChange }))
  }
  function Editor({ info, form, api, host, storeCredential, current, memory, labels: L, lang }) {
    const snapshot = useSyncExternalStore(fn => form.subscribe(fn), () => form.getSnapshot())
    // Values and their revision MUST come from the same accepted native snapshot.
    const [editor, setEditor] = useState(() => memory?.get(info.namespace) || {
      base: settingsValue(snapshot.value), draft: settingsValue(snapshot.value), revision: snapshot.revision, token: '',
    })
    const editorRef = useRef(editor)
    const alive = useRef(true)
    const locked = useRef(false)
    const section = useRef(null)
    const advanced = useRef(null)
    const prefix = useId()
    const [busy, setBusy] = useState('')
    const [errors, setErrors] = useState({})
    const [notice, setNotice] = useState(() => memory?.get(info.namespace) ? 'restored' : '')
    const [confirm, setConfirm] = useState(false)
    const [result, setResult] = useState(() => editor.saveResult || null)
    const [refresh, setRefresh] = useState(0)
    const [catalog, setCatalog] = useState({ status: 'loading' })
    const [credential, setCredential] = useState({ status: 'loading' })
    const active = () => alive.current && current()
    const update = value => {
      editorRef.current = value
      if (current()) {
        if (isDirty(value) || value.saveResult?.preparedRef) memory?.set(info.namespace, value)
        else memory?.delete(info.namespace)
      }
      if (alive.current) setEditor(value)
    }
    const edit = (values, key) => {
      const previous = editorRef.current
      const clearToken = previous.token && values.draft && (values.draft.apiKeyEnv.trim() !== previous.draft.apiKeyEnv.trim() ||
        origin(values.draft.baseUrl) !== origin(previous.draft.baseUrl))
      update({ ...previous, ...values, ...(clearToken ? { token: '' } : {}), saveResult: undefined })
      setNotice(clearToken ? 'connectionChanged' : ''); setResult(null)
      if (key) setErrors(previous => ({ ...previous, [key]: undefined }))
    }
    useLayoutEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
    const dirty = isDirty(editor)
    const writable = snapshot.status === 'ready' && snapshot.writable
    const conflict = snapshot.status === 'ready' && snapshot.revision !== editor.revision && dirty && !busy
    const { legacy, switchConnection, prepareKey } = connectionEdits(editor, info, snapshot)
    useEffect(() => {
      if (!dirty && !busy && snapshot.status === 'ready' && snapshot.revision !== editorRef.current.revision) {
        const value = settingsValue(snapshot.value)
        update({ base: value, draft: value, revision: snapshot.revision, token: '' })
        setResult(null)
      }
    }, [snapshot, dirty, busy])
    useEffect(() => host.subscribe(() => setRefresh(n => n + 1)), [host])
    useEffect(() => {
      const refreshVisible = () => { if (document.visibilityState !== 'hidden') setRefresh(n => n + 1) }
      window.addEventListener('focus', refreshVisible)
      document.addEventListener('visibilitychange', refreshVisible)
      return () => { window.removeEventListener('focus', refreshVisible); document.removeEventListener('visibilitychange', refreshVisible) }
    }, [])
    const nativeSummary = info.nativeSummary === true
    useEffect(() => {
      if (nativeSummary) return
      let latest = true
      setCatalog(previous => ({ ...previous, status: previous.value ? 'ready' : 'loading', refreshing: true }))
      host.models().then(value => { if (latest && current()) setCatalog({ status: 'ready', value }) }, () => { if (latest && current()) setCatalog(previous => ({ ...previous, status: 'error', refreshing: false })) })
      return () => { latest = false }
    }, [host, refresh, nativeSummary])
    useEffect(() => {
      let latest = true
      const ref = editor.draft.apiKeyEnv.trim()
      setCredential(previous => previous.ref === ref ? previous : { status: validRef(ref) ? 'loading' : 'error', ref })
      if (validRef(ref)) host.credential(ref).then(value => { if (latest && current()) setCredential({ status: 'ready', ref, ...value }) }, () => { if (latest && current()) setCredential(previous => ({ ...previous, status: 'error', ref })) })
      return () => { latest = false }
    }, [host, editor.draft.apiKeyEnv, refresh])
    const groups = catalog.value?.groups || []
    const available = selection => groups.some(group => group.id === selection?.provider && group.models.some(model => model.id === selection.model))
    const modelName = selection => {
      if (!selection?.provider || !selection?.model) return L.noDefault
      const group = groups.find(group => group.id === selection.provider)
      return `${group?.models.find(model => model.id === selection.model)?.name || selection.model} · ${group?.name || selection.provider}`
    }
    const modeLabel = {
      default: nativeSummary ? L.adoptTask : L.follow, model: L.summaryModel, 'deepseek-api': L.api,
      auxiliary: info.auxiliaryAvailable === true ? L.auxiliary : L.auxiliaryUnavailable,
    }
    const display = (value, field) => field === 'summaryModel' ? (value ? modelName(value) : '—')
      : field === 'summaryMode' ? modeLabel[value] : value || '—'
    const reset = () => {
      const next = form.getSnapshot()
      const value = settingsValue(next.value)
      update({ base: value, draft: value, revision: next.revision, token: '' })
      setErrors({}); setNotice(''); setResult(null); setConfirm(false)
    }
    const rebase = () => {
      const next = form.getSnapshot(), base = settingsValue(next.value), previous = editorRef.current
      const draft = { ...base }
      for (const field of changed(previous.base, previous.draft)) draft[field] = previous.draft[field]
      const connectionChanged = base.baseUrl !== previous.base.baseUrl || base.apiKeyEnv !== previous.base.apiKeyEnv
      update({ ...previous, base, draft, revision: next.revision, ...(connectionChanged ? { token: '' } : {}) })
      setNotice(connectionChanged ? 'connectionChanged' : ''); setErrors({}); setResult(null)
    }
    const check = async () => {
      setBusy('test')
      const status = await api.request('/status')
      if (!active()) return
      const target = status.base_url || editorRef.current.base.baseUrl || info.baseUrl
      setResult(previous => ({ ...previous, target, connection: 'testing' }))
      try {
        const response = await api.request('/connection-check')
        if (active()) setResult(previous => ({ ...previous, target: response.base_url || target, connection: 'connected' }))
      } catch (error) {
        const code = { connection_config: 'connectionConfig', connection_auth: 'connectionAuth', connection_timeout: 'connectionTimeout', scope_changed: 'connectionChanged' }[error.code] || 'connectionFailed'
        if (active()) setResult(previous => ({ ...previous, connection: code }))
      }
    }
    async function save(event) {
      event.preventDefault()
      if (locked.current || !active()) return
      if (!isDirty(editorRef.current)) return testConnection()
      const saved = form.getSnapshot()
      if (saved.status !== 'ready' || !saved.writable) return
      const previous = editorRef.current
      if (saved.revision !== previous.revision) { setNotice('conflict'); return }
      const { refEdited, switchConnection, prepareKey } = connectionEdits(previous, info, saved)
      const next = { ...previous.draft, baseUrl: previous.draft.baseUrl.trim(), apiKeyEnv: previous.draft.apiKeyEnv.trim() }
      const token = previous.token.trim()
      const invalid = {}
      const connectionEdited = next.baseUrl !== previous.base.baseUrl || next.apiKeyEnv !== previous.base.apiKeyEnv || !!token
      if (connectionEdited && !validateConnection(next.baseUrl || (!previous.base.baseUrl ? info.baseUrl : ''), 'VALID_REF')) invalid.baseUrl = 'invalidUrl'
      if (!validRef(next.apiKeyEnv)) invalid.apiKeyEnv = 'invalidRef'
      if (!validToken(token)) invalid.token = 'invalidKey'
      if (switchConnection && !token) invalid.token = 'destinationToken'
      if (token && !prepareKey && credential.status === 'ready' && !credential.writable) invalid.token = 'keyReadOnly'
      if (next.summaryMode === 'model' && changed(previous.base, next).some(field => ['summaryMode', 'summaryModel'].includes(field)) &&
        (!catalog.value || !available(next.summaryModel))) invalid.summaryModel = 'invalidModel'
      if (Object.keys(invalid).length) {
        setErrors(invalid)
        if (invalid.apiKeyEnv) advanced.current.open = true
        requestAnimationFrame(() => section.current?.querySelector(`[data-field="${Object.keys(invalid)[0]}"]`)?.focus())
        return
      }
      // Native credential set has no create-only condition. Give competing
      // switches independent names even when their editors chose the same prefix.
      if (prepareKey) {
        const prefix = refEdited ? next.apiKeyEnv.slice(0, 95) : 'MINIFLUX_API_KEY'
        const suffix = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
        next.apiKeyEnv = prefix + '_' + suffix
      }
      const ops = changed(previous.base, next).map(field => next[field] === null ? { op: 'unset', path: [field] } : { op: 'set', path: [field], value: next[field] })
      // A token-only write still passes through the native revision fence first.
      if (token && !ops.some(op => op.path[0] === 'apiKeyEnv')) ops.push({ op: 'set', path: ['apiKeyEnv'], value: next.apiKeyEnv })
      if (!ops.length) {
        update({ ...previous, draft: next, token: '', saveResult: undefined })
        setErrors({})
        return testConnection()
      }
      locked.current = true; setBusy('save'); setNotice(''); setResult(null); setErrors({})
      const settlement = Promise.withResolvers()
      memory?.begin(info.namespace, settlement.promise)
      let committed = false
      let prepared = false
      try {
        if (prepareKey) {
          if (refEdited && (await host.credential(previous.draft.apiKeyEnv.trim())).configured !== false) {
            if (active()) { advanced.current.open = true; setErrors({ apiKeyEnv: 'usedRef' }) }
            return
          }
          if (!current()) return
          const destination = await host.credential(next.apiKeyEnv)
          if (!current()) return
          if (form.getSnapshot().revision !== previous.revision) { if (alive.current) setNotice('conflict'); return }
          if (next.apiKeyEnv === previous.base.apiKeyEnv || destination.configured !== false || destination.writable !== true) throw new Error()
          await storeCredential(next.apiKeyEnv, token)
          if (!current()) return
          prepared = true
          const outcome = { preparedRef: next.apiKeyEnv }
          update({ ...previous, token: '', saveResult: outcome })
          if (alive.current) setResult(outcome)
        }
        const accepted = await form.mutate(ops, previous.revision)
        if (!current()) return
        if (!accepted) { if (alive.current) setNotice(form.getSnapshot().revision !== previous.revision ? 'conflict' : 'refused'); return }
        committed = true
        const acceptedSnapshot = form.getSnapshot(), value = settingsValue(acceptedSnapshot.value)
        if (!same(value, next)) {
          if (!prepared) update({ ...previous, saveResult: { config: true } })
          if (alive.current) setNotice('conflict')
          return
        }
        if (alive.current) setResult({ config: true, ...(prepared ? { key: 'keySaved' } : {}) })
        update({ ...editorRef.current, draft: value, base: value, revision: acceptedSnapshot.revision, saveResult: undefined })
        if (token && !prepared) {
          if (form.getSnapshot().revision !== acceptedSnapshot.revision) {
            update({ ...editorRef.current, saveResult: { config: true } })
            if (alive.current) setNotice('conflict')
            return
          }
          // Finish the explicitly requested write even if its view was closed,
          // but never dispatch it into a different host connection.
          if (!current()) return
          await storeCredential(next.apiKeyEnv, token)
          if (!current()) return
          update({ ...editorRef.current, token: '' })
          if (alive.current) {
            setCredential({ status: 'ready', ref: next.apiKeyEnv, configured: true, writable: true })
            setResult(previous => ({ ...previous, key: 'keySaved' }))
          }
        }
        // Only writes hold the draft lock. A slow read-only connection test
        // must not prevent reopening the editor after those writes finish.
        memory?.finish(info.namespace, settlement.promise); settlement.resolve()
        if (!active()) return
        await check()
      } catch {
        if (current()) {
          if (!committed) {
            if (prepareKey && !prepared) {
              const outcome = { key: 'destinationUnconfirmed', ref: next.apiKeyEnv }
              update({ ...previous, saveResult: outcome })
              if (alive.current) setResult(outcome)
            } else if (alive.current) setNotice('failed')
          } else {
            const outcome = { config: true, ...(editorRef.current.token ? { key: 'keyFailed' } : { connection: 'connectionFailed' }) }
            update({ ...editorRef.current, saveResult: outcome })
            if (alive.current) setResult(outcome)
          }
        }
      } finally {
        memory?.finish(info.namespace, settlement.promise); settlement.resolve()
        locked.current = false; if (active()) setBusy('')
      }
    }
    async function testConnection() {
      if (locked.current || !active() || isDirty(editorRef.current)) return
      locked.current = true; setBusy('test'); setNotice(''); setResult(null)
      try { await check() }
      catch { if (active()) setResult({ connection: 'connectionFailed' }) }
      finally { locked.current = false; if (active()) setBusy('') }
    }
    const button = (label, onClick, props = {}) => h(P.Button, { type: 'button', variant: 'ghost', disabled: !!busy, onClick, ...props }, label)
    const field = (label, name, control, status) => h('div', { className: 'mf-settings-field' },
      h('div', { className: 'mf-settings-field-heading' }, h('label', { htmlFor: `${prefix}-${name}` }, label), status), control,
      errors[name] && h('p', { id: `${prefix}-${name}-error`, className: 'mf-settings-error', role: 'alert' }, L[errors[name]]))
    const attrs = name => ({ id: `${prefix}-${name}`, 'data-field': name, 'aria-invalid': !!errors[name],
      'aria-describedby': [errors[name] && `${prefix}-${name}-error`, name === 'token' && `${prefix}-${name}-status`].filter(Boolean).join(' ') || undefined })
    const input = (name, props = {}) => field(L[name], name, h(P.Input, { ...attrs(name), className: 'mf-settings-input', value: editor.draft[name], disabled: !!busy || !writable,
      onChange: event => edit({ draft: { ...editorRef.current.draft, [name]: event.target.value } }, name), ...props }))
    const tokenConfigured = !switchConnection && (legacy || credential.status === 'ready' && credential.configured)
    const tokenReadOnly = !switchConnection && !legacy && credential.status === 'ready' && !credential.writable
    const tokenStatus = editor.token ? L.pendingKey : tokenReadOnly ? L.keyReadOnly : tokenConfigured ? L.savedKey : credential.status === 'loading' ? L.checkingKey : credential.status === 'error' ? L.unknownKey : L.missingKey
    const selected = editor.draft.summaryMode === 'model' && editor.draft.summaryModel ? modelKey(editor.draft.summaryModel) : editor.draft.summaryMode
    const selectedMissing = editor.draft.summaryMode === 'model' && !available(editor.draft.summaryModel)
    const selectedUnavailable = selectedMissing && catalog.status === 'ready'
    const { items, size } = React.useMemo(() => {
      const items = [{ id: 'default', text: L.follow, label: L.follow, position: 1 }]
      let size = 1
      for (const group of groups) {
        items.push({ id: `provider:${group.id}`, provider: group.id, disabled: true, text: group.name })
        const names = new Map()
        for (const model of group.models) names.set(model.name, (names.get(model.name) || 0) + 1)
        for (const model of group.models) {
          const id = modelKey({ provider: group.id, model: model.id })
          const text = names.get(model.name) > 1 ? `${model.name} (${model.id})` : model.name
          items.push({ id, text, label: `${text} · ${group.name}`, position: ++size })
        }
      }
      if (selectedMissing) {
        const status = catalog.status === 'loading' ? L.modelLoading : catalog.status === 'error' ? L.modelError : L.unavailable
        const text = `${modelName(editor.draft.summaryModel)} (${status})`
        items.push({ id: selected, text, label: text, disabled: true, position: ++size })
      }
      return { items, size }
    }, [groups, selected, selectedMissing, catalog.status, L])
    const selectedItem = items.find(item => item.id === selected)
    const selectedLabel = selectedMissing ? modelName(editor.draft.summaryModel)
      : selectedItem?.text ?? modeLabel[editor.draft.summaryMode]
    const legacySummary = editor.base.summaryMode === 'model'
      ? modelName(editor.base.summaryModel) : modeLabel[editor.base.summaryMode]
    const migration = nativeSummary && editor.base.summaryMode !== 'default' && h('section', { className: 'mf-settings-field-heading' },
      h('p', null, L.legacySummary, ' ', legacySummary),
      editor.draft.summaryMode === 'default' ? h('p', { role: 'status' }, L.adoptionPending)
        : button(L.adoptTask, () => edit({ draft: { ...editorRef.current.draft, summaryMode: 'default' } }, 'summaryMode'),
          { variant: 'outline', disabled: !!busy || !writable || !info.auxiliaryAvailable }))
    // Keep write receipts for recovery, not as extra progress lines during the check.
    const showReceipts = !busy && result?.connection !== 'connected'
    const resultError = ['keyFailed', 'destinationUnconfirmed'].includes(result?.key) || result?.connection && !['connected', 'testing'].includes(result.connection)
    return h('section', { ref: section, lang, className: 'mf-settings', 'aria-label': L.title, 'data-miniflux-settings': true },
      h('form', { noValidate: true, onSubmit: save, className: 'mf-settings-form' },
        h('div', { className: 'mf-settings-body' },
          !writable && h('p', { role: 'status', className: 'mf-settings-notice' }, L.readOnly),
          (conflict || notice === 'conflict') && h('div', { role: 'alert', className: 'mf-settings-notice' },
            h('p', null, L.conflict),
            h('dl', { className: 'mf-settings-diff' }, changed(editor.base, settingsValue(snapshot.value)).map(name => h(React.Fragment, { key: name },
              h('dt', null, L[name]), h('dd', null, L.latest, ': ', display(settingsValue(snapshot.value)[name], name), h('br'), L.mine, ': ', display(editor.draft[name], name))))),
            button(L.reload, () => setConfirm(true)), button(L.rebase, rebase)),
          notice && notice !== 'conflict' && h('p', { role: ['restored', 'connectionChanged'].includes(notice) ? 'status' : 'alert', className: 'mf-settings-notice' }, L[notice]),
          h('section', { className: 'mf-settings-group', 'aria-label': L.connection },
            input('baseUrl', { type: 'url', placeholder: info.baseUrl || 'https://miniflux.example.org', maxLength: 2048, autoComplete: 'url' }),
            field(L.token, 'token', h(P.Input, { ...attrs('token'), className: 'mf-settings-input', type: 'password', value: editor.token,
              onChange: event => edit({ token: event.target.value }, 'token'), disabled: !!busy || !writable || tokenReadOnly,
              placeholder: tokenConfigured ? L.tokenHelp : L.tokenPlaceholder, autoComplete: 'new-password', spellCheck: false, maxLength: 4096 }),
              h('span', { id: `${prefix}-token-status`, role: 'status', className: 'mf-settings-token-state' }, h(P.Tag, { tone: tokenConfigured ? 'neutral' : 'quiet' }, tokenStatus))),
            legacy && h('p', null, L.legacy),
            h('details', { ref: advanced }, h('summary', null, L.advanced), input('apiKeyEnv', { maxLength: 128, spellCheck: false }),
              prepareKey && h('p', null, L.newRefHelp))),
          nativeSummary && h('p', { role: 'status' }, info.auxiliaryAvailable ? L.primaryHint : L.taskUnavailable),
          nativeSummary ? migration : h('section', { className: 'mf-settings-group', 'aria-label': L.summary },
            field(L.summaryModel, 'summaryModel', h(ModelPicker, { ...attrs('summaryModel'), items, size, value: selected, label: selectedLabel,
              field: L.summaryModel, 'aria-label': `${L.summaryModel}: ${selectedItem?.label ?? selectedLabel}`, disabled: !!busy || !writable,
              onChange: value => {
                const specific = value.startsWith('[') ? JSON.parse(value) : null
                edit({ draft: { ...editorRef.current.draft, summaryMode: specific ? 'model' : value,
                  summaryModel: specific ? { provider: specific[0], model: specific[1] } : editorRef.current.draft.summaryModel } }, 'summaryModel')
              } }),
              button(L.modelRefresh, () => setRefresh(n => n + 1), { size: 'sm', className: 'mf-settings-refresh', disabled: !!busy || catalog.status === 'loading' || catalog.refreshing })),
            catalog.status !== 'ready' ? h('p', { role: 'status' }, catalog.status === 'loading' ? L.modelLoading : catalog.value ? L.modelRefreshError : L.modelError)
              : editor.draft.summaryMode === 'default' ? h('p', { 'data-summary-default-model': true }, L.current, ': ', modelName(catalog.value.default), !available(catalog.value.default) && ` (${L.unavailable})`)
                : editor.draft.summaryMode === 'model' && h('p', { role: 'status', className: selectedUnavailable ? 'mf-settings-error' : undefined },
                  selectedUnavailable ? L.modelUnavailable : `${L.selectedModel}: ${modelName(editor.draft.summaryModel)}`),
            catalog.status === 'ready' && !groups.length && h('p', null, L.modelEmpty),
            catalog.value?.failures?.length > 0 && h('p', { role: 'status' }, L.modelFailures, ' ', catalog.value.failures.map(group => group.name).join(', ')))),
        h('footer', { className: 'mf-settings-actions' },
          h('div', { className: 'mf-settings-action-buttons',
            'data-result-size': `${L.connected}\n${origin(editor.draft.baseUrl || info.baseUrl)}` },
            h('div', { role: resultError ? 'alert' : 'status', className: `mf-settings-result${resultError ? ' mf-settings-error' : ''}`, 'data-connection-result': result?.connection },
              result ? h(React.Fragment, null,
                showReceipts && result.preparedRef && h('p', null, L.preparedRef, ' ', result.preparedRef),
                showReceipts && result.config && h('p', null, '✓ ', L.configSaved),
                showReceipts && result.key && h('p', null, result.key === 'keySaved' ? '✓ ' : '⚠ ', L[result.key], result.ref && ' ' + result.ref),
                result.connection && h('p', null,
                  result.connection === 'connected' && h('span', { className: 'mf-settings-check', 'aria-hidden': true },
                    P.IconCheckOutlineRegular ? h(P.IconCheckOutlineRegular, { size: 12 }) : '✓'),
                  L[result.connection], result.target && h('span', { className: 'mf-settings-target' }, result.target)))
                : dirty && h('span', { className: 'mf-settings-dirty' }, L.dirty)),
            dirty && button(L.discard, () => setConfirm(true), { className: 'mf-settings-discard' }),
            h(P.Button, { type: 'submit', variant: 'primary', className: 'mf-settings-save', disabled: !!busy || dirty && !writable || conflict }, busy === 'save' ? L.saving : busy === 'test' ? L.testing : L.save)))),
      h(P.Modal, { open: confirm, onClose: () => setConfirm(false), title: L.discardTitle, closeLabel: L.close,
        description: L.discardHelp, className: 'mf-settings-confirm',
        footer: h(React.Fragment, null, button(L.keepEditing, () => setConfirm(false), { variant: 'outline' }), button(L.discard, reset, { variant: 'primary' })) }))
  }
  function Ready({ info, forms, ...props }) {
    const form = forms.get(info.namespace)
    const snapshot = useSyncExternalStore(fn => form.subscribe(fn), () => form.getSnapshot())
    // A reopened editor waits for its previous write to settle before accepting
    // new input. Otherwise that old completion could erase the newly typed draft.
    const [pending, setPending] = useState(() => props.memory?.pending(info.namespace))
    useEffect(() => {
      let active = true
      pending?.then(() => { if (active) setPending(undefined) })
      return () => { active = false }
    }, [pending])
    if (snapshot.status === 'loading' || pending) return h('div', { className: 'mf-settings' }, h('p', { role: 'status' }, pending ? props.labels.saving : props.labels.loading))
    return h(Editor, { ...props, info, form })
  }
  return function SettingsPage({ api, forms, host, storeCredential, current = () => true, memory, locale = 'en' }) {
    const lang = locale.startsWith('zh') ? 'zh' : 'en'
    const L = settingsCopy[lang]
    const [state, setState] = useState({})
    const [version, setVersion] = useState(0)
    useEffect(() => {
      let active = true
      setState({})
      api.request('/configuration').then(info => { if (active && current()) setState({ api, info }) }, () => { if (active && current()) setState({ api, error: true }) })
      return () => { active = false }
    }, [api, version])
    if (state.api !== api || !current() || !state.info) return h('div', { className: 'mf-settings', role: state.error ? 'alert' : 'status' },
      h('p', null, state.error ? L.loadError : L.loading),
      state.error && h(P.Button, { variant: 'outline', onClick: () => setVersion(n => n + 1) }, L.retry))
    return h(Ready, { info: state.info, forms, api, host, storeCredential, current, memory, labels: L, lang })
  }
}
