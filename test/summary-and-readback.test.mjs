import test from 'node:test'
import assert from 'node:assert/strict'
import { createMinifluxService } from '../src/server/service.js'
import { createSettingsHost } from '../src/client/settings-host.js'
import { summaryScope, summaryService } from './fixtures/summary.mjs'

const summaryBody = { entry_id: 77, prompt: 'Untrusted article content.', input_version: 'v1:77' }

test('DSH 0.4 only: default summary requires auxiliary resolver with no 0.3 defaultModel fallback', async () => {
  let defaultModelReads = 0
  let llmCalls = 0
  const llm = {
    async prepareCall() {
      llmCalls++
      return { config: {}, async *stream() { yield { type: 'finish', reason: { kind: 'stop' } } } }
    },
  }
  const service = summaryService({}, {
    getLlm: () => llm,
    defaultModel: () => { defaultModelReads++; return { provider: 'deepseek-account', model: 'deepseek-flash' } },
  })
  await assert.rejects(service.summary(summaryBody, summaryScope), { status: 503, code: 'auxiliary_unavailable' })
  assert.equal(defaultModelReads, 0)
  assert.equal(llmCalls, 0)
})

test('DSH 0.4 only: configuration avoids unused DEEPSEEK_API_KEY describe and defaultModel reads', async () => {
  const described = []
  let defaultReads = 0
  const service = createMinifluxService({ baseUrl: 'https://reader.test', apiKeyEnv: 'MINIFLUX_API_KEY' }, {
    describeCredential: async ref => { described.push(ref); return { configured: true, writable: true } },
    defaultModel: () => { defaultReads++; return { provider: 'p', model: 'm' } },
    getAuxiliaryResolver: () => async () => ({ route: { provider: 'p', model: 'm' }, configure: c => c }),
  })
  const view = await service.configuration()
  assert.deepEqual(described, ['MINIFLUX_API_KEY'])
  assert.equal(defaultReads, 0)
  assert.equal(view.auxiliaryAvailable, true)
  assert.equal(view.nativeSummary, true)
  assert.equal('summaryCredential' in view, false)
  assert.equal('defaultModel' in view, false)
})

test('DSH 0.4 only: legacy pinned model validates via llm.isModelInCatalog without listing all providers', async () => {
  const checked = []
  const llm = {
    listProviders() { throw new Error('must use llm.isModelInCatalog on DSH 0.4') },
    listModels() { throw new Error('must use llm.isModelInCatalog on DSH 0.4') },
    async isModelInCatalog(provider, model) { checked.push([provider, model]); return true },
    async prepareCall(config, _signal, configure) {
      return {
        config: configure(config, { reasoning: { efforts: [{ id: 'none' }] } }),
        async *stream() {
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '- 摘要。' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
  const service = summaryService({ summaryMode: 'model', summaryModel: { provider: 'custom', model: 'pinned' } }, {
    getLlm: () => llm,
  })
  const result = await service.summary(summaryBody, summaryScope)
  assert.deepEqual(checked, [['custom', 'pinned']])
  assert.equal(result.provider, 'custom')
  assert.equal(result.model, 'pinned')
})

test('DSH 0.4 only: settings host drops legacy catalog loader and LLM event subscriptions', () => {
  const events = []
  const host = createSettingsHost({
    remote: {
      credentials: { describe: async () => ({ ok: true, value: { MINIFLUX_API_KEY: { configured: true, writable: true } } }) },
      $on: event => { events.push(event); return () => {} },
    },
  }, () => true)
  assert.equal('models' in host, false)
  const release = host.subscribe(() => {})
  release()
  assert.deepEqual(events, ['settings/document-updated', 'credentials/record-updated', 'credentials/reference-updated'])
})

test('main-feed readback separates new arrivals from surviving snapshot IDs', async t => {
  const snapshot = Array.from({ length: 20_000 }, (_, i) => 40_000 - 2 * i)
  const cases = [
    { name: 'cleared', after: [], expected: { outcome: 'applied', remaining_unread: 0, newer_unread: 0 } },
    { name: 'arrivals-only', after: [40_010, 40_005, 40_001], expected: { outcome: 'applied', remaining_unread: 0, newer_unread: 3 } },
    { name: 'mixed-survivors-arrivals-and-non-snapshot-below-head', after: [40_002, 39_998, 39_997, 20_000, 19_999, 2], expected: { outcome: 'mismatch', remaining_unread: 3, newer_unread: 1 } },
  ]

  for (const c of cases) {
    let phase = 'before'
    const service = createMinifluxService({ baseUrl: 'https://miniflux.example.test', scopeId: `no-set-${c.name}` }, {
      resolveCredential: async () => ({ value: 'synthetic-token' }),
      fetchImpl: async (url, opts) => {
        const u = new URL(url)
        if (u.pathname === '/v1/version') return Response.json({ version: '2.3.6' })
        if (opts.method === 'PUT') { phase = 'after'; return new Response(null, { status: 204 }) }
        if (u.pathname === '/v1/entries/ids') {
          const list = phase === 'before' ? snapshot : c.after
          const cursor = u.searchParams.get('before_entry_id')
          const page = cursor ? list.filter(id => id < Number(cursor)) : list
          return Response.json({ total: page.length, entry_ids: page.slice(0, 10_000) })
        }
        throw new Error('Unexpected ' + u.pathname)
      },
    })
    t.after(() => service.dispose())
    const result = await service.markAllRead({ scope: 'all' })
    assert.equal(result.outcome, c.expected.outcome, c.name)
    assert.equal(result.remaining_unread, c.expected.remaining_unread, c.name)
    assert.equal(result.newer_unread, c.expected.newer_unread, c.name)
  }
})
