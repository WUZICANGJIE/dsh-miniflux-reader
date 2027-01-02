import assert from 'node:assert/strict'
import { test } from 'node:test'
import { click } from './fixtures/dom.mjs'
import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import { ROUTES_AREA, resetFixture } from './fixtures/reader.mjs'
import plugin, { internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
import { createContextFixture } from './fixtures/rest.mjs'

test('a matching but uncertain mutation stays visibly uncertain across matching GET and refuses another write', async () => {
  resetFixture()
  const l = createLibrary({count: 3, newest: 103})
  l.hooks.starred = id => {
    l.server.get(id).starred = true
    return {entry:{id,status:l.server.get(id).status,starred:true},outcome:'applied',uncertain:true}
  }
  const rest = async (path,opts) => {
    const body = await l.rest(path,opts)
    if ((!opts || !opts.method || opts.method==='GET') && path.startsWith('/entries')) {
      if (Array.isArray(body.entries)) body.entries = body.entries.map(e => ({...e,uncertain:e.id===103 && l.server.get(103).starred}))
      else if (body.id === 103) body.uncertain = l.server.get(103).starred
    }
    return body
  }
  const ctx = createContextFixture(rest);plugin.register(ctx.ctx)
  // Keep the clicked/read entry present for matching refresh observations.
  const m = await mount(ctx.registered.find(c=>c.area===ROUTES_AREA).render())
  try {
    await settleUntil(()=>m.$('[data-entry-row="103"]'))
    await settle(()=>click(m.$('[data-value="all"]')))
    const row=()=>m.$('[data-entry-row="103"]')
    await settle(()=>click(row().querySelector('[data-entry-id="103"]')))
    await settleUntil(()=>m.$('[data-region="article"]').textContent.includes('Body of 103'))
    const action=name=>m.$('[data-region="article"]').querySelector(`[data-action="${name}"]`)
    await settle(()=>click(action('toggle-star')))
    await settleUntil(()=>l.writes.length===2)
    await settle()
    assert.ok(row().querySelector('[data-write-uncertain]'),'matching observation incorrectly presented as certain success')
    assert.equal(row().querySelectorAll('[data-action]').length,0)
    assert.ok(action('toggle-read').disabled)
    assert.ok(action('toggle-star').disabled)
    await settle(()=>click(action('toggle-read')))
    await settle(()=>click(action('toggle-star')))
    assert.equal(l.writes.length,2,'uncertain actions sent another write after the initial click-read')
    const refresh=m.$('[aria-label="Refresh"]')
    await settle(()=>click(refresh));await settleUntil(()=>m.$('[data-entry-row="103"]'))
    assert.ok(row().querySelector('[data-write-uncertain]'),'matching GET erased uncertainty')
    await settle(()=>click(row().querySelector('[data-entry-id="103"]')))
    await settleUntil(()=>m.$('[data-region="article"]').textContent.includes('Body of 103'))
    assert.ok(m.$('[data-region="article"]').querySelector('[data-write-uncertain]'))
    assert.ok(action('toggle-read').disabled)
    assert.ok(action('toggle-star').disabled)
  } finally {await m.unmount();ctx.disposers.filter(x=>typeof x==='function').forEach(x=>x());ctx.cleanup()}
})

test('store preserves uncertain flag and refuses queued manual writes without sending',async()=>{
  const l=createLibrary({count:3,newest:103})
  l.hooks.status = body=>({entries:body.entry_ids.map(id=>({id,status:'read',starred:false})),missing:[],outcome:'applied',uncertain:true})
  const s=internals.createReaderStore({rest:l.rest,scope:{profile:'default',connectionId:null}})
  await s.init()
  const first=await s.setRead(103,true)
  assert.equal(first.status,'uncertain')
  assert.equal(s.getState().entries.find(e=>e.id===103).uncertain,true)
  assert.equal((await s.setStarred(103,true)).status,'uncertain')
  assert.equal(l.writes.length,1)
})

test('scroll auto-read excludes quarantined rows but still marks other seen rows',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const l=createLibrary({count:60,newest:1000})
  const rest=async(path,opts)=>{
    const b=await l.rest(path,opts)
    if(Array.isArray(b.entries))b.entries=b.entries.map(e=>({...e,uncertain:e.id===1000}))
    return b
  }
  const s=internals.createReaderStore({rest,scope:{profile:'default'},autoRead:'scroll',isVisible:()=>true})
  await s.init();s.resetScrollEvidence(true);s.noteExposed(1000);s.noteExposed(999)
  s.noteScrollCrossings([1000,999],s.getState().queryGeneration)
  t.mock.timers.tick(200)
  for(let i=0;i<20;i++)await Promise.resolve()
  assert.deepEqual(l.writes[0].body.entry_ids,[999])
  s.dispose()
})
