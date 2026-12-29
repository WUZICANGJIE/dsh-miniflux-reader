import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoutes } from '../index.js'
import { summaryScope, summaryService } from './fixtures/summary.mjs'

function capture(t, sink = () => {}) {
  const warn = t.mock.method(console, 'warn', sink)
  return () => warn.mock.calls.map(call => call.arguments)
}

function reader(service) {
  const routes = makeRoutes(service)
  return (path, body, signal) => {
    const route = routes.find(r => r.path === '/api/miniflux-reader/' + path.split('?')[0])
    return route.fetch(new Request('https://host.test/api/miniflux-reader/' + path, {
      method: route.methods[0], signal, body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-miniflux-scope': summaryScope.accountScope },
    }))
  }
}

test('only terminal server failures warn once with fixed fields, never raw errors or request data', async t => {
  const warnings = capture(t)
  const service = summaryService({}, { fetchImpl: async () => new Response('private upstream text', { status: 401 }) })
  const request = reader(service)
  assert.equal((await request('status')).status, 200)
  assert.equal((await request('entries?view=invalid')).status, 400)
  assert.equal((await reader(summaryService({ baseUrl: '' }))('status')).status, 200)
  const controller = new AbortController()
  controller.abort()
  assert.equal((await request('categories', undefined, controller.signal)).status, 503)
  service.categories = () => { throw new DOMException('private cancellation', 'AbortError') }
  assert.equal((await request('categories')).status, 502)
  assert.deepEqual(warnings(), [])

  const rejected = await request('connection-check')
  assert.equal(rejected.status, 502)
  assert.equal((await rejected.json()).code, 'connection_auth')
  assert.equal((await request('entries?search=private-query')).status, 502)
  service.entry = () => { throw Object.assign(new Error('private-token'), { code: 'SECRET_CODE' }) }
  assert.equal((await request('entry?id=98765')).status, 502)
  assert.deepEqual(warnings(), [
    ['[miniflux-reader] purpose=connection-check stage=request code=auth'],
    ['[miniflux-reader] purpose=entries stage=request code=auth'],
    ['[miniflux-reader] purpose=entry stage=request code=failed'],
  ])
})

test('a broken warning sink cannot replace the original error response', async t => {
  const warnings = capture(t, () => { throw new Error('sink failed') })
  const service = summaryService({}, { fetchImpl: () => Response.json({ private: 'bad' }) })
  const result = await reader(service)('feeds')
  assert.equal(result.status, 502)
  assert.deepEqual(await result.json(), { detail: 'Miniflux returned invalid feeds.' })
  assert.deepEqual(warnings(), [['[miniflux-reader] purpose=feeds stage=request code=failed']])
})

test('write failures warn once even for HTTP 200 outcomes; later reads do not repeat them', async t => {
  const warnings = capture(t)
  const row = { id: 137, status: 'unread', starred: false, feed_id: 5, feed: { id: 5 } }
  const responses = [
    Response.json({ total: 1, entries: [row] }), new Response(null, { status: 204 }), Response.error(),
    new Response(null, { status: 204 }), Response.json(row),
    new Response(null, { status: 204 }), Response.error(),
    new Response(null, { status: 503 }), Response.json({ ...row, status: 'read' }), Response.json(row),
  ]
  const request = reader(summaryService({}, { fetchImpl: () => responses.shift() }))
  const write = { entry_ids: [row.id], status: 'read' }
  const bulk = await request('mark-all-read', { scope: 'feed', feed_id: 5 })
  assert.equal(bulk.status, 200)
  assert.equal((await bulk.json()).outcome, 'unknown')
  assert.equal((await (await request('starred?id=137', { starred: true })).json()).outcome, 'mismatch')
  const failed = await request('status-write', write)
  assert.equal(failed.status, 502)
  assert.equal((await failed.json()).uncertain, false)
  const uncertain = await request('status-write', write)
  assert.equal(uncertain.status, 200)
  assert.equal((await uncertain.json()).uncertain, true)
  assert.equal((await (await request('entry?id=137')).json()).uncertain, true)
  assert.equal(responses.length, 0)
  assert.deepEqual(warnings(), [
    ['[miniflux-reader] purpose=mark-all-read stage=readback code=unknown'],
    ['[miniflux-reader] purpose=starred stage=readback code=mismatch'],
    ['[miniflux-reader] purpose=status-write stage=readback code=unknown'],
    ['[miniflux-reader] purpose=status-write stage=write code=uncertain'],
  ])
})

for (const [putStatus, expected] of [[503, 'stage=write code=uncertain'], [204, 'stage=readback code=unknown']]) {
  test(`star PUT ${putStatus} followed by a missing readback warns once despite HTTP 404`, async t => {
    const warnings = capture(t)
    const calls = []
    const request = reader(summaryService({}, { fetchImpl: (url, { method }) => {
      calls.push(`${method} ${new URL(url).pathname}`)
      return new Response(null, { status: method === 'PUT' ? putStatus : 404 })
    } }))
    const response = await request(`starred?id=${putStatus}`, { starred: true })
    assert.deepEqual(calls, ['PUT /v1/entries', `GET /v1/entries/${putStatus}`])
    assert.equal(response.status, 404)
    const result = await response.json()
    assert.equal(result.outcome, 'unknown')
    assert.equal(result.uncertain, putStatus === 503)
    assert.deepEqual(warnings(), [[`[miniflux-reader] purpose=starred ${expected}`]])
  })
}

test('a missing connection endpoint warns once, unlike a missing article or cancelled readback', async t => {
  const warnings = capture(t)
  const controller = new AbortController()
  const request = reader(summaryService({}, { fetchImpl: (url, { method }) => {
    if (method === 'PUT') return new Response(null, { status: 503 })
    if (new URL(url).pathname === '/v1/entries/321') controller.abort()
    return new Response('private upstream detail', { status: 404 })
  } }))
  assert.equal((await request('entry?id=123')).status, 404)
  const cancelled = await request('starred?id=321', { starred: true }, controller.signal)
  assert.equal(cancelled.status, 404)
  assert.equal((await cancelled.json()).uncertain, true)
  assert.deepEqual(warnings(), [])
  const check = await request('connection-check')
  assert.equal(check.status, 404)
  assert.equal((await check.json()).code, 'connection_failed')
  assert.deepEqual(warnings(), [['[miniflux-reader] purpose=connection-check stage=request code=failed']])
})

const article = { entry_id: 4321, prompt: 'private article', input_version: 'private-version' }
const model = { provider: 'private-provider', model: 'private-model' }
const resolveDefault = async primary => ({ route: await primary(), configure: c => c })
const resolver = () => resolveDefault

test('summary distinguishes preparation and stream failures without passing through arbitrary adapter codes', async t => {
  const warnings = capture(t)
  let code = 'SIWC_UNSUPPORTED_PARAMETER'
  const llm = { async prepareCall() { throw Object.assign(new Error('private credentials'), { code }) } }
  const service = summaryService({}, { getLlm: () => llm, defaultModel: () => model, getAuxiliaryResolver: resolver })
  const request = reader(service)
  const result = await request('summary', article)
  assert.equal(result.status, 502)
  assert.deepEqual(await result.json(), { detail: 'The summary provider could not complete this request.' })
  llm.prepareCall = () => { throw { code, get name() { throw new Error('private getter') } } }
  code = 'SECRET_LOOKS_LIKE_A_CODE'
  await assert.rejects(service.summary(article, summaryScope), { status: 502 })
  llm.prepareCall = () => ({ async *stream() {
    yield { type: 'finish', reason: { kind: 'error', failure: { code, message: 'private detail' } } }
  } })
  code = 'RATE_LIMIT'
  assert.equal((await request('summary', article)).status, 503)
  code = 'TOKEN\nforged log'
  assert.equal((await request('summary', article)).status, 502)
  assert.deepEqual(warnings(), [
    ['[miniflux-reader] purpose=summary stage=prepare code=SIWC_UNSUPPORTED_PARAMETER'],
    ['[miniflux-reader] purpose=summary stage=prepare code=provider_error'],
    ['[miniflux-reader] purpose=summary stage=stream code=RATE_LIMIT'],
    ['[miniflux-reader] purpose=summary stage=stream code=provider_error'],
  ])
})

test('summary caller and provider cancellations stay quiet, but the reader deadline warns', async t => {
  const warnings = capture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const llm = { prepareCall: () => ({ async *stream() { yield { type: 'finish', reason: { kind: 'aborted' } } } }) }
  const service = summaryService({}, { getLlm: () => llm, defaultModel: () => model, getAuxiliaryResolver: resolver })
  const request = reader(service)
  assert.equal((await request('summary', article)).status, 502)
  llm.prepareCall = () => { throw new DOMException('private cancellation', 'AbortError') }
  assert.equal((await request('summary', article)).status, 502)
  const controller = new AbortController()
  llm.prepareCall = () => { controller.abort(); return new Promise(() => {}) }
  assert.equal((await request('summary', article, controller.signal)).status, 504)
  const started = Promise.withResolvers()
  llm.prepareCall = () => { started.resolve(); return new Promise(() => {}) }
  const pending = request('summary', article)
  await started.promise
  t.mock.timers.tick(60_000)
  assert.equal((await pending).status, 504)
  assert.deepEqual(warnings(), [['[miniflux-reader] purpose=summary stage=prepare code=timeout']])
})

test('model selection, credential, direct HTTP and invalid output failures are distinguishable', async t => {
  const warnings = capture(t)
  const pinned = summaryService({ summaryMode: 'model', summaryModel: model }, { getLlm: () => ({ isModelInCatalog: async () => false }) })
  await assert.rejects(pinned.summary(article, summaryScope), { code: 'summary_model_unavailable' })
  const config = { summaryMode: 'deepseek-api' }
  await assert.rejects(summaryService(config).summary(article, summaryScope), { status: 503 })
  const responses = [new Response('private rejection', { status: 429 }), Response.json({ choices: [] })]
  const request = reader(summaryService(config, {
    env: { DEEPSEEK_API_KEY: 'synthetic-secret' }, fetchImpl: () => responses.shift(),
  }))
  assert.equal((await request('summary', article)).status, 503)
  assert.equal((await request('summary', article)).status, 502)
  assert.deepEqual(warnings(), [
    ['[miniflux-reader] purpose=summary stage=model code=unavailable'],
    ['[miniflux-reader] purpose=summary stage=credential code=failed'],
    ['[miniflux-reader] purpose=summary stage=direct code=rate_limit'],
    ['[miniflux-reader] purpose=summary stage=direct code=invalid_response'],
  ])
})

test('invalid host output logs only its classification, never the output or reasoning', async t => {
  const warnings = capture(t)
  const llm = { prepareCall: () => ({ async *stream() {
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'private thoughts' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } }) }
  const request = reader(summaryService({}, { getLlm: () => llm, defaultModel: () => model, getAuxiliaryResolver: resolver }))
  assert.equal((await request('summary', article)).status, 502)
  assert.deepEqual(warnings(), [['[miniflux-reader] purpose=summary stage=stream code=invalid_response']])
})

test('request deadlines warn, but successful page-size recovery and shutdown stay quiet', async t => {
  const warnings = capture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers()
  const service = summaryService({}, { fetchImpl: (url, { signal }) => {
    const limit = new URL(url).searchParams.get('limit')
    if (limit === '2') return new Response(null, { headers: { 'content-length': '3000000' } })
    if (limit === '1') return Response.json({ entries: [], total: 0 })
    started.resolve()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  } })
  const request = reader(service)
  assert.equal((await request('entries?limit=2')).status, 200)
  const pending = request('categories')
  await started.promise
  t.mock.timers.tick(15_000)
  assert.equal((await pending).status, 504)
  service.dispose()
  assert.equal((await request('feeds')).status, 503)
  assert.deepEqual(warnings(), [['[miniflux-reader] purpose=categories stage=request code=timeout']])
})

test('summary admission warns only on service failure, not stale scope, invalid input or disposal', async t => {
  const warnings = capture(t)
  const llm = { prepareCall: () => new Promise(() => {}) }
  const service = summaryService({}, { getLlm: () => llm, defaultModel: () => model, getAuxiliaryResolver: resolver })
  await assert.rejects(service.summary({}, summaryScope), { status: 400 })
  await assert.rejects(service.summary(article, { accountScope: 'stale' }), { status: 409 })
  const first = assert.rejects(service.summary(article, summaryScope), { status: 504 })
  const second = assert.rejects(service.summary(article, summaryScope), { status: 504 })
  assert.equal((await reader(service)('summary', article)).status, 503)
  service.dispose()
  await Promise.all([first, second])
  await assert.rejects(summaryService({ summaryMode: 'private-mode' }).summary(article, summaryScope), { status: 503 })
  assert.deepEqual(warnings(), [
    ['[miniflux-reader] purpose=summary stage=admission code=busy'],
    ['[miniflux-reader] purpose=summary stage=admission code=invalid_mode'],
  ])
})
