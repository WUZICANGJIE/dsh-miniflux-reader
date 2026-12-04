/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * Slice F5 — a connection/profile switch must not leak the previous profile's content and
 * must not keep answering with it.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { host, resetFixture } from './fixtures/reader.mjs'

import { internals } from './fixtures/reader.mjs'
import * as data from './fixtures/data.mjs'
import { createRestFixture, deferred, until } from './fixtures/rest.mjs'

const PERSONAL = { connectionId: null, profile: 'default' }
const FAMILY = { connectionId: 'vps-1', profile: 'family' }

describe('F5 profile and connection isolation', () => {
  let fixture
  let store

  beforeEach(async () => {
    resetFixture()
    fixture = createRestFixture()
      .on('/status', { configured: true, base_url: 'https://rss.example.test' })
      .on('/categories', { categories: data.categories })
      .on('/feeds', { feeds: data.feeds })
      .on('/entries', () => data.page([101, 102], 2))
      .on('/entries/101', () => data.article(101, '<p>Personal article body.</p>'))
      .on('/reset', { cleared: true })
    store = internals.createReaderStore({ rest: fixture.rest, scope: () => PERSONAL })
    await store.init()
    await store.openEntry(101)
    fixture.calls.length = 0
  })

  it('tracks the active scope', () => {
    assert.equal(store.getState().scopeKey, internals.scopeKeyOf(PERSONAL))
  })

  it('clears the previous profile content the moment the scope changes', async () => {
    assert.equal(store.getState().article.id, 101)
    const switching = store.setScope(FAMILY)
    const immediately = store.getState()
    assert.deepEqual(immediately.entries, [], 'personal list rows survived the switch')
    assert.equal(immediately.article, null, 'the personal article survived the switch')
    assert.equal(immediately.selectedId, null)
    assert.deepEqual(immediately.categories, [])
    assert.deepEqual(immediately.feeds, [])
    assert.equal(immediately.scopeKey, internals.scopeKeyOf(FAMILY))
    await switching
  })

  it('asks the backend to drop the cached collections for the scope now shown', async () => {
    await store.setScope(FAMILY)
    assert.ok(fixture.paths().includes('/reset'), 'the backend cache was never reset')
    assert.deepEqual(fixture.methods(), ['GET'])
  })

  it('reloads under the new scope', async () => {
    await store.setScope(FAMILY)
    const state = store.getState()
    assert.equal(state.status, 'ready')
    assert.ok(fixture.paths().some(path => path.startsWith('/entries?')))
  })

  it('drops a list response that was in flight when the scope changed', async () => {
    fixture.on('/entries', () => deferred(data.page([777], 1)))
    const stale = store.refresh()
    await until(() => fixture.pending.length === 1, 'the personal list request')
    fixture.on('/entries', () => data.page([555], 1))
    await store.setScope(FAMILY)
    fixture.flush(0)
    await stale
    const ids = store.getState().entries.map(e => e.id)
    assert.ok(!ids.includes(777), 'a personal list response landed under the family profile')
    assert.deepEqual(ids, [555])
  })

  it('drops an article response that was in flight when the scope changed', async () => {
    store.closeArticle()
    fixture.on('/entries/102', () => deferred(data.article(102, '<p>Personal secret.</p>')))
    const stale = store.openEntry(102)
    await until(() => fixture.pending.length === 1, 'the personal article request')
    await store.setScope(FAMILY)
    fixture.flush(0)
    await stale
    assert.equal(store.getState().article, null, 'a personal article landed under the family profile')
    assert.equal(store.getState().selectedId, null)
  })

  it('switching back does not resurrect the other profile content without a fresh read', async () => {
    await store.setScope(FAMILY)
    fixture.on('/entries', () => data.page([555], 1))
    await store.setScope(PERSONAL)
    const ids = store.getState().entries.map(e => e.id)
    assert.deepEqual(ids, [555], 'content was served from a stale in-memory copy')
  })

  it('re-selecting the same scope is a no-op', async () => {
    await store.setScope(PERSONAL)
    assert.deepEqual(fixture.calls, [])
  })

  it('treats the same profile name on a different connection as a different scope', () => {
    assert.notEqual(
      internals.scopeKeyOf({ connectionId: 'vps-1', profile: 'default' }),
      internals.scopeKeyOf({ connectionId: null, profile: 'default' })
    )
  })
})

describe('F5 scope watcher', () => {
  let fixture
  let store
  let calls

  beforeEach(() => {
    resetFixture()
    fixture = createRestFixture()
    calls = []
    store = { setScope: scope => void calls.push(scope), getState: () => ({ scopeKey: 'local/default' }) }
  })

  it('reacts to a focused-profile change', async () => {
    const dispose = internals.createScopeWatcher({ store, state: host.state, activeConnectionId: host.activeConnectionId })
    host.state.profile.set('family')
    await until(() => calls.length > 0, 'a scope update')
    assert.equal(calls.at(-1).profile, 'family')
    dispose()
  })

  it('reacts to a connection change', async () => {
    const dispose = internals.createScopeWatcher({ store, state: host.state, activeConnectionId: host.activeConnectionId })
    host.state.connectionId.set('vps-1')
    await until(() => calls.some(scope => scope.connectionId === 'vps-1'), 'a connection update')
    dispose()
  })

  it('stops reacting once disposed', async () => {
    const dispose = internals.createScopeWatcher({ store, state: host.state, activeConnectionId: host.activeConnectionId })
    dispose()
    calls.length = 0
    host.state.profile.set('other')
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(calls, [])
  })
})
