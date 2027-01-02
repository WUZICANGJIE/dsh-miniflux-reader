const ROOT = 'api/miniflux-reader'
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
let utf8Decoder
const ROUTES = Object.assign(Object.create(null), {
  '/status': ['status', 'GET'], '/categories': ['categories', 'GET'], '/feeds': ['feeds', 'GET'],
  '/configuration': ['configuration', 'GET'], '/connection-check': ['connection-check', 'GET'],
  '/entries': ['entries', 'GET'], '/entries/status': ['status-write', 'PUT'],
  '/entries/mark-all-read': ['mark-all-read', 'PUT'], '/summary': ['summary', 'POST']
})
const ARTICLE_ROUTE_RE = /^\/entries\/([1-9]\d*)(\/starred)?$/

export function routeFor(path, method = 'GET') {
  const source = new URL(path, 'https://reader.invalid')
  let route = ROUTES[source.pathname]
  if (!route) {
    const article = ARTICLE_ROUTE_RE.exec(source.pathname)
    if (article) {
      route = [article[2] ? 'starred' : 'entry', article[2] ? 'PUT' : 'GET']
      source.searchParams.set('id', article[1])
    }
  }
  if (source.origin !== 'https://reader.invalid' || !route || route[1] !== method) throw new Error('Unsupported reader request.')
  return `${ROOT}/${route[0]}${source.search}`
}

export function createAdapter({ current = () => true, fetchImpl = fetch, scope = '', notify, onScopeChange } = {}) {
  let accountScope
  return {
    scope,
    async request(path, { method = 'GET', body, timeoutMs = 25000 } = {}) {
      if (!current()) throw new Error('The reader connection changed.')
      if (path === '/reset' && method === 'POST') return {}
      const url = routeFor(path, method)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const headers = { Accept: 'application/json' }
        // Only a reader adapter is bound to an article account. Settings must also open before setup.
        const requestedScope = path === '/configuration' ? scope : path === '/summary' && scope ? scope : accountScope
        if (requestedScope && path !== '/status') headers['X-Miniflux-Scope'] = requestedScope
        if (body !== undefined) headers['Content-Type'] = 'application/json'
        const response = await fetchImpl(url, {
          method: method === 'PUT' ? 'POST' : method, credentials: 'same-origin', redirect: 'error', headers,
          body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal
        })
        const chunks = []
        let total = 0
        if (response.body) {
          const reader = response.body.getReader()
          try {
            for (;;) {
              const { value, done } = await reader.read()
              if (done) break
              total += value.byteLength
              if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('Reader response is too large.') }
              chunks.push(value)
            }
          } finally { reader.releaseLock() }
        }
        let bytes
        if (chunks.length === 1) bytes = chunks[0]
        else {
          bytes = new Uint8Array(total)
          let offset = 0
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
        }
        let data
        try { data = JSON.parse((utf8Decoder ||= new TextDecoder()).decode(bytes)) } catch { throw new Error('The reader returned an invalid response.') }
        if (!current()) throw new Error('The reader connection changed.')
        if (path === '/status' && data.configured === false) data.account_scope = 'unconfigured'
        if (data.account_scope && data.account_scope !== accountScope) {
          const previous = accountScope
          accountScope = data.account_scope
          onScopeChange?.(accountScope)
          if (previous && path !== '/status' && !(path === '/summary' && !response.ok)) throw Object.assign(new Error('The Miniflux account changed.'), { code: 'scope_changed', detail: 'Nothing was changed. The Miniflux account changed.', body: { detail: 'Nothing was changed. The Miniflux account changed.' } })
        }
        if (!response.ok) {
          const error = new Error(data.detail || data.error || 'Reader request failed.')
          Object.assign(error, data, { status: response.status, body: data })
          throw error
        }
        if (path === '/status' && data.account_scope) accountScope = data.account_scope
        return data
      } finally { clearTimeout(timer) }
    },
    readPreference(key, fallback) {
      try { const value = localStorage.getItem(`miniflux-reader:${scope}:${key}`); return value === null ? fallback : JSON.parse(value) } catch { return fallback }
    },
    writePreference(key, value) {
      try { localStorage.setItem(`miniflux-reader:${scope}:${key}`, JSON.stringify(value)) } catch {}
    },
    openExternal(value) {
      const url = new URL(value)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid article URL.')
      window.open(url.href, '_blank', 'noopener,noreferrer')
    },
    async copyToClipboard(text) {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.')
      await navigator.clipboard.writeText(String(text))
      return true
    },
    notify
  }
}
