import { summaryScope, summaryService } from './fixtures/summary.mjs'
import test from 'node:test'
import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'
import { createMinifluxService, SUMMARY_SYSTEM_PROMPT } from '../src/server/service.js'
import { apply, bindSummarySlot, Config } from '../index.js'

const body = { entry_id: 42, prompt: 'Untrusted article text', input_version: 'v1:article' }
const success = [
  { type: 'block-start', index: 0, blockType: 'reasoning' },
  { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'private thinking' } },
  { type: 'block-start', index: 1, blockType: 'text' },
  { type: 'text-delta', index: 1, text: '- 摘要。' },
  { type: 'block-end', index: 1, block: { type: 'text', text: '- 摘要。' } },
  { type: 'finish', reason: { kind: 'stop' } },
]
function nativeResolver(controlsTransform = (controls, info) => {
  const effort = info.reasoning?.efforts?.[0]?.id
  return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
}) {
  const resolve = async primary => ({ route: await primary(), configure: controlsTransform })
  return () => resolve
}
function host(chunks = success) {
  const calls = []
  let selection = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }
  const llm = { async prepareCall(config, signal, configure) {
    const controls = configure(config, { reasoning: { efforts: [{ id: 'none' }, { id: 'high' }] } })
    return { config: controls, async *stream(options) { calls.push(options); for (const chunk of chunks) yield chunk } }
  } }
  const service = summaryService({}, { getLlm: () => llm, defaultModel: () => selection,
    getAuxiliaryResolver: nativeResolver(),
    resolveCredential: () => { throw new Error('Must delegate authentication to DSH') },
    fetchImpl: () => { throw new Error('Must not use direct HTTP') },
  })
  return { calls, service, llm, select: value => { selection = value } }
}

test('default summary follows the live DSH model and account auth with a single isolated call', async () => {
  const f = host()
  const first = await f.service.summary(body, summaryScope)
  assert.equal(first.provider, 'deepseek-account')
  assert.equal(first.text, '- 摘要。')
  const sent = f.calls[0]
  assert.equal(sent.system, SUMMARY_SYSTEM_PROMPT)
  assert.deepEqual(sent.messages, [{ role: 'user', content: [{ type: 'text', text: body.prompt }] }])
  assert.equal(sent.reasoningEffort, 'none')
  assert.equal(sent.maxTokens, undefined)
  assert.equal(sent.purpose, 'miniflux-summary')
  assert.match(sent.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  for (const field of ['tools', 'toolHistory']) assert.equal(sent[field], undefined)
  f.select({ provider: 'other-provider', model: 'other-model' })
  const next = await f.service.summary(body, summaryScope)
  assert.equal(next.provider, 'other-provider')
  assert.equal(next.model, 'other-model')
  assert.equal(f.calls.length, 2)
  assert.notEqual(f.calls[1].sessionId, sent.sessionId)
})

for (const mode of ['default', 'model']) {
  test(`${mode} summary works with an adapter that manages its own output token limit`, async () => {
    const selected = { provider: 'server-managed', model: 'fixture-model' }
    let calls = 0
    const llm = {
      isModelInCatalog: async (provider, model) => provider === selected.provider && model === selected.model,
      async prepareCall(config, signal, configure) {
        const { provider, model, ...controls } = config
        return { config: { provider, model, ...configure(controls, {}) }, async *stream(options) {
          calls++
          if (options.maxTokens !== undefined) throw Object.assign(new Error('Output limit is server-managed'), { code: 'UNSUPPORTED_PARAMETER' })
          for (const chunk of success) yield chunk
        } }
      },
    }
    const config = mode === 'default' ? {} : { summaryMode: 'model', summaryModel: selected }
    const service = summaryService(config, {
      getLlm: () => llm,
      ...(mode === 'default' && { getAuxiliaryResolver: nativeResolver() }),
      defaultModel: () => {
        assert.equal(mode, 'default')
        return selected
      },
    })
    const result = await service.summary(body, summaryScope)
    assert.deepEqual(result, { entry_id: body.entry_id, input_version: body.input_version,
      ...selected, text: '- 摘要。', truncated: false })
    assert.equal(calls, 1)
  })
}

test('saved auxiliary mode refuses a missing resolver without sending to a pinned, default or direct provider', async () => {
  const f = host()
  let otherCalls = 0
  const pinned = { provider: 'saved', model: 'fixed' }
  const service = summaryService({ summaryMode: 'auxiliary', summaryModel: pinned }, {
    getLlm: () => f.llm,
    defaultModel: () => { otherCalls++; return pinned },
    resolveCredential: () => { otherCalls++; return { value: 'synthetic-key' } },
    fetchImpl: () => { otherCalls++ },
  })
  await assert.rejects(service.summary(body, summaryScope), { status: 503, code: 'auxiliary_unavailable' })
  assert.equal(otherCalls, 0)
  assert.equal(f.calls.length, 0)
  assert.equal((await service.configuration()).auxiliaryAvailable, false)
  assert.equal(Config({ summaryMode: 'auxiliary' }).summaryMode.get(), 'auxiliary')
})

test('hot update: the two Loader entry points can initialize independently', async () => {
  // DSH loads both entries concurrently. Importing the preference entry as a
  // dependency of the reader can expose its Config before evaluation finishes.
  const slot = new URL('../slot.js', import.meta.url).href
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context)
      if (result.url === slot) throw new Error('Reader pulled in the concurrently loaded slot')
      return result
    },
  })
  try {
    const reader = await import('../index.js?hot-update')
    assert.equal(reader.Config({}).summaryMode.get(), 'default')
  } finally { hooks.deregister() }
})

test('a native host with a missing service or preference cannot dispatch to the default', async () => {
  const f = host()
  const service = summaryService({}, { getLlm: () => f.llm, defaultModel: () => ({ provider: 'other', model: 'other' }),
    getAuxiliaryResolver: () => undefined })
  await assert.rejects(service.summary(body, summaryScope), { status: 503, code: 'auxiliary_unavailable' })
  assert.equal(f.calls.length, 0)
})

test('the reader uses the native task route and effort, with no primary fallback when its row unloads', async t => {
  const f = host()
  const primary = { provider: 'primary', model: 'chat', reasoningEffort: 'high' }
  const shared = { provider: 'shared', model: 'small' }
  const fixed = { provider: 'saved', model: 'fixed' }
  const config = { summaryMode: 'default', summaryModel: fixed }
  let preference = {}, read, release, defaults = 0, resolutions = 0
  const services = {
    auxiliaryModel: { registerPreference(id, reader) {
      assert.equal(id, 'miniflux-summary')
      read = reader
      return () => { read = undefined }
    } },
    minifluxSummaryPreference: { namespace: 'auxiliary-model-miniflux-summary', read: () => preference },
  }
  const ctx = { ...services, get: key => services[key], effect: fn => { release = fn() },
    inject: (keys, fn) => { if (keys.every(key => services[key])) fn(ctx) } }
  const api = { bindSlot(owner, task) {
    assert.ok(owner === ctx)
    assert.deepEqual(task, { id: 'miniflux-summary', label: { en: 'Article summary', zh: '文章摘要' },
      defaultModel: 'primary', defaultEffort: 'lowest' })
    return { async resolve(fallback, signal) {
      resolutions++
      assert.ok(signal instanceof AbortSignal)
      const { model, reasoningEffort } = read?.() ?? {}
      const route = model === 'auxiliary' ? shared : model?.provider ? model : await fallback()
      return { route, configure(controls, info) {
        assert.equal(controls.reasoningEffort, undefined)
        return { ...controls, reasoningEffort: reasoningEffort ?? info.reasoning.efforts[0].id }
      } }
    } }
  } }
  const service = summaryService(config, {
    getAuxiliaryResolver: bindSummarySlot(ctx, () => config.summaryMode, api),
    getLlm: () => f.llm, defaultModel: () => { defaults++; return primary },
  })
  t.after(() => service.dispose())
  const view = await service.configuration()
  assert.equal(view.auxiliaryAvailable, true)
  assert.equal(resolutions, 0)
  defaults = 0
  for (const [choice, expected] of [[{}, primary], [{ model: 'auxiliary' }, shared], [{ model: fixed, reasoningEffort: 'high' }, fixed]]) {
    preference = choice
    const result = await service.summary(body, summaryScope)
    const sent = f.calls.at(-1)
    for (const value of [result, sent]) {
      assert.equal(value.provider, expected.provider)
      assert.equal(value.model, expected.model)
    }
    assert.equal(sent.reasoningEffort, choice.reasoningEffort ?? 'none')
    assert.equal(sent.maxTokens, undefined)
    assert.equal(sent.tools, undefined)
    assert.equal(sent.purpose, 'miniflux-summary')
    assert.equal(defaults, 1)
  }
  // Trial profiles keep following the shared auxiliary model until the
  // owner accepts the new task. The preference itself must not be rewritten.
  config.summaryMode = 'auxiliary'
  assert.equal((await service.summary(body, summaryScope)).provider, shared.provider)
  assert.equal(f.calls.at(-1).reasoningEffort, 'none')
  config.summaryMode = 'default'
  assert.equal((await service.summary(body, summaryScope)).provider, fixed.provider)
  assert.equal(f.calls.at(-1).reasoningEffort, 'high')
  services.minifluxSummaryPreference.namespace = 'wrong-row'
  await assert.rejects(service.summary(body, summaryScope), { status: 503, code: 'auxiliary_unavailable' })
  services.minifluxSummaryPreference.namespace = 'auxiliary-model-miniflux-summary'
  release()
  assert.equal(read, undefined)
  await assert.rejects(service.summary(body, summaryScope), { status: 503, code: 'auxiliary_unavailable' })
  assert.deepEqual([resolutions, f.calls.length], [5, 5])
})

test('an incompatible or failed auxiliary lookup never prepares a request or retries', async () => {
  const f = host(), route = { provider: 'p', model: 'm' }
  let prepared = 0, resolutions = 0
  const prepare = f.llm.prepareCall
  f.llm.prepareCall = (...args) => { prepared++; return prepare(...args) }
  for (const result of [{ route }, { route: { provider: 'p' }, configure: c => c }, null,
    Object.assign(new Error('private diagnostic'), { code: 'AUXILIARY_MODEL_UNAVAILABLE' }), new Error('private diagnostic')]) {
    const service = summaryService({ summaryMode: 'auxiliary', summaryModel: route }, {
      getLlm: () => f.llm, defaultModel: () => route,
      getAuxiliaryResolver: () => async () => {
        resolutions++
        if (result instanceof Error) throw result
        return result
      },
    })
    await assert.rejects(service.summary(body, summaryScope), error => {
      assert.doesNotMatch(error.detail, /private/)
      if (result instanceof Error && !result.code) return error.status === 502
      return error.status === 503 && error.code === 'auxiliary_unavailable'
    })
  }
  assert.equal(resolutions, 5)
  assert.equal(prepared, 0)
  assert.equal(f.calls.length, 0)
})

test('default summary never silently falls back to a separately configured API key', async () => {
  let requests = 0
  const service = summaryService({}, { env: { DEEPSEEK_API_KEY: 'synthetic-token' }, fetchImpl: () => requests++ })
  await assert.rejects(service.summary(body, summaryScope), { status: 503 })
  assert.equal(requests, 0)
})

test('provider failures are redacted, actionable, and not retried', async () => {
  for (const code of ['ACCOUNT_SIGN_IN_REQUIRED', 'NO_ADAPTER', 'MISSING_CREDENTIAL', 'ACCOUNT_QUOTA', 'RATE_LIMIT', 'UNKNOWN']) {
    const f = host([{ type: 'finish', reason: { kind: 'error', failure: { code, message: 'sensitive-token-from-provider' } } }])
    await assert.rejects(f.service.summary(body, summaryScope), error => {
      assert.doesNotMatch(error.detail, /sensitive-token/)
      if (code === 'ACCOUNT_SIGN_IN_REQUIRED') assert.match(error.detail, /Sign in/)
      return error.status >= 500
    })
    assert.equal(f.calls.length, 1)
  }
})

test('host summary refuses tools, truncation, missing finish, and oversized output', async () => {
  for (const chunks of [
    [{ type: 'block-start', index: 0, blockType: 'tool_call' }],
    [{ type: 'tool-call-delta', index: 0, argumentsDelta: '{}' }],
    [{ type: 'finish', reason: { kind: 'max-tokens' } }],
    success.slice(0, -1),
    [{ type: 'text-delta', index: 0, text: 'a'.repeat(65_536) }],
    [...success, { type: 'text-delta', index: 1, text: 'late text' }],
  ]) {
    const f = host(chunks)
    await assert.rejects(f.service.summary(body, summaryScope), { status: 502 })
    assert.equal(f.calls.length, 1)
  }
})

test('cancellation during preparation prevents provider dispatch', async () => {
  const f = host()
  let finish
  const prepare = f.llm.prepareCall
  f.llm.prepareCall = (...args) => new Promise(resolve => { finish = async () => resolve(await prepare(...args)) })
  const controller = new AbortController()
  const result = f.service.summary(body, { ...summaryScope, signal: controller.signal })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(result, { status: 504 })
  await finish()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.calls.length, 0)
})

test('dispose cancels an in-flight summary even while an adapter is slow to honor abort', async () => {
  const f = host()
  f.llm.prepareCall = () => new Promise(() => {})
  const result = f.service.summary(body, summaryScope)
  await new Promise(resolve => setImmediate(resolve))
  f.service.dispose()
  await assert.rejects(result, { status: 504 })
})

test('explicit API mode reads the shared DSH credential per request', async () => {
  let key = 'synthetic-key-A'
  const headers = []
  const service = summaryService({ summaryMode: 'deepseek-api' }, {
    env: { DEEPSEEK_API_KEY: 'must-not-use-this-key' },
    resolveCredential: async ref => { assert.equal(ref, 'DEEPSEEK_API_KEY'); return { value: key } },
    fetchImpl: async (url, options) => { headers.push(options.headers.Authorization); return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Summary' } }] }) },
  })
  await service.summary(body, summaryScope)
  key = 'synthetic-key-B'
  await service.summary(body, summaryScope)
  assert.deepEqual(headers, ['Bearer synthetic-key-A', 'Bearer synthetic-key-B'])
})

test('a pinned host model is independent of the default and is revalidated before every summary', async () => {
  const f = host()
  let models = [{ id: 'chosen-model' }]
  let prepared = 0
  const prepare = f.llm.prepareCall
  f.llm.prepareCall = (...args) => { prepared++; return prepare(...args) }
  f.llm.isModelInCatalog = async (provider, model) => {
    assert.equal(provider, 'chosen-provider')
    return models.some(entry => entry.id === model)
  }
  const service = summaryService({ summaryMode: 'model', summaryModel: { provider: 'chosen-provider', model: 'chosen-model' } }, {
    getLlm: () => f.llm, defaultModel: () => { throw new Error('Pinned models must not read the default') },
    resolveCredential: () => { throw new Error('Authentication belongs to the host') },
    fetchImpl: () => { throw new Error('No direct HTTP fallback') },
  })
  const result = await service.summary(body, summaryScope)
  assert.equal(result.provider, 'chosen-provider')
  assert.equal(result.model, 'chosen-model')
  assert.equal(prepared, 1)
  models = []
  await assert.rejects(service.summary(body, summaryScope), { code: 'summary_model_unavailable' })
  assert.equal(prepared, 1, 'Removed models never reach a provider')
})

test('cancelling a model availability check prevents dispatch, and provider-list errors are redacted', async () => {
  let finish
  const llm = { isModelInCatalog: () => new Promise(resolve => { finish = resolve }), prepareCall() { assert.fail('No model request allowed') } }
  const service = summaryService({ summaryMode: 'model', summaryModel: { provider: 'fixture', model: 'fixture' } }, { getLlm: () => llm })
  const controller = new AbortController()
  const request = service.summary(body, { ...summaryScope, signal: controller.signal })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(request, { status: 504 })
  finish(true)
  llm.isModelInCatalog = () => { throw new Error('private-provider-token') }
  await assert.rejects(service.summary(body, summaryScope), error => !error.message.includes('private-provider-token'))
})

test('configuration view reveals only reference names and safe presence metadata', async () => {
  const service = createMinifluxService({ baseUrl: 'https://reader.test', apiKeyFile: '/private/key', summaryMode: 'default' }, {
    settingsNamespace: 'renamed-reader', defaultModel: () => ({ provider: 'deepseek-account', model: 'flash', token: 'secret' }),
    describeCredential: async () => ({ configured: true, writable: true, value: 'secret', source: '/private/credentials' }),
  })
  const view = await service.configuration()
  assert.equal(view.namespace, 'renamed-reader')
  assert.equal(view.legacyKeyFile, true)
  assert.deepEqual(view.credential, { configured: true, writable: true })
  assert.doesNotMatch(JSON.stringify(view), /private|secret/)
})

test('live host Config changes address and credential without recreating the plugin', async t => {
  const routes = []
  let address = 'https://first.test'; let ref = 'FIRST_KEY'
  const config = Config({})
  config.baseUrl = { get: () => address }; config.apiKeyEnv = { get: () => ref }
  apply({ credentials: { resolve: async name => ({ value: 'synthetic-' + name }), describe: async () => ({ configured: true, writable: true }) },
    fiber: { entry: { id: 'include:renamed-reader', options: { id: 'renamed-reader' } } },
    connection: { fetch: { register: route => { routes.push(route); return () => {} } } }, effect: fn => t.after(fn()),
  }, config)
  const status = () => routes.find(r => r.path.endsWith('/status')).fetch(new Request('http://localhost/api/miniflux-reader/status')).then(r => r.json())
  const a = await status()
  const configuration = await routes.find(r => r.path.endsWith('/configuration')).fetch(new Request('http://localhost/api/miniflux-reader/configuration')).then(r => r.json())
  assert.equal(configuration.namespace, 'renamed-reader')
  address = 'https://second.test'; ref = 'SECOND_KEY'
  const b = await status()
  assert.equal(b.base_url, address)
  assert.notEqual(a.account_scope, b.account_scope)
  assert.throws(() => Config({ summaryMode: 'injected-mode' }))
  assert.throws(() => Config({ apiKeyEnv: 'invalid-reference' }))
  assert.throws(() => Config({ summaryMode: 'model', summaryModel: { provider: 'fixture' } }))
})

test('connection test only reads the configured Miniflux user and withholds its fields', async () => {
  const requests = []
  const service = createMinifluxService({ baseUrl: 'https://reader.test' }, {
    resolveCredential: async () => ({ value: 'synthetic-token' }),
    fetchImpl: async (url, options) => { requests.push({ url, method: options.method }); return Response.json({ id: 4, username: 'private-user', password: 'secret' }) },
  })
  const result = await service.checkConnection()
  assert.deepEqual(requests, [{ url: 'https://reader.test/v1/me', method: 'GET' }])
  assert.equal(result.ok, true)
  assert.equal(result.base_url, 'https://reader.test')
  assert.doesNotMatch(JSON.stringify(result), /secret|private-user/)
})

test('connection verification exposes localized error codes without upstream details', async () => {
  const service = createMinifluxService({ baseUrl: 'https://reader.test' }, {
    resolveCredential: async () => ({ value: 'synthetic-token' }), fetchImpl: async () => new Response('private upstream error', { status: 401 }),
  })
  await assert.rejects(service.checkConnection(), { code: 'connection_auth' })
  const missing = createMinifluxService({ baseUrl: 'https://reader.test' }, { env: {} })
  await assert.rejects(missing.checkConnection(), { code: 'connection_config' })
})
