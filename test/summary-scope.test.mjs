import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoutes } from '../index.js'
import { createMinifluxService } from '../src/server/service.js'
import { createAdapter } from '../src/client/adapter.js'

const body = { entry_id: 4, input_version: 'fixture', prompt: 'Synthetic stored article.' }
function fixture(mode = 'default') {
  const config = { baseUrl: 'https://one.test', summaryMode: mode, summaryModel: { provider: 'fixture', model: 'fixture' } }
  const provider = { sends: 0, resolve: async () => ({ route: config.summaryModel, configure: c => c }) }
  const llm = { listProviders: () => [{ id: 'fixture' }], listModels: async () => [{ id: 'fixture' }],
    async prepareCall() {
      await provider.prepare?.()
      return { config: {}, async *stream() {
        provider.sends++
        await provider.result?.()
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Fixture summary' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } }
    } }
  const service = createMinifluxService(config, { env: {}, getLlm: () => llm, defaultModel: () => config.summaryModel,
    getAuxiliaryResolver: () => provider.resolve,
    resolveCredential: async ref => {
      if (ref === 'DEEPSEEK_API_KEY') await provider.prepare?.()
      return { value: 'synthetic-token' }
    },
    fetchImpl: async url => {
      assert.equal(mode, 'deepseek-api')
      assert.equal(url, 'https://api.deepseek.com/chat/completions')
      provider.sends++
      await provider.result?.()
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Fixture summary' } }] })
    } })
  const routes = makeRoutes(service)
  const fetchImpl = (path, options) => routes.find(r => r.path === '/' + path).fetch(new Request('https://host.test/' + path, options))
  const request = scope => fetchImpl('api/miniflux-reader/summary', { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(scope && { 'X-Miniflux-Scope': scope }) }, body: JSON.stringify(body) })
  return { config, service, provider, request, fetchImpl, scope: async () => (await service.status()).account_scope }
}

for (const kind of ['missing', 'stale', 'unconfigured']) test(`summary admission rejects ${kind} scope with the authoritative identity`, async () => {
  const f = fixture(), scope = await f.scope()
  if (kind === 'unconfigured') f.config.baseUrl = ''
  const res = await f.request(kind === 'missing' ? undefined : kind === 'stale' ? 'previous' : scope)
  assert.equal(f.provider.sends, 0)
  assert.equal(res.status, 409)
  assert.deepEqual((await res.json()).account_scope, kind === 'unconfigured' ? 'unconfigured' : scope)
})

test('replacing a native preference registration while preparing cannot dispatch the old route', async () => {
  const f = fixture()
  f.provider.prepare = () => { f.provider.resolve = async () => ({ route: { provider: 'other', model: 'other' }, configure: c => c }) }
  const response = await f.request(await f.scope())
  assert.equal(f.provider.sends, 0)
  assert.equal(response.status, 503)
  assert.equal((await response.json()).code, 'auxiliary_unavailable')
})

test('losing the auxiliary service during preparation stops dispatch', async () => {
  const f = fixture('auxiliary')
  f.provider.prepare = () => { f.provider.resolve = undefined }
  const response = await f.request(await f.scope())
  assert.equal(f.provider.sends, 0)
  assert.equal(response.status, 503)
  assert.equal((await response.json()).code, 'auxiliary_unavailable')
})

for (const mode of ['default', 'model', 'auxiliary', 'deepseek-api']) {
  for (const phase of ['prepare', 'result']) test(`summary admission checks ${mode} account after pending ${phase}`, async () => {
    const f = fixture(mode)
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    f.provider[phase] = () => { entered.resolve(); return release.promise }
    const pending = f.request(await f.scope())
    await entered.promise
    f.config.baseUrl = 'https://two.test'
    release.resolve()
    const res = await pending
    assert.equal(f.provider.sends, phase === 'prepare' ? 0 : 1)
    assert.equal(res.status, 409)
    const data = await res.json()
    assert.equal(data.account_scope, await f.scope())
    assert.equal(data.text, undefined)
  })
  test(`summary admission sends once for the reader's selected ${mode} scope`, async () => {
    const f = fixture(mode), scope = await f.scope()
    let sentScope
    const adapter = createAdapter({ scope, fetchImpl: (path, options) => {
      sentScope = options.headers['X-Miniflux-Scope']
      return f.fetchImpl(path, options)
    } })
    const result = await adapter.request('/summary', { method: 'POST', body })
    assert.equal(sentScope, scope)
    assert.equal(result.text, 'Fixture summary')
    assert.equal(f.provider.sends, 1)
  })
}

for (const intermediate of ['', 'https://two.test']) test(`summary admission fences an observed round trip through ${intermediate || 'unconfigured'}`, async () => {
  const f = fixture(), scope = await f.scope()
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.provider.prepare = () => { entered.resolve(); return release.promise }
  const pending = f.request(scope)
  await entered.promise
  f.config.baseUrl = intermediate
  assert.notEqual(await f.scope(), scope)
  f.config.baseUrl = 'https://one.test'
  release.resolve()
  const res = await pending
  assert.equal(f.provider.sends, 0)
  assert.equal(res.status, 409)
  assert.equal((await res.json()).account_scope, scope)
})
