import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { createAdapter } from '../src/client/adapter.js'
import { createDiscuss } from '../src/client/discuss.js'
import { internals as reader } from './fixtures/reader.mjs'

function fixture({ draft = '', attachments = [], phase = 'plain', ready = Promise.resolve(), initialization = 'applied' } = {}) {
  const retained = Promise.withResolvers()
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
      retain: () => {
        retained.resolve()
        return { binding, ready: ready.then(() => binding), release: () => calls.push('release') }
      },
      binding: () => binding
    },
    conversation: { input: { for: () => input, requestDraftInitialization: (_binding, options) => {
      calls.push(['draft', options]); if (initialization === 'applied') draft = options.prompt; return initialization
    } } },
    uiWorkspace: { openSession: id => calls.push(['open', id]) }
  }
  const api = { scope: 'A', request: async path => {
    assert.equal(path, '/configuration')
    return { account_scope: 'A', account_epoch: 1, discussionWorkspaceId: '' }
  } }
  const discuss = createDiscuss(ctx, { api })
  return { ctx, api, discuss, calls, navigation, retained: retained.promise, getDraft: () => draft }
}

test('Discuss creates an independent session and fills once, then navigates without sending', async () => {
  const f = fixture()
  const result = await f.discuss({}, { prompt: 'Article context\n\nMy question: ' })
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
  await f.discuss({}, { prompt: 'article' })
  assert.deepEqual(f.calls[0], ['create', { workspaceId: 'older' }])
})

function pinned() {
  const f = fixture()
  const items = [
    { workspaceId: 'recent', title: 'Same', sessionIds: ['active'], createdAt: '2026-11-01', path: '/new' },
    { workspaceId: 'pinned', title: 'Same', sessionIds: [], createdAt: '2026-01-01', path: '/chosen' },
  ]
  f.ctx.workspaces.list.getSnapshot = () => ({ phase: 'ready', state: 'idle', items })
  f.ctx.sessions.list.getSnapshot = () => ({ phase: 'ready', byId: { active: { updatedAt: Date.now() } } })
  f.ctx.workspaces.checkResources = async resources => {
    assert.deepEqual(resources, [{ kind: 'dir', path: '/chosen' }])
    return true
  }
  f.ctx.workspaces.unavailableDirectories = { getSnapshot: () => new Set() }
  f.api.request = async () => ({ account_scope: 'A', account_epoch: 1, discussionWorkspaceId: 'pinned' })
  return { ...f, items }
}

// Exercise the real route, credential resolution and adapter before the next account poll.
async function scopedDiscussion(t) {
  const f = pinned()
  const routes = [], requests = []
  const state = { key: 'synthetic-key-a', pin: 'recent', descriptions: 0 }
  apply({
    credentials: {
      resolve: async () => {
        if (state.failure) throw new Error('credential unavailable')
        const value = state.key
        await state.duringResolve?.()
        return { value }
      },
      describe: async () => { state.descriptions++; return { configured: !!state.key, writable: true } },
    },
    connection: { fetch: { register: route => { routes.push(route); return () => {} } } },
    effect: fn => t.after(fn()),
  }, { baseUrl: 'https://reader.test', apiKeyEnv: { get: () => state.ref || 'FIXTURE' }, discussionWorkspaceId: { get: () => state.pin } })
  const fetchImpl = async (path, init) => {
    const request = new Request('http://localhost/' + path, init)
    requests.push(request)
    state.beforeRead?.()
    const response = await routes.find(route => route.path === '/' + path).fetch(request)
    state.lastStatus = response.status
    return response
  }
  const scope = (await createAdapter({ fetchImpl }).request('/status')).account_scope
  let seen = scope
  const current = () => seen === scope
  const api = createAdapter({ scope, fetchImpl, current, onScopeChange: next => { seen = next } })
  await api.request('/status')
  requests.length = 0
  const discuss = createDiscuss(f.ctx, { api, isScopeCurrent: current })
  return { ...f, scope, state, requests, other: createAdapter({ fetchImpl }), start: () => discuss({}, { prompt: 'A article' }) }
}

for (const [scenario, change] of [
  ['replaced', { key: 'synthetic-key-b' }], ['cleared', { key: '' }], ['unreadable', { failure: true }],
]) test(`Discuss refuses a pin read after credentials are ${scenario} before polling`, async t => {
  const f = await scopedDiscussion(t)
  f.state.beforeRead = () => Object.assign(f.state, { pin: 'pinned' }, change)
  await assert.rejects(f.start())
  assert.deepEqual(f.calls, [])
  assert.equal(f.getDraft(), '')
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].headers.get('X-Miniflux-Scope'), f.scope)
  assert.equal(f.state.lastStatus, 409)
})

test('a same-account pin change before the scoped read uses the new workspace', async t => {
  const f = await scopedDiscussion(t)
  f.state.beforeRead = () => { f.state.pin = 'pinned' }
  assert.equal((await f.start()).status, 'prepared')
  assert.equal(f.requests[0].headers.get('X-Miniflux-Scope'), f.scope)
  assert.deepEqual(f.calls[0], ['create', { workspaceId: 'pinned' }])
  assert.equal(f.getDraft(), 'A article')
  assert.equal(f.requests.length, 3, 'one scoped read per boundary: selection, directory check, draft')
  assert.equal(f.state.descriptions, 0, 'Discuss does not need the Settings credential metadata')
})

test('Discuss rejects absent or mismatched identity even on HTTP 200 without a prior poll', async () => {
  for (const [scope, returned] of [['A', undefined], ['A', 'B'], ['A', 'unconfigured'], ['', 'A'], ['unconfigured', 'unconfigured']]) {
    const f = fixture()
    const api = createAdapter({ scope, fetchImpl: async () => Response.json({
      account_scope: returned, account_epoch: 1, discussionWorkspaceId: '',
    }) })
    await assert.rejects(createDiscuss(f.ctx, { api })({}, { prompt: 'A article' }), { code: 'workspace-settings-failed' })
    assert.deepEqual(f.calls, [])
  }
})

test('a credential change during the directory check prevents session creation without polling', async t => {
  const f = await scopedDiscussion(t)
  f.state.pin = 'pinned'
  f.ctx.workspaces.checkResources = async () => { f.state.key = 'synthetic-key-b'; return true }
  await assert.rejects(f.start())
  assert.deepEqual(f.calls, [])
  assert.equal(f.getDraft(), '')
})

test('credential loss during editor preparation releases the empty session without inserting or opening', async t => {
  const f = await scopedDiscussion(t)
  f.state.pin = ''
  const ready = Promise.withResolvers()
  const retain = f.ctx.sessions.retain
  f.ctx.sessions.retain = (...args) => {
    const ref = retain(...args)
    return { ...ref, ready: ready.promise.then(() => ref.binding) }
  }
  const pending = f.start()
  await f.retained
  f.state.key = ''
  ready.resolve()
  await assert.rejects(pending)
  assert.deepEqual(f.calls, [['create', { workspaceId: 'recent' }], 'release'])
  assert.equal(f.getDraft(), '')
})

test('the pre-create read refuses a credential reference replaced while resolving its old value', async t => {
  const f = await scopedDiscussion(t)
  f.state.pin = 'pinned'
  f.ctx.workspaces.checkResources = async () => {
    let reads = 0
    f.state.duringResolve = () => {
      if (++reads === 2) Object.assign(f.state, { key: 'synthetic-key-b', ref: 'OTHER_KEY', pin: 'recent' })
    }
    return true
  }
  await assert.rejects(f.start())
  assert.equal(f.state.ref, 'OTHER_KEY')
  assert.deepEqual(f.calls, [])
})

test('a host-observed A-B-A during the directory check invalidates the original Discuss', async t => {
  const f = await scopedDiscussion(t)
  f.state.pin = 'pinned'
  f.ctx.workspaces.checkResources = async () => {
    f.state.key = 'synthetic-key-b'
    assert.notEqual((await f.other.request('/status')).account_scope, f.scope)
    f.state.key = 'synthetic-key-a'
    return true
  }
  await assert.rejects(f.start())
  assert.deepEqual(f.calls, [])
})

for (const yieldTicks of [1, 2]) test(`Discuss workspace read pins epoch before microtask continuation (yields=${yieldTicks})`, async t => {
  const f = await scopedDiscussion(t)
  f.state.pin = 'pinned'
  const pending = f.start()
  for (let i = 0; i < yieldTicks; i += 1) await Promise.resolve()
  f.state.key = 'synthetic-key-b'
  const bStatus = f.other.request('/status')
  f.state.key = 'synthetic-key-a'
  const aStatus = f.other.request('/status')
  assert.notEqual((await bStatus).account_scope, f.scope)
  assert.equal((await aStatus).account_scope, f.scope)
  await assert.rejects(pending)
  assert.equal(f.state.lastStatus, 409)
  assert.deepEqual(f.calls, [])
})

test('Discuss rejects delayed first credential resolution after A -> B -> A', async t => {
  const f = await scopedDiscussion(t)
  f.state.pin = 'pinned'
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.state.duringResolve = () => {
    f.state.duringResolve = null
    entered.resolve()
    return release.promise
  }
  const pending = f.start()
  await entered.promise
  f.state.key = 'synthetic-key-b'
  assert.notEqual((await f.other.request('/status')).account_scope, f.scope)
  f.state.key = 'synthetic-key-a'
  assert.equal((await f.other.request('/status')).account_scope, f.scope)
  release.resolve()
  await assert.rejects(pending)
  assert.equal(f.state.lastStatus, 409)
  assert.deepEqual(f.calls, [])
  assert.equal(f.getDraft(), '')
})

test('the unscoped Settings adapter can still configure a missing credential after a status read', async t => {
  const f = await scopedDiscussion(t)
  await f.other.request('/status')
  f.state.key = ''
  const view = await f.other.request('/configuration')
  assert.equal(f.requests.at(-1).headers.has('X-Miniflux-Scope'), false)
  assert.equal(view.namespace, 'miniflux-reader')
  assert.deepEqual(view.credential, { configured: false, writable: true })
  assert.equal(view.discussionWorkspaceId, 'recent')
  assert.equal(view.account_scope, undefined)
})

test('Discuss pins the saved ID despite duplicate titles and recent chats, and rereads it on every click', async () => {
  const f = pinned()
  const chats = new Map([['active', 'existing draft']])
  f.ctx.sessions.create = async options => {
    f.calls.push(['create', options])
    const id = `chat-${chats.size}`
    chats.set(id, '')
    return id
  }
  const bindings = new Map()
  f.ctx.sessions.binding = id => bindings.get(id)
  f.ctx.sessions.retain = id => {
    const binding = { sessionId: id, ctx: { id } }
    bindings.set(id, binding)
    return { binding, ready: Promise.resolve(binding), release() {} }
  }
  f.ctx.conversation.input.for = ({ id }) => ({ focus() {}, state: { getSnapshot: () => ({
    draft: chats.get(id), attachmentIds: [], phase: 'plain',
  }) } })
  f.ctx.conversation.input.requestDraftInitialization = ({ sessionId: id }, { prompt, whenDraftExists }) => {
    assert.equal(whenDraftExists, 'keep')
    assert.equal(chats.get(id), '')
    chats.set(id, prompt)
    return 'applied'
  }
  await f.discuss({}, { prompt: 'one' })
  f.items[1].title = 'Renamed'
  await f.discuss({}, { prompt: 'two' })
  f.api.request = async () => ({ account_scope: 'A', account_epoch: 1, discussionWorkspaceId: '' })
  await f.discuss({}, { prompt: 'three' })
  assert.deepEqual(f.calls.filter(([method]) => method === 'create').map(([, options]) => options),
    [{ workspaceId: 'pinned' }, { workspaceId: 'pinned' }, { workspaceId: 'recent' }])
  assert.deepEqual([...chats.values()], ['existing draft', 'one', 'two', 'three'])
})

test('a missing, invalid or failed preference read never means recent', async () => {
  for (const response of [{}, { discussionWorkspaceId: null }, { discussionWorkspaceId: 5 }, new Error('private')]) {
    const f = pinned()
    f.api.request = async () => { if (response instanceof Error) throw response; return { account_scope: 'A', account_epoch: 1, ...response } }
    await assert.rejects(f.discuss({}, { prompt: 'article' }), { code: 'workspace-settings-failed' })
    assert.deepEqual(f.calls, [])
  }
})

test('a deleted or unavailable pin cannot create a session, even when a namesake remains', async () => {
  for (const change of [
    f => f.items.pop(),
    f => { f.ctx.workspaces.list.getSnapshot = () => ({ phase: 'ready', state: 'error', items: f.items }) },
    f => { f.ctx.workspaces.checkResources = async () => false },
    f => { f.ctx.workspaces.checkResources = async () => { throw new Error('refused') } },
    f => { f.ctx.workspaces.unavailableDirectories.getSnapshot = () => new Set(['/chosen']) },
    f => { f.ctx.workspaces.checkResources = async () => { f.items.pop(); return true } },
    f => { f.ctx.workspaces.checkResources = async () => { f.items[1].path = '/moved'; return true } },
  ]) {
    const f = pinned()
    change(f)
    await assert.rejects(f.discuss({}, { prompt: 'article' }), { code: 'workspace-unavailable' })
    assert.deepEqual(f.calls, [])
  }
})

test('navigation during a pinned workspace check cancels before session creation', async () => {
  const f = pinned()
  f.ctx.workspaces.checkResources = async () => { f.navigation.abort(); return true }
  await assert.rejects(f.discuss({}, { prompt: 'article' }), { code: 'cancelled' })
  assert.deepEqual(f.calls, [])
})

test('a host-side deletion racing session creation reports the pin without retrying', async () => {
  const f = pinned()
  f.ctx.sessions.create = async options => {
    f.calls.push(['create', options])
    throw Object.assign(new Error('private host detail'), { rpcError: { code: 'workspace/not-found' } })
  }
  await assert.rejects(f.discuss({}, { prompt: 'article' }), { code: 'workspace-unavailable' })
  assert.deepEqual(f.calls, [['create', { workspaceId: 'pinned' }]])
})

test('removal while the new editor opens keeps the article out of a detached session', async () => {
  const f = pinned()
  const retain = f.ctx.sessions.retain
  f.ctx.sessions.retain = (...args) => {
    const reference = retain(...args)
    f.items.pop()
    return reference
  }
  await assert.rejects(f.discuss({}, { prompt: 'article' }), { code: 'workspace-unavailable' })
  assert.deepEqual(f.calls, [['create', { workspaceId: 'pinned' }], 'release'])
  assert.equal(f.getDraft(), '')
})

test('Discuss reports unavailable workspaces before creating a gated empty chat', async () => {
  for (const phase of ['pending', 'ready']) {
    const f = fixture()
    f.ctx.workspaces.list.getSnapshot = () => ({ phase, items: [] })
    await assert.rejects(f.discuss({}, { prompt: 'article' }), /workspace/i)
    assert.deepEqual(f.calls, [])
  }
})

test('Discuss preserves unexpected drafts and attachments', async () => {
  for (const options of [{ draft: 'my draft' }, { attachments: ['image'] }]) {
    const f = fixture(options)
    await assert.rejects(f.discuss({}, { prompt: 'article' }), /already contains/)
    assert.equal(f.calls.some(x => Array.isArray(x) && x[0] === 'draft'), false)
    assert.equal(f.calls.at(-1), 'release')
  }
})

test('Discuss waits for the retained editor generation and ignores a superseded navigation', async () => {
  let resolve
  const ready = new Promise(r => { resolve = r })
  const f = fixture({ ready })
  const promise = f.discuss({}, { prompt: 'article' })
  await f.retained
  f.navigation.abort()
  resolve()
  await assert.rejects(promise, /cancelled/)
  assert.equal(f.getDraft(), '')
  assert.equal(f.calls.some(x => Array.isArray(x) && x[0] === 'open'), false)
})

test('Discuss refuses a blocked editor and never overwrites it', async () => {
  const f = fixture({ initialization: 'blocked' })
  await assert.rejects(f.discuss({}, { prompt: 'article' }), /could not accept/)
  assert.equal(f.getDraft(), '')
})

test('account A-B-A invalidates the original pending Discuss', async () => {
  let resolve
  const f = fixture({ ready: new Promise(r => { resolve = r }) })
  let epoch = 1
  const discussion = createDiscuss(f.ctx, { api: f.api, isScopeCurrent: () => epoch === 1 })({}, { prompt: 'A article' })
  await f.retained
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
    const controller = reader.createHandoffController({ getScope: () => 'A', discuss: f.discuss })
    try {
      const result = await controller.start({ kind: 'discuss', article, scopeKey: 'A' })
      assert.equal(result.status, 'fallback', reason)
      assert.equal(result.reason, reason)
      if (reason === 'draft-not-empty') assert.equal(f.getDraft(), options.draft || '')
      if (reason.includes('workspace') || reason === 'unsupported-host') assert.deepEqual(f.calls, [])
    } finally { controller.dispose() }
  }
})
