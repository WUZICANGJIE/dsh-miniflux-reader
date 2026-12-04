/**
 * Stage B2 - scoped Mark all read (frontend). Bounded synthetic REST only: the bulk route answers
 * exactly the shape `apply_mark_all_read` returns. One explicit, confirmed collection
 * (feed > category > all feeds), ONE PUT, canonical state only from read-back GETs, and any
 * unknown outcome holds every further write in the account.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { click } from './fixtures/dom.mjs'
import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import { ROUTES_AREA, resetFixture } from './fixtures/reader.mjs'

import plugin, { internals } from './fixtures/reader.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { createContextFixture, deferred, until } from './fixtures/rest.mjs'

const BULK = '/entries/mark-all-read'
const NOT_SENT = 'Nothing was marked read.'
const A = { connectionId: null, profile: 'default' }
const B = { connectionId: 'remote-1', profile: 'default' }

/** The backend's answer for a settled bulk: everything unread in the synthetic server is read. */
const applyAll = (library, extra = {}) => body => {
  const unread = [...library.server.values()].filter(e => e.status === 'unread')
  unread.forEach(e => { e.status = 'read' })
  return { scope: body, unread_before: unread.length, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied', ...extra }
}
const bulkCalls = library => writeCalls(library.fixture).filter(c => c.bare === BULK)
const notSent = detail => Object.assign(new Error('HTTP 503'), { body: { detail: `${NOT_SENT} ${detail}` } })

let mounted, harness, library
beforeEach(() => resetFixture())
afterEach(async () => {
  if (mounted) await mounted.unmount()
  mounted = null
  harness && harness.cleanup()
  harness = null
})

async function mountReader(answer) {
  library = createLibrary({ count: 3, newest: 103 })
  library.fixture.on(BULK, (query, call) => (answer || applyAll(library))(call.opts.body, call))
  harness = createContextFixture(library.rest)
  plugin.register(harness.ctx)
  mounted = await mount(harness.registered.find(c => c.area === ROUTES_AREA).render())
  await settleUntil(() => mounted.$('[data-entry-id="103"]'), 'rows')
}
const markAll = () => settle(() => click(mounted.$('[data-action="mark-all-read"]')))
const notice = () => mounted.$('[data-bulk-outcome]')
const holdBanner = () => mounted.$('[data-bulk-hold]')

async function setup(answer, options = {}) {
  const lib = createLibrary({ count: 5, newest: 100 })
  if (answer !== null) lib.fixture.on(BULK, (query, call) => (answer || applyAll(lib))(call.opts.body, call))
  let live = A
  const store = internals.createReaderStore({ rest: lib.rest, scope: () => live, autoRead: 'off', isVisible: () => true, ...options })
  await store.init()
  return { library: lib, store, setLive: value => { live = value } }
}

for (const [outcome, remaining] of [['applied',0], ['mismatch',1]]) {
  it(`settled ${outcome} with nullable newer count is not an unknown mutation`, async () => {
    const { library: lib, store } = await setup(body => ({
      scope: body, unread_before: 5, sent: true, uncertain: false,
      remaining_unread: remaining, newer_unread: null, outcome
    }))
    try {
      const result = await store.markAllRead(store.captureMarkAll())
      assert.equal(result.status, outcome, 'null is uncertain count, not uncertain write outcome')
      assert.equal(result.newer, null)
      assert.equal(store.getState().bulkHold, null) // seed called getSnapshot(); the reader store exposes getState()
      await store.setRead(100, false)
      assert.ok(writeCalls(lib.fixture).some(c => c.bare === '/entries/status'),
        'settled receipt with unknown numeric newer count must not fence follow-up manual writes')
    } finally { store.dispose() }
  })
}
// B3 strictness controls: only an EXPLICIT null newer count on a settled receipt is accepted.
for (const [name, fields] of [
  ['missing newer count', { remaining_unread: 0, outcome: 'applied' }],
  ['string newer count', { remaining_unread: 0, newer_unread: '1', outcome: 'applied' }],
  ['negative newer count', { remaining_unread: 0, newer_unread: -1, outcome: 'applied' }],
  ['null remaining count', { remaining_unread: null, newer_unread: null, outcome: 'mismatch' }],
  ['null newer on nothing', { sent: false, unread_before: 0, remaining_unread: 0, newer_unread: null, outcome: 'nothing' }],
  ['null newer but uncertain', { uncertain: true, remaining_unread: 0, newer_unread: null, outcome: 'applied' }]
]) {
  it(`${name} still holds the account`, async () => {
    const { store } = await setup(body => ({ scope: body, unread_before: 5, sent: true, uncertain: false, ...fields }))
    try {
      assert.equal((await store.markAllRead(store.captureMarkAll())).status, 'uncertain')
      assert.ok(store.getState().bulkHold)
    } finally { store.dispose() }
  })
}

it('nullable newer count settles quietly without an account hold', async () => {
  await mountReader(body => ({ scope: body, unread_before: 3, sent: true, uncertain: false,
    remaining_unread: 0, newer_unread: null, outcome:'applied' }))
  await markAll()
  await settleUntil(() => writeCalls(library.fixture).some(c => c.bare === BULK) &&
    mounted.$('[data-action="mark-all-read"]').getAttribute('aria-busy') === null, 'settled')
  assert.equal(holdBanner(), null)
  assert.equal(notice(), null)
  assert.equal(mounted.$('[data-action="mark-all-read"]').disabled, false, 'not held')
})
