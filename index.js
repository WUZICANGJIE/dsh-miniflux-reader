import { createMinifluxService, isAbortError, parseRequestJSON, ReaderError, warnFailure } from './src/server/service.js'
import z from '@deepseek-ai/schemastery'

// Keep the two Loader entries independent during concurrent hot activation.
// DSH 0.4 supplies this public module from its own profile (absent in standalone unit tests).
const api = await import('@deepseek-ai/dsh-auxiliary-model').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.message.includes("'@deepseek-ai/dsh-auxiliary-model'")) throw error
})

export const name = 'miniflux-reader'
export const inject = ['connection', 'credentials']
export const Config = z.object({
  baseUrl: z.string().default('').volatile(),
  apiKeyEnv: z.string().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).role('credential-ref').volatile(),
  apiKeyFile: z.string(),
  scopeId: z.string().default('default'),
  discussionWorkspaceId: z.string().default('').volatile(),
  summaryMode: z.union(['default', 'auxiliary', 'model', 'deepseek-api']).default('default').volatile(),
  summaryModel: z.union([z.const(null), z.object({
    provider: z.string().pattern(/^[^\s\x00-\x1f\x7f]{1,512}$/).required(),
    model: z.string().pattern(/^[^\x00-\x1f\x7f]{1,512}$/).required(),
  })]).default(null).volatile(),
})
const MAX_BODY = 4096
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true })
const JSON_CT_RE = /^application\/json(?:\s*;|$)/i
const JSON_HEADERS = Object.freeze({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })

// Writes can return a failed verification or an uncertain PUT even on HTTP 200.
function warnWrite(purpose, result) {
  if (result.uncertain) warnFailure(purpose, 'write', 'uncertain')
  else if (result.outcome === 'unknown') warnFailure(purpose, 'readback', 'unknown')
  else if (result.outcome === 'mismatch') warnFailure(purpose, 'readback', 'mismatch')
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS })
}

async function readBody(request, limit = MAX_BODY) {
  const reader = request.body?.getReader()
  if (!reader) return {}
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) { await reader.cancel(); throw Object.assign(new Error('Request body is too large.'), { status: 413 }) }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  let bytes
  if (chunks.length === 1) bytes = chunks[0]
  else {
    bytes = new Uint8Array(size)
    let cursor = 0
    for (const chunk of chunks) { bytes.set(chunk, cursor); cursor += chunk.byteLength }
  }
  return parseRequestJSON(UTF8_FATAL.decode(bytes), limit)
}

/** Exact routes inherit DSH's browser authentication, Host/Origin fence and owner admission. */
export function makeRoutes(service) {
  const definitions = [
    ['status', 'GET', () => service.status()],
    ['configuration', 'GET', () => service.configuration()],
    ['connection-check', 'GET', ({ options }) => service.checkConnection(options)],
    ['categories', 'GET', ({ options }) => service.categories(options)],
    ['feeds', 'GET', ({ options }) => service.feeds(options)],
    ['entries', 'GET', ({ query, options }) => service.entries(query, options)],
    ['entry', 'GET', ({ query, options }) => service.entry(query.id, options)],
    ['status-write', 'POST', ({ body, options }) => service.setStatus(body, options)],
    ['starred', 'POST', ({ query, body, options }) => service.setStarred(query.id, body, options)],
    ['mark-all-read', 'POST', ({ body, options }) => service.markAllRead(body, options)],
    ['summary', 'POST', ({ body, options }) => service.summary(body, options)]
  ]
  return definitions.map(([suffix, method, handler]) => ({
    path: `/api/miniflux-reader/${suffix}`, methods: [method], requestBody: method === 'GET' ? 'buffered' : 'streaming',
    async fetch(request) {
      try {
        if (method === 'POST' && !JSON_CT_RE.test(request.headers.get('content-type') || '')) {
          return json({ detail: 'Nothing was changed. Content-Type must be application/json.', outcome: 'not_applied' }, 415)
        }
        const query = request.url.indexOf('?') === -1 ? {} : Object.fromEntries(new URL(request.url).searchParams)
        const body = method === 'POST' ? await readBody(request, suffix === 'summary' ? 64 * 1024 : MAX_BODY) : undefined
        const options = { signal: request.signal, accountScope: request.headers.get('x-miniflux-scope') }
        // Summary owns admission, dispatch and result checks across model preparation.
        if (suffix === 'summary') return json(await handler({ body, options }))
        if (suffix === 'configuration' && options.accountScope !== null) return json(await service.discussionWorkspace(options))
        const status = await service.status(options)
        if (options.accountScope && status.account_scope && options.accountScope !== status.account_scope) {
          return json({ detail: 'Nothing was changed. The Miniflux account changed.', code: 'scope_changed', account_scope: status.account_scope }, 409)
        }
        const result = suffix === 'status' ? status : await handler({ query, body, options })
        if (suffix !== 'status') {
          const after = await service.status(options)
          if (status.account_scope !== after.account_scope) return json({ detail: 'The Miniflux account changed.', code: 'scope_changed', account_scope: after.account_scope || 'unconfigured' }, 409)
        }
        if (method === 'POST' && !request.signal.aborted && !service.disposed) warnWrite(suffix, result)
        return json(result)
      } catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502
        // Summary owns provider diagnostics before errors are translated for the client.
        const handled = suffix === 'summary' && error instanceof ReaderError
        const cancelled = request.signal.aborted || service.disposed || isAbortError(error)
        if (!cancelled && !handled) {
          if (method === 'POST' && (error.uncertain === true || error.outcome === 'unknown')) {
            warnWrite(suffix, error)
          } else if (status >= 500 || (suffix === 'connection-check' && error.code === 'connection_failed')) {
            const auth = error.code === 'connection_auth' || error.code === 'upstream_auth'
            warnFailure(suffix, 'request', status === 504 ? 'timeout' : auth ? 'auth' : 'failed')
          }
        }
        return json({ detail: status === 502 && !error.detail ? 'The reader service could not complete this request.' : (error.detail || error.message), ...(error.outcome ? { outcome: error.outcome } : {}), ...(typeof error.uncertain === 'boolean' ? { uncertain: error.uncertain } : {}), ...(error.code ? { code: error.code } : {}), ...(error.account_scope ? { account_scope: error.account_scope } : {}) }, status)
      }
    }
  }))
}

// A binding with no active registration must stop: resolve() alone would silently use the primary model.
export function bindSummarySlot(ctx, mode, AuxiliaryModel = api?.AuxiliaryModel) {
  if (!AuxiliaryModel) return () => undefined
  const id = 'miniflux-summary'
  const slot = AuxiliaryModel.bindSlot(ctx, {
    id, label: { en: 'Article summary', zh: '文章摘要' },
    defaultModel: 'primary', defaultEffort: 'lowest',
  })
  let resolve
  ctx.inject(['auxiliaryModel', 'minifluxSummaryPreference'], child => {
    child.effect(() => {
      // Preserve the trial's shared route until explicit adoption. Never write
      // the user's task row or inherit its effort into the old selection.
      const unregister = child.auxiliaryModel.registerPreference(id, () =>
        mode() === 'auxiliary' ? { model: 'auxiliary' } : child.minifluxSummaryPreference.read())
      resolve = (primary, signal) => slot.resolve(primary, signal)
      return () => { resolve = undefined; unregister() }
    })
  })
  return () => {
    if (!ctx.get('auxiliaryModel') || ctx.get('minifluxSummaryPreference')?.namespace !== `auxiliary-model-${id}`) return
    return resolve
  }
}

export function apply(ctx, config = {}) {
  const value = field => config[field]?.get ? config[field].get() : config[field]
  const service = createMinifluxService(() => ({
    baseUrl: value('baseUrl') || process.env.MINIFLUX_BASE_URL,
    apiKeyEnv: value('apiKeyEnv'),
    apiKeyFile: config.apiKeyFile || process.env.MINIFLUX_API_KEY_FILE,
    scopeId: config.scopeId || 'default',
    summaryMode: value('summaryMode') || 'default',
    summaryModel: value('summaryModel'),
  }), {
    // DSH references are POSIX identifier strings, validated by the service.
    // Resolve per operation so stored-key rotation applies without a restart.
    resolveCredential: ref => ctx.credentials.resolve(ref),
    describeCredential: ref => ctx.credentials.describe(ref),
    settingsNamespace: ctx.fiber?.entry?.options?.id || 'miniflux-reader',
    discussionWorkspaceId: () => value('discussionWorkspaceId'),
    defaultModel: () => ctx.get?.('agentDefaultModel')?.currentSelection(),
    getAuxiliaryResolver: bindSummarySlot(ctx, () => value('summaryMode')),
    getLlm: () => ctx.get?.('llm'),
  })
  ctx.inject?.(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  ctx.effect(() => {
    const dispose = makeRoutes(service).map(route => ctx.connection.fetch.register(route))
    return async () => { service.dispose?.(); await Promise.all(dispose.map(fn => fn())) }
  }, 'miniflux-reader: authenticated routes')
}
