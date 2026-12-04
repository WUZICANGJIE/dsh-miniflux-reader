import test from 'node:test'
import assert from 'node:assert/strict'
import { createDiscuss } from '../src/client/discuss.js'
import { internals as reader } from './fixtures/reader.mjs'

function fixture({ draft = '', attachments = [], phase = 'plain', ready = Promise.resolve(), initialization = 'applied' } = {}) {
  const calls = []
  const binding = { sessionId: 'new', ctx: {} }
  const generation = {}
  const navigation = new AbortController()
  const input = { state: { getSnapshot: () => ({ draft, attachmentIds: attachments, phase }) }, focus: () => calls.push('focus') }
  const ctx = {
    connection: { generation: { getSnapshot: () => generation } },
    layout: { beginNavigation: () => navigation.signal },
    workspaces: { list: { getSnapshot: () => ({ phase: 'ready', items: [{ workspaceId: 'workspace', sessionIds: [], createdAt: '2026-11-12' }] }) } },
    sessions: {
      list: { getSnapshot: () => ({ phase: 'ready', byId: {} }) },
      create: async options => { calls.push(['create', options]); return 'new' },
      retain: () => ({ binding, ready: ready.then(() => binding), release: () => calls.push('release') }),
      binding: () => binding
    },
    conversation: { input: { for: () => input, requestDraftInitialization: (_binding, options) => {
      calls.push(['draft', options]); if (initialization === 'applied') draft = options.prompt; return initialization
    } } },
    uiWorkspace: { openSession: id => calls.push(['open', id]) }
  }
  return { ctx, calls, navigation, getDraft: () => draft }
}

test('Discuss creates an independent session and fills once, then navigates without sending', async () => {
  const f = fixture()
  const result = await createDiscuss(f.ctx)({}, { prompt: 'Article context\n\nMy question: ' })
  assert.deepEqual(result, { status: 'prepared', sessionId: 'new' })
  assert.deepEqual(f.calls, [['create', { workspaceId: 'workspace' }], ['draft', { prompt: 'Article context\n\nMy question: ', whenDraftExists: 'keep' }], ['open', 'new'], 'focus', 'release'])
})

test('Discuss uses the most recently used workspace and never reuses an existing session', async () => {
  const f = fixture()
  f.ctx.workspaces.list.getSnapshot = () => ({ phase: 'ready', items: [
    { workspaceId: 'older', sessionIds: ['used'], createdAt: '2026-01-01' },
    { workspaceId: 'newer', sessionIds: [], createdAt: '2026-11-01' }
  ] })
  f.ctx.sessions.list.getSnapshot = () => ({ phase: 'ready', byId: { used: { updatedAt: Date.parse('2026-11-12') } } })
  await createDiscuss(f.ctx)({}, { prompt: 'article' })
  assert.deepEqual(f.calls[0], ['create', { workspaceId: 'older' }])
})

test('Discuss reports unavailable workspaces before creating a gated empty chat', async () => {
  for (const phase of ['pending', 'ready']) {
    const f = fixture()
    f.ctx.workspaces.list.getSnapshot = () => ({ phase, items: [] })
    await assert.rejects(createDiscuss(f.ctx)({}, { prompt: 'article' }), /workspace/i)
    assert.deepEqual(f.calls, [])
  }
})

test('Discuss preserves unexpected drafts and attachments', async () => {
  for (const options of [{ draft: 'my draft' }, { attachments: ['image'] }]) {
    const f = fixture(options)
    await assert.rejects(createDiscuss(f.ctx)({}, { prompt: 'article' }), /already contains/)
    assert.equal(f.calls.some(x => Array.isArray(x) && x[0] === 'draft'), false)
    assert.equal(f.calls.at(-1), 'release')
  }
})

test('Discuss waits for the retained editor generation and ignores a superseded navigation', async () => {
  let resolve
  const ready = new Promise(r => { resolve = r })
  const f = fixture({ ready })
  const promise = createDiscuss(f.ctx)({}, { prompt: 'article' })
  await Promise.resolve()
  f.navigation.abort()
  resolve()
  await assert.rejects(promise, /cancelled/)
  assert.equal(f.getDraft(), '')
  assert.equal(f.calls.some(x => Array.isArray(x) && x[0] === 'open'), false)
})

test('Discuss refuses a blocked editor and never overwrites it', async () => {
  const f = fixture({ initialization: 'blocked' })
  await assert.rejects(createDiscuss(f.ctx)({}, { prompt: 'article' }), /could not accept/)
  assert.equal(f.getDraft(), '')
})

test('account A-B-A invalidates the original pending Discuss', async () => {
  let resolve
  const f = fixture({ ready: new Promise(r => { resolve = r }) })
  let epoch = 1
  const discussion = createDiscuss(f.ctx, { isScopeCurrent: () => epoch === 1 })({}, { prompt: 'A article' })
  await Promise.resolve()
  epoch = 3
  resolve()
  await assert.rejects(discussion, /cancelled/)
  assert.equal(f.getDraft(), '')
})

test('Discuss failures preserve actionable reasons through the real handoff controller', async () => {
  const article = { id: 10, title: 'Story', content: '<p>Stored article.</p>', url: 'https://example.org/story' }
  for (const [reason, options, change] of [
    ['no-workspace', {}, ctx => { ctx.workspaces.list.getSnapshot = () => ({ phase: 'ready', items: [] }) }],
    ['workspace-not-ready', {}, ctx => { ctx.workspaces.list.getSnapshot = () => ({ phase: 'pending', items: [] }) }],
    ['draft-not-empty', { draft: 'Keep my draft' }],
    ['draft-not-empty', { attachments: ['image'] }],
    ['composer-not-ready', { phase: 'busy' }],
    ['composer-not-ready', { initialization: 'blocked' }],
    ['open-failed', {}, ctx => { ctx.uiWorkspace.openSession = () => { throw new Error('Navigation failed') } }],
    ['unsupported-host', {}, ctx => { delete ctx.conversation.input.requestDraftInitialization }]
  ]) {
    const f = fixture(options)
    change?.(f.ctx)
    const controller = reader.createHandoffController({ getScope: () => 'A', discuss: createDiscuss(f.ctx) })
    try {
      const result = await controller.start({ kind: 'discuss', article, scopeKey: 'A' })
      assert.equal(result.status, 'fallback', reason)
      assert.equal(result.reason, reason)
      if (reason === 'draft-not-empty') assert.equal(f.getDraft(), options.draft || '')
      if (reason.includes('workspace') || reason === 'unsupported-host') assert.deepEqual(f.calls, [])
    } finally { controller.dispose() }
  }
})
