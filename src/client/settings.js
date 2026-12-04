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
  function ModelPicker({ items, value, label, disabled, onChange, ...attrs }) {
    const [open, setOpen] = useState(false)
    const [side, setSide] = useState('bottom')
    const anchor = useRef(null)
    useEffect(() => { if (disabled) setOpen(false) }, [disabled])
    useLayoutEffect(() => {
      if (!open) return
      const place = () => {
        const rect = anchor.current?.getBoundingClientRect()
        if (!rect) return
        const below = window.innerHeight - rect.bottom - 16
        const height = Math.min(360, items.reduce((sum, item) => sum + (item.type === 'label' ? 27 : 34), 8))
        setSide(below < height && rect.top > below ? 'top' : 'bottom')
      }
      place()
      window.addEventListener('resize', place)
      return () => window.removeEventListener('resize', place)
    }, [open, items])
    return h(P.Menu, { open, side, portal: true, autoFocus: true, minWidthFromAnchor: true,
      className: 'mf-settings-model-picker', listClassName: 'mf-settings-model-menu', selectedId: value, items,
      onClose: () => setOpen(false), onSelect: next => { setOpen(false); onChange(next) },
      anchor: h(P.Button, { ...attrs, ref: anchor, type: 'button', variant: 'outline', className: 'mf-settings-model-trigger',
        value, disabled, 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setOpen(previous => !previous),
        onKeyDown: event => {
          if (!event.isComposing && !open && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setOpen(true) }
        } }, h('span', { className: 'mf-settings-model-value', title: label }, label),
        P.IconChevronDownOutlineRegular && h(P.IconChevronDownOutlineRegular, { size: 16, 'aria-hidden': true })) })
  }
  function Editor({ info, form, api, host, storeCredential, current, memory, labels: L, onBack, standalone }) {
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
    const [confirm, setConfirm] = useState('')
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
    useEffect(() => {
      let latest = true
      setCatalog(previous => ({ ...previous, status: previous.value ? 'ready' : 'loading', refreshing: true }))
      host.models().then(value => { if (latest && current()) setCatalog({ status: 'ready', value }) }, () => { if (latest && current()) setCatalog(previous => ({ ...previous, status: 'error', refreshing: false })) })
      return () => { latest = false }
    }, [host, refresh])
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
    const display = (value, field) => field === 'summaryModel' ? (value ? modelName(value) : '—')
      : field === 'summaryMode' ? value === 'default' ? L.follow : value === 'deepseek-api' ? L.api : L.summaryModel : value || '—'
    const reset = () => {
      const next = form.getSnapshot()
      const value = settingsValue(next.value)
      update({ base: value, draft: value, revision: next.revision, token: '' })
      setErrors({}); setNotice(''); setResult(null); setConfirm('')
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
    const choice = (id, text, disabled = false) => ({ id, disabled, label: h('span', { 'data-model-choice': id, title: text }, text) })
    const modelItems = [choice('default', L.follow), ...groups.flatMap(group => [
      { type: 'label', id: `provider:${group.id}`, text: h('span', { 'data-model-provider': group.id, title: group.name }, group.name) },
      ...group.models.map(model => choice(modelKey({ provider: group.id, model: model.id }), model.name)),
    ])]
    const selectedLabel = selected === 'default' ? L.follow : selected === 'deepseek-api' ? L.api
      : groups.find(group => group.id === editor.draft.summaryModel?.provider)?.models.find(model => model.id === editor.draft.summaryModel?.model)?.name || modelName(editor.draft.summaryModel)
    if (selectedMissing) modelItems.push(choice(selected, `${selectedLabel} (${catalog.status === 'loading' ? L.modelLoading : catalog.status === 'error' ? L.modelError : L.unavailable})`, true))
    const resultError = ['keyFailed', 'destinationUnconfirmed'].includes(result?.key) || result?.connection && !['connected', 'testing'].includes(result.connection)
    return h('section', { ref: section, className: `mf-settings${standalone ? ' mf-settings-page' : ''}`, 'data-miniflux-settings': true },
      h('header', { className: 'mf-settings-heading' },
        onBack && button(h(React.Fragment, null, P.IconChevronLeftOutlineRegular && h(P.IconChevronLeftOutlineRegular, { size: 20, 'aria-hidden': true }), h('span', { className: 'mf-settings-sr-only' }, L.back)),
          () => dirty ? setConfirm('back') : onBack(), { className: 'mf-settings-back', title: L.back }),
        h(standalone ? 'h1' : 'h2', null, L.title)),
      h('form', { noValidate: true, onSubmit: save, className: 'mf-settings-form' },
        h('div', { className: 'mf-settings-body' },
          !writable && h('p', { role: 'status', className: 'mf-settings-notice' }, L.readOnly),
          (conflict || notice === 'conflict') && h('div', { role: 'alert', className: 'mf-settings-notice' },
            h('p', null, L.conflict),
            h('dl', { className: 'mf-settings-diff' }, changed(editor.base, settingsValue(snapshot.value)).map(name => h(React.Fragment, { key: name },
              h('dt', null, L[name]), h('dd', null, L.latest, ': ', display(settingsValue(snapshot.value)[name], name), h('br'), L.mine, ': ', display(editor.draft[name], name))))),
            button(L.reload, () => setConfirm('reload')), button(L.rebase, rebase)),
          notice && notice !== 'conflict' && h('p', { role: ['restored', 'connectionChanged'].includes(notice) ? 'status' : 'alert', className: 'mf-settings-notice' }, L[notice]),
          h('section', { className: 'mf-settings-group', 'aria-labelledby': `${prefix}-connection` }, h('h3', { id: `${prefix}-connection` }, L.connection),
            h('div', { className: 'mf-settings-fields' },
              input('baseUrl', { type: 'url', placeholder: info.baseUrl || 'https://miniflux.example.org', maxLength: 2048, autoComplete: 'url' }),
              field(L.token, 'token', h(P.Input, { ...attrs('token'), className: 'mf-settings-input', type: 'password', value: editor.token,
                onChange: event => edit({ token: event.target.value }, 'token'), disabled: !!busy || !writable || tokenReadOnly,
                placeholder: tokenConfigured ? L.tokenHelp : L.tokenPlaceholder, autoComplete: 'new-password', spellCheck: false, maxLength: 4096 }),
                h('span', { id: `${prefix}-token-status`, role: 'status', className: 'mf-settings-token-state' }, h(P.Tag, { tone: tokenConfigured ? 'neutral' : 'quiet' }, tokenStatus))),
              legacy && h('p', null, L.legacy),
              h('details', { ref: advanced }, h('summary', null, L.advanced), input('apiKeyEnv', { maxLength: 128, spellCheck: false }),
                prepareKey && h('p', null, L.newRefHelp)))),
          h('section', { className: 'mf-settings-group', 'aria-labelledby': `${prefix}-summary` }, h('h3', { id: `${prefix}-summary` }, L.summary),
            h('div', { className: 'mf-settings-fields' },
              field(L.summaryModel, 'summaryModel', h(ModelPicker, { ...attrs('summaryModel'), items: modelItems, value: selected, label: selectedLabel, disabled: !!busy || !writable,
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
              catalog.value?.failures?.length > 0 && h('p', { role: 'status' }, L.modelFailures, ' ', catalog.value.failures.map(group => group.name).join(', '))))),
        h('footer', { className: 'mf-settings-actions' },
          h('div', { className: 'mf-settings-action-buttons' },
            h(P.Button, { type: 'submit', variant: 'primary', className: 'mf-settings-save', disabled: !!busy || dirty && !writable || conflict }, busy === 'save' ? L.saving : busy === 'test' ? L.testing : L.save),
            h('div', { role: resultError ? 'alert' : 'status', className: `mf-settings-result${resultError ? ' mf-settings-error' : ''}`, 'data-connection-result': result?.connection },
              result ? h(React.Fragment, null,
                result.preparedRef && h('p', null, L.preparedRef, ' ', result.preparedRef),
                result.connection !== 'connected' && result.config && h('p', null, '✓ ', L.configSaved),
                result.connection !== 'connected' && result.key && h('p', null, result.key === 'keySaved' ? '✓ ' : '⚠ ', L[result.key], result.ref && ' ' + result.ref),
                result.connection && h('p', null, result.connection === 'connected' ? '✓ ' : '', L[result.connection], result.target && h('span', { className: 'mf-settings-target' }, result.target)))
                : dirty && h('span', { className: 'mf-settings-dirty' }, L.dirty)),
            dirty && button(L.discard, () => setConfirm('discard'), { className: 'mf-settings-discard' })))),
      h(P.Modal, { open: !!confirm, onClose: () => setConfirm(''), title: L.discardTitle, closeLabel: L.close,
        description: L.discardHelp, className: 'mf-settings-confirm',
        footer: h(React.Fragment, null, button(L.keepEditing, () => setConfirm(''), { variant: 'outline' }), button(L.discard, () => { const goBack = confirm === 'back'; reset(); if (goBack) onBack() }, { variant: 'primary' })) }))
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
    if (snapshot.status === 'loading' || pending) return h('div', { className: 'mf-settings' }, h('p', { role: 'status' }, pending ? props.labels.saving : props.labels.loading),
      props.onBack && h(P.Button, { onClick: props.onBack }, props.labels.back))
    return h(Editor, { ...props, info, form })
  }
  return function SettingsPage({ api, forms, host, storeCredential, current = () => true, memory, locale = 'en', onBack, standalone = false }) {
    const L = settingsCopy[locale.startsWith('zh') ? 'zh' : 'en']
    const [state, setState] = useState({})
    const [version, setVersion] = useState(0)
    useEffect(() => {
      let active = true
      setState({})
      api.request('/configuration').then(info => { if (active && current()) setState({ api, info }) }, () => { if (active && current()) setState({ api, error: true }) })
      return () => { active = false }
    }, [api, version])
    if (state.api !== api || !current() || !state.info) return h('div', { className: 'mf-settings mf-settings-page', role: state.error ? 'alert' : 'status' },
      h('p', null, state.error ? L.loadError : L.loading),
      state.error && h(P.Button, { variant: 'outline', onClick: () => setVersion(n => n + 1) }, L.retry),
      onBack && h(P.Button, { variant: 'ghost', onClick: onBack }, L.back))
    return h(Ready, { info: state.info, forms, api, host, storeCredential, current, memory, labels: L, onBack, standalone })
  }
}
