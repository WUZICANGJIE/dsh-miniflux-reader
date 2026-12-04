/**
 * A recording stand-in for `ctx.rest` (the plugin's only transport).
 *
 * The real door is `pluginRest(pluginId, path, opts)` — scoped by construction to
 * `/api/plugins/hermes-miniflux-reader`, GET unless `opts.method` says otherwise
 * (apps/desktop/src/api/plugins.ts, captured in .dev/reference/api-plugins.ts).
 */
export function createRestFixture() {
  const calls = []
  /** path (without query) -> handler(query, call) -> value | Promise | {defer} */
  const routes = new Map()
  /** [RegExp, handler] - consulted only when no exact route matches. */
  const patterns = []
  const pending = []

  const rest = (path, opts = {}) => {
    const [bare, query = ''] = String(path).split('?')
    const call = { path: String(path), bare, query, opts, method: opts.method ?? 'GET' }
    calls.push(call)
    const handler = routes.get(bare) || (patterns.find(([re]) => re.test(bare)) || [])[1]
    if (!handler) return Promise.reject(new Error(`fixture: no route for ${bare}`))
    const result = handler(new URLSearchParams(query), call)
    if (result && result.__defer) {
      return new Promise((resolve, reject) => {
        pending.push({ call, resolve, reject, value: result.value })
      })
    }
    return Promise.resolve(result)
  }

  return {
    rest,
    calls,
    /** Register a route handler. Return `deferred(value)` to hold the response open. */
    on(path, handler) {
      routes.set(path, typeof handler === 'function' ? handler : () => handler)
      return this
    },
    /** Register a handler for every bare path matching *re*. */
    match(re, handler) {
      patterns.push([re, typeof handler === 'function' ? handler : () => handler])
      return this
    },
    pending,
    /** Resolve the n-th still-open deferred response (default: the oldest). */
    flush(index = 0) {
      const entry = pending.splice(index, 1)[0]
      if (!entry) throw new Error('fixture: nothing deferred to flush')
      entry.resolve(entry.value)
      return entry.call
    },
    fail(index = 0, error = new Error('fixture failure')) {
      const entry = pending.splice(index, 1)[0]
      if (!entry) throw new Error('fixture: nothing deferred to fail')
      entry.reject(error)
      return entry.call
    },
    paths: () => calls.map(call => call.path),
    methods: () => [...new Set(calls.map(call => call.method))]
  }
}

export const deferred = value => ({ __defer: true, value })

/** Minimal `PluginContext` stand-in: the members `register(ctx)` is allowed to touch. */
export function createContextFixture(rest) {
  const registered = []
  const disposers = []
  const timers = []
  const opened = []
  return {
    ctx: {
      source: 'plugin:hermes-miniflux-reader',
      register(contribution) {
        registered.push(contribution)
        return () => void disposers.push(contribution.id)
      },
      registerMany(contributions) {
        contributions.forEach(c => registered.push(c))
        return () => contributions.forEach(c => disposers.push(c.id))
      },
      onDispose(fn) {
        disposers.push(fn)
      },
      onEvent: () => () => {},
      setTimeout: (fn, ms) => {
        const id = setTimeout(fn, ms)
        timers.push(id)
        return () => clearTimeout(id)
      },
      setInterval: (fn, ms) => {
        const id = setInterval(fn, ms)
        timers.push(id)
        return () => clearInterval(id)
      },
      addEventListener: () => () => {},
      rest,
      os: {
        openExternal: async url => {
          opened.push(url)
          return true
        },
        notify: () => {},
        revealPath: async () => false,
        pickOpenPath: async () => null,
        pickSavePath: async () => null,
        writeClipboard: async () => true
      },
      storage: (() => {
        const store = new Map()
        return {
          get: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
          set: (key, value) => void store.set(key, value),
          remove: key => void store.delete(key)
        }
      })()
    },
    registered,
    disposers,
    opened,
    cleanup: () => timers.forEach(id => clearTimeout(id))
  }
}

/** Let queued microtasks/timers run. */
export const tick = (times = 1) =>
  new Promise(resolve => setTimeout(resolve, 0)).then(async () => {
    for (let i = 1; i < times; i += 1) await new Promise(r => setTimeout(r, 0))
  })

/** Wait until `predicate()` is true (bounded), so a test never races an async chain. */
export async function until(predicate, label = 'condition', attempts = 200) {
  for (let i = 0; i < attempts; i += 1) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  throw new Error(`fixture: timed out waiting for ${label}`)
}
