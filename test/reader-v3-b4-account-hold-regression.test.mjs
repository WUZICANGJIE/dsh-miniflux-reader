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
import { host, ROUTES_AREA, resetFixture } from './fixtures/reader.mjs'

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

const unknown = body => ({ scope:body, unread_before:3, sent:true, uncertain:true,
  remaining_unread:null, newer_unread:null, outcome:'unknown' })
const awaitRows = () => settleUntil(() => mounted.$('[data-entry-id="103"]'), 'rows after scope change')
const cycle = async field => {
  await settle(() => host.state[field].set('synthetic-other'))
  await awaitRows()
  await settle(() => host.state[field].set(field === 'profile' ? 'default' : null))
  await awaitRows()
}
const assertHeldWithoutClickWrite = async label => {
  const before = writeCalls(library.fixture).length
  const held = !!holdBanner()
  await settle(() => click(mounted.$('[data-entry-id="103"]')))
  await settleUntil(() => mounted.$('[data-region="article"]').textContent.includes('Body of 103'), 'reading remains available')
  assert.deepEqual({held, writes:writeCalls(library.fixture).slice(before).map(c => c.bare)},
    {held:true, writes:[]}, label)
  assert.equal(mounted.$('[data-action="mark-all-read"]').disabled, true)
}
for (const field of ['connectionId','profile']) it(`unknown bulk survives ${field} A-B-A`, async () => {
  await mountReader(unknown)
  await markAll()
  await settleUntil(() => holdBanner(), 'initial unknown hold')
  await cycle(field)
  await assertHeldWithoutClickWrite('scope return is not evidence of remote cancellation')
})
it('same registration page remount retains unknown account hold', async () => {
  await mountReader(unknown); await markAll()
  await settleUntil(() => holdBanner(), 'initial hold')
  const render = harness.registered.find(c => c.area === ROUTES_AREA).render
  await mounted.unmount(); mounted = await mount(render()); await awaitRows()
  await assertHeldWithoutClickWrite('page dispose is not remote cancellation')
})
for (const mode of ['scope-return','page-dispose']) it(`late unknown after ${mode} fences original account`, async () => {
  await mountReader(() => deferred(undefined)); await markAll()
  await settleUntil(() => bulkCalls(library).length === 1, 'request accepted by synthetic transport')
  const pending = library.fixture.pending[0]
  pending.value = unknown(bulkCalls(library)[0].opts.body)
  if (mode === 'scope-return') await cycle('connectionId')
  else { await mounted.unmount(); mounted = null }
  await settle(() => library.fixture.flush())
  if (!mounted) { mounted = await mount(harness.registered.find(c => c.area === ROUTES_AREA).render()); await awaitRows() }
  await assertHeldWithoutClickWrite('late unknown belongs to original account, even if old page is gone')
})
it('message-only prefix is not authoritative definitely-unsent evidence', async () => {
  await mountReader(() => { throw new Error('Nothing was marked read. Synthetic transport message only.') })
  await markAll()
  await assertHeldWithoutClickWrite('rejected Promise without body.detail must fail closed')
})
it('authoritative unsent detail remains a normal refusal without account hold', async () => {
  await mountReader(() => { throw notSent('Queue busy.') })
  await markAll()
  await settleUntil(() => notice()?.getAttribute('data-bulk-outcome') === 'refused', 'definite refusal')
  assert.equal(holdBanner(), null)
  await settle(() => click(mounted.$('[data-entry-id="103"]')))
  await settleUntil(() => writeCalls(library.fixture).some(c => c.bare === '/entries/status'), 'unaffected normal manual write')
})
