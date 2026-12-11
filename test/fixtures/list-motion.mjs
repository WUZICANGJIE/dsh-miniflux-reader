// Shared mounted replay. The host supplies the real reader, a 352px viewport and a recording transport.
// The native-scroll fixture drives input and frames; no timing or smoothness is inferred here.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settle } from './mount.mjs'

export function listMotionContract(setup) {
  test('motion: buffer the partially visible last row without shifting early', async () => {
    const { root, program, writes } = await setup()
    const first = () => Number(root.querySelector('[data-entry-row]').getAttribute('data-row-index'))
    await program(6 * 88)
    assert.equal(first(), 0, 'two complete rows of buffer remain')
    await program(6 * 88 + 1)
    assert.equal(first(), 4, 'partial row counts; leave two rows behind while moving forward')
    await program(5 * 88)
    assert.ok(first() <= 3, 'restore the buffer when reversing')
    assert.deepEqual(writes(), [])
  })

  test('motion: a slow notch and a fast sweep write only previously exposed IDs', async () => {
    const { native, ticks, delay, writes } = await setup()
    await native.wheel(88); await ticks(); await delay()
    assert.deepEqual(writes(), [{ entry_ids: [10000], status: 'read' }])
    await native.wheel(880); await ticks(); await delay()
    assert.deepEqual(writes().slice(1), [{ entry_ids: [9999, 9998, 9997, 9996], status: 'read' }])
  })

  test('motion: touch inertia does not grant reads to articles that only flash by', async () => {
    const { native, ticks, delay, writes } = await setup()
    await native.touchStart(300); await native.touchMove(212); await ticks(2)
    await native.touchEnd({ fling: 704 }); await ticks(); await delay()
    assert.deepEqual(writes(), [{ entry_ids: [10000, 9999, 9998, 9997, 9996], status: 'read' }])
  })

  test('motion: cancelled input and remount at saved offset are not read gestures', async () => {
    const { root, native, program, remount, ticks, delay, writes } = await setup()
    const cancel = e => e.preventDefault()
    root.parentElement.addEventListener('wheel', cancel)
    const e = await native.wheel(176)
    assert.ok(e.defaultPrevented)
    root.parentElement.removeEventListener('wheel', cancel)
    await program(176); await delay()
    const resumed = await remount()
    assert.equal(resumed.scrollTop, 176)
    await delay()
    assert.deepEqual(writes(), [])
    await native.wheel(88); await ticks(); await delay()
    assert.deepEqual(writes(), [{ entry_ids: [9998], status: 'read' }])
  })

  test('motion: explicit unread wins over an automatic candidate awaiting dispatch', async () => {
    const { native, store, ticks, delay, writes } = await setup()
    await native.wheel(88); await ticks()
    assert.equal(store.getScrollBounds().candidates, 1)
    await settle(() => store.setRead(10000, false))
    await delay()
    assert.deepEqual(writes(), [{ entry_ids: [10000], status: 'unread' }])
  })

  test('motion: off skips gesture tracking and geometry probes, but still renders and pages', async () => {
    const { store, native, root, program, ticks, delay, writes } = await setup()
    await settle(() => store.setAutoRead('off')); await ticks()
    const gestures = ['wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'keydown']
    assert.deepEqual(root._listeners.filter(l => gestures.includes(l.type)).map(l => l.type), [])
    const rect = root.getBoundingClientRect.bind(root)
    let probes = 0
    root.getBoundingClientRect = () => { probes++; return rect() }
    await native.touchStart(900); await native.touchMove(196); await native.touchEnd(); await ticks()
    assert.equal(probes, 0)
    assert.equal(root.scrollTop, 704)
    assert.ok(root.querySelector('[data-row-index="11"]'))
    assert.ok(!root.querySelector('[data-row-index="0"]'), 'the window advanced while tracking was off')
    await program(20 * 88); await ticks()
    assert.equal(store.getState().entries.length, 50)
    assert.equal(store.getScrollBounds().seen, 0)
    await settle(() => store.setAutoRead('scroll')); await ticks(); await delay()
    assert.deepEqual(writes(), [], 're-enabling must not retroactively read rows')
    await native.wheel(88); await ticks(); await delay()
    assert.deepEqual(writes(), [{ entry_ids: [9980], status: 'read' }])
  })
}
