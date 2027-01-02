import { settingsCopy } from './settings-copy.js'

export function validateConnection(baseUrl, ref) {
  try {
    const url = new URL(baseUrl)
    if (/[\s\\]/.test(baseUrl) || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return false
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return false
  } catch { return false }
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)
}

const fields = ['baseUrl', 'apiKeyEnv', 'discussionWorkspaceId', 'summaryMode', 'summaryModel']
const sameField = (a, b) => a === b || Boolean(a && b && typeof a === 'object' && typeof b === 'object' && a.provider === b.provider && a.model === b.model)
const sameSettings = (a, b) => fields.every(field => sameField(a[field], b[field]))
const changed = (a, b) => fields.filter(field => !sameField(a[field], b[field]))
export function settingsValue(value = {}) {
  return { baseUrl: value.baseUrl || '', apiKeyEnv: value.apiKeyEnv ?? 'MINIFLUX_API_KEY',
    discussionWorkspaceId: value.discussionWorkspaceId ?? '',
    summaryMode: value.summaryMode || 'default', summaryModel: value.summaryModel ? { provider: value.summaryModel.provider, model: value.summaryModel.model } : null }
}
const isDirty = editor => !!editor.token || !sameSettings(editor.base, editor.draft)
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

const workspacesReady = list => list.phase === 'ready' && list.state === 'idle'

function workspaceOptions(items, L) {
  // Match DSH's workspaceDisplayTitle without adding a synthetic default row.
  const options = [{ id: '', label: L.recentWorkspace }, ...items.map(row => ({
    id: row.workspaceId, path: row.path,
    label: row.title === 'default-workspace' ? L.defaultWorkspace : row.title,
  }))]
  // Different DSH workspaces can share both a name and a directory.
  for (const suffix of ['path', 'id']) {
    const seen = new Set(), duplicates = new Set()
    for (const { label } of options) {
      if (seen.has(label)) duplicates.add(label)
      seen.add(label)
    }
    for (const option of options) {
      if (option.id && duplicates.has(option.label)) option.label += ` · ${option[suffix]}`
    }
  }
  return options
}

export function createSettingsPage(React, P) {
  const h = React.createElement
  const { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useId } = React
  function WorkspaceMenu({ options, status, labels: L, value, onChange, disabled, ...attrs }) {
    const [open, setOpen] = useState(false)
    useLayoutEffect(() => { if (disabled) setOpen(false) }, [disabled])
    const trigger = useRef(null)
    const selected = options.find(option => option.id === value)
    const label = status || selected?.label || L.workspaceUnavailable
    const close = () => setOpen(false)
    const group = useRef(null)
    const lostFocus = useRef(false)
    const previousOptions = useRef(options)
    const rowRef = React.useCallback(node => () => {
      if (node === document.activeElement) lostFocus.current = true
    }, [])
    useLayoutEffect(() => {
      const menu = group.current
      if (menu && (document.activeElement === trigger.current || lostFocus.current && document.activeElement === document.body)) {
        const row = menu.querySelector('[aria-checked=true]') || menu.firstElementChild
        row.focus()
      } else if (menu?.contains(document.activeElement)) {
        const index = Array.prototype.indexOf.call(menu.children, document.activeElement)
        if (previousOptions.current[index]?.id !== options[index]?.id) {
          document.activeElement.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
        }
      }
      previousOptions.current = options
      lostFocus.current = false
    }, [open, options])
    const returnFocus = () => {
      close()
      trigger.current?.focus({ preventScroll: true })
    }
    // DSH's ordinary menu rows commit on Tab. This field only commits on activation.
    const navigate = event => {
      const { key, target, currentTarget } = event
      if (key === 'Tab' || key === 'Escape') {
        event.stopPropagation()
        if (key === 'Escape') event.preventDefault()
        returnFocus()
        return
      }
      const { firstElementChild: first, lastElementChild: last } = currentTarget
      const next = key === 'Home' ? first : key === 'End' ? last
        : key === 'ArrowDown' ? target.nextElementSibling || first : key === 'ArrowUp' ? target.previousElementSibling || last : null
      if (next) { event.preventDefault(); next.focus() }
    }
    const choose = id => {
      returnFocus()
      if (id !== value) onChange(id)
    }
    const anchor = h(P.Button, { ...attrs, ref: trigger, type: 'button', variant: 'outline', disabled,
      className: 'mf-settings-input mf-workspace-trigger', 'aria-label': `${L.discussionWorkspaceId}: ${label}`,
      'aria-haspopup': 'menu', 'aria-expanded': open, onClick: event => { event.currentTarget.focus(); setOpen(!open) } },
      h('span', null, label), P.IconChevronDownOutlineRegular && h(P.IconChevronDownOutlineRegular, { size: 16, 'aria-hidden': true }))
    const menu = h(P.Menu, { anchor, open, onClose: close, portal: true, minWidthFromAnchor: true, maxVisibleRows: 8,
      autoFocus: false, listClassName: 'mf-workspace-menu' },
      h('div', { ref: group, role: 'group', 'aria-label': L.discussionWorkspaceId, onKeyDown: navigate }, options.map(({ id, label }) =>
        h(P.Button, { key: id, ref: rowRef, type: 'button', role: 'menuitemradio', 'aria-checked': id === value, tabIndex: -1,
          onClick: () => choose(id) }, h('span', null, label),
          id === value && P.IconCheckOutlineRegular && h(P.IconCheckOutlineRegular, { size: 16, 'aria-hidden': true })))))
    return h(React.Fragment, null, menu, !status && !selected && h('p', { className: 'mf-settings-error', role: 'alert' }, L.reselectWorkspace))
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
      const ref = editor.draft.apiKeyEnv.trim()
      setCredential(previous => previous.ref === ref ? previous : { status: validRef(ref) ? 'loading' : 'error', ref })
      if (validRef(ref)) host.credential(ref).then(value => { if (latest && current()) setCredential({ status: 'ready', ref, ...value }) }, () => { if (latest && current()) setCredential(previous => ({ ...previous, status: 'error', ref })) })
      return () => { latest = false }
    }, [host, editor.draft.apiKeyEnv, refresh])
    const modelName = selection => selection?.provider && selection?.model
      ? `${selection.model} · ${selection.provider}` : L.noDefault
    const auxiliaryAvailable = info.auxiliaryAvailable === true
    const modeLabel = {
      default: L.adoptTask, model: L.summaryModel, 'deepseek-api': L.api,
      auxiliary: auxiliaryAvailable ? L.auxiliary : L.auxiliaryUnavailable,
    }
    const list = useSyncExternalStore(fn => host.workspaces.subscribe(fn), () => host.workspaces.getSnapshot())
    const options = React.useMemo(() => workspaceOptions(list.items, L), [list.items, L])
    const workspaceStatus = snapshot.status !== 'ready' || !snapshot.value ? L.loadError
      : workspacesReady(list) ? '' : list.state === 'error' ? L.workspaceError : L.workspaceLoading
    const display = (value, field) => field === 'summaryModel' ? (value ? modelName(value) : '—')
      : field === 'discussionWorkspaceId' ? options.find(option => option.id === value)?.label || L.workspaceUnavailable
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
      if (next.discussionWorkspaceId && next.discussionWorkspaceId !== previous.base.discussionWorkspaceId) {
        const list = host.workspaces.getSnapshot()
        if (!workspacesReady(list) || !list.items.some(row => row.workspaceId === next.discussionWorkspaceId)) {
          section.current?.querySelector('[data-field="discussionWorkspaceId"]')?.focus()
          return
        }
      }
      const token = previous.token.trim()
      const invalid = {}
      const connectionEdited = next.baseUrl !== previous.base.baseUrl || next.apiKeyEnv !== previous.base.apiKeyEnv || !!token
      if (connectionEdited && !validateConnection(next.baseUrl || (!previous.base.baseUrl ? info.baseUrl : ''), 'VALID_REF')) invalid.baseUrl = 'invalidUrl'
      if (!validRef(next.apiKeyEnv)) invalid.apiKeyEnv = 'invalidRef'
      if (!validToken(token)) invalid.token = 'invalidKey'
      if (switchConnection && !token) invalid.token = 'destinationToken'
      if (token && !prepareKey && credential.status === 'ready' && !credential.writable) invalid.token = 'keyReadOnly'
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
        if (!sameSettings(value, next)) {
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
    const legacySummary = editor.base.summaryMode === 'model'
      ? modelName(editor.base.summaryModel) : modeLabel[editor.base.summaryMode]
    const migration = editor.base.summaryMode !== 'default' && h('section', { className: 'mf-settings-field-heading' },
      h('p', null, L.legacySummary, ' ', legacySummary),
      editor.draft.summaryMode === 'default' ? h('p', { role: 'status' }, L.adoptionPending)
        : button(L.adoptTask, () => edit({ draft: { ...editorRef.current.draft, summaryMode: 'default' } }, 'summaryMode'),
          { variant: 'outline', disabled: !!busy || !writable || !auxiliaryAvailable }))
    // Keep write receipts for recovery, not as extra progress lines during the check.
    const showReceipts = !busy && result?.connection !== 'connected'
    const resultError = ['keyFailed', 'destinationUnconfirmed'].includes(result?.key) || result?.connection && !['connected', 'testing'].includes(result.connection)
    const remoteConflict = conflict || notice === 'conflict' ? settingsValue(snapshot.value) : null
    return h('section', { ref: section, lang, className: 'mf-settings', 'aria-label': L.title, 'data-miniflux-settings': true },
      h('form', { noValidate: true, onSubmit: save, className: 'mf-settings-form' },
        h('div', { className: 'mf-settings-body' },
          !writable && h('p', { role: 'status', className: 'mf-settings-notice' }, L.readOnly),
          remoteConflict && h('div', { role: 'alert', className: 'mf-settings-notice' },
            h('p', null, L.conflict),
            h('dl', { className: 'mf-settings-diff' }, changed(editor.base, remoteConflict).map(name => h(React.Fragment, { key: name },
              h('dt', null, L[name]), h('dd', null, L.latest, ': ', display(remoteConflict[name], name), h('br'), L.mine, ': ', display(editor.draft[name], name))))),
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
          field(L.discussionWorkspaceId, 'discussionWorkspaceId', h(WorkspaceMenu, {
            ...attrs('discussionWorkspaceId'), options, status: workspaceStatus, labels: L, value: editor.draft.discussionWorkspaceId,
            disabled: !!busy || !writable || !!workspaceStatus,
            onChange: discussionWorkspaceId => edit({ draft: { ...editorRef.current.draft, discussionWorkspaceId } }, 'discussionWorkspaceId'),
          })),
          h('p', { role: 'status' }, auxiliaryAvailable ? L.primaryHint : L.taskUnavailable),
          migration),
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
