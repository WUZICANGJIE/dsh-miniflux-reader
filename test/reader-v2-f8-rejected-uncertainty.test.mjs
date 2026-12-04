import assert from 'node:assert/strict'
import {test} from 'node:test'
import plugin,{internals} from './fixtures/reader.mjs'
import {createLibrary} from './fixtures/library.mjs'
import {mount,settle,settleUntil} from './fixtures/mount.mjs'
import {click} from './fixtures/dom.mjs'
import {createContextFixture} from './fixtures/rest.mjs'
import {ROUTES_AREA,resetFixture} from './fixtures/reader.mjs'

test('independent: genuinely queued cross-field retry never sends after uncertain first response',async()=>{
 const l=createLibrary({count:3,newest:103});let release;let started=false
 const rest=async(path,opts)=>{
  if(path==='/entries/103/starred'){started=true;await new Promise(r=>release=r)}
  return l.rest(path,opts)
 }
 l.hooks.starred=id=>({entry:{id,status:'unread',starred:true},outcome:'applied',uncertain:true})
 const s=internals.createReaderStore({rest,scope:{profile:'default'}});await s.init()
 const first=s.setStarred(103,true);await settleUntil(()=>started)
 const queued=s.setRead(103,true);release()
 assert.equal((await first).status,'uncertain');assert.equal((await queued).status,'uncertain');assert.equal(l.writes.length,1)
 l.hooks.starred=null
 assert.equal((await s.setStarred(102,true)).status,'applied');assert.equal(l.writes.length,2)
 s.dispose()
})

test('independent: uncertainty override survives unflagged matching list/article readbacks',async()=>{
 const l=createLibrary({count:3,newest:103})
 l.hooks.starred=id=>{l.server.get(id).starred=true;return {entry:{id,status:'unread',starred:true},outcome:'applied',uncertain:true}}
 const s=internals.createReaderStore({rest:l.rest,scope:{profile:'default'}});await s.init()
 assert.equal((await s.setStarred(103,true)).status,'uncertain')
 await s.refresh();assert.equal(s.getState().entries.find(e=>e.id===103).uncertain,true)
 await s.openEntry(103);assert.equal(s.getState().article.uncertain,true)
 assert.equal((await s.setRead(103,true)).status,'uncertain');assert.equal(l.writes.length,1)
 s.dispose()
})

test('independent: flagged GET shows row notice and disables article actions while ordinary controls stay enabled',async()=>{
 resetFixture();const l=createLibrary({count:3,newest:103})
 const rest=async(path,opts)=>{const body=await l.rest(path,opts);if(!opts||!opts.method||opts.method==='GET'){
  if(Array.isArray(body.entries))body.entries=body.entries.map(e=>({...e,uncertain:e.id===103}))
  else if(body.id===103)body.uncertain=true
 }return body}
 const ctx=createContextFixture(rest);plugin.register(ctx.ctx);const m=await mount(ctx.registered.find(c=>c.area===ROUTES_AREA).render())
 try{
  await settleUntil(()=>m.$('[data-entry-row="103"]'))
  const blocked=m.$('[data-entry-row="103"]'),ordinary=m.$('[data-entry-row="102"]')
  assert.ok(blocked.querySelector('[data-write-uncertain]'));assert.equal(blocked.querySelectorAll('[data-action]').length,0)
  await settle(()=>click(ordinary.querySelector('[data-entry-id="102"]')))
  await settleUntil(()=>m.$('[data-region="article"]').textContent.includes('Body of 102'))
  const action=name=>m.$('[data-region="article"]').querySelector(`[data-action="${name}"]`)
  assert.equal(action('toggle-star').disabled,false)
  await settle(()=>click(action('toggle-star')));assert.equal(l.writes.length,2)
  await settle(()=>click(blocked.querySelector('[data-entry-id="103"]')));await settleUntil(()=>m.$('[data-region="article"]').textContent.includes('Body of 103'))
  assert.ok(m.$('[data-region="article"]').querySelector('[data-write-uncertain]'));assert.ok(m.$('[data-region="article"]').querySelector('[data-action="toggle-read"]').disabled)
  assert.ok(action('toggle-star').disabled)
  await settle(()=>click(action('toggle-read')));await settle(()=>click(action('toggle-star')))
  assert.equal(l.writes.length,2,'uncertain entry sent a write after ordinary click-read and star success controls')
 }finally{await m.unmount();ctx.disposers.filter(x=>typeof x==='function').forEach(x=>x());ctx.cleanup()}
})

test('independent: uncertain 504 immediately disables mutation buttons as TRIAL promises',async()=>{
 resetFixture();const l=createLibrary({count:3,newest:103});let quarantined=false
 const rest=async(path,opts)=>{
  if(opts?.method==='PUT'&&path==='/entries/103/starred'){
   quarantined=true
   throw Object.assign(new Error('Change may or may not have been applied.'),{status:504,body:{detail:'Change may or may not have been applied.'}})
  }
  const body=await l.rest(path,opts)
  if(Array.isArray(body.entries))body.entries=body.entries.map(e=>({...e,uncertain:quarantined&&e.id===103}))
  return body
 }
 const ctx=createContextFixture(rest);plugin.register(ctx.ctx);const m=await mount(ctx.registered.find(c=>c.area===ROUTES_AREA).render())
 try{
  await settleUntil(()=>m.$('[data-entry-row="103"]'))
  await settle(()=>click(m.$('[data-entry-id="103"]')))
  await settleUntil(()=>m.$('[data-region="article"]').textContent.includes('Body of 103'))
  const article=m.$('[data-region="article"]')
  await settle(()=>click(article.querySelector('[data-action="toggle-star"]')))
  const row=m.$('[data-entry-row="103"]')
  console.log('ERROR_UI',JSON.stringify({readDisabled:article.querySelector('[data-action="toggle-read"]').disabled,starDisabled:article.querySelector('[data-action="toggle-star"]').disabled,warning:row.querySelector('[data-write-error]')?.textContent,uncertaintyLabel:!!row.querySelector('[data-write-uncertain]')}))
  assert.ok(article.querySelector('[data-action="toggle-read"]').disabled,'TRIAL promises disabled buttons after uncertain timeout, but read button remains enabled')
  assert.ok(article.querySelector('[data-action="toggle-star"]').disabled)
  assert.ok(row.querySelector('[data-write-uncertain]'))
  assert.equal(row.querySelectorAll('[data-action]').length,0)
 }finally{await m.unmount();ctx.disposers.filter(x=>typeof x==='function').forEach(x=>x());ctx.cleanup()}
})

test('independent: uncertain 504 error preserves uncertainty before any refresh and excludes auto-read',async()=>{
 const l=createLibrary({count:60,newest:1000});const writes=[];let quarantined=false
 const rest=async(path,opts)=>{
  if(opts?.method==='PUT'){
   writes.push({path,body:opts.body})
   if(path==='/entries/1000/starred'){
    quarantined=true
    throw Object.assign(new Error('Change may or may not have been applied.'),{status:504,body:{detail:'Change may or may not have been applied.'}})
   }
   if(quarantined&&opts.body.entry_ids?.includes(1000))throw Object.assign(new Error('An earlier change may still finish.'),{status:409,body:{detail:'An earlier change may still finish.'}})
  }
  const b=await l.rest(path,opts);if(Array.isArray(b.entries))b.entries=b.entries.map(e=>({...e,uncertain:quarantined&&e.id===1000}));return b
 }
 const s=internals.createReaderStore({rest,scope:{profile:'default'},autoRead:'page-turn',isVisible:()=>true});await s.init()
 const result=await s.setStarred(1000,true);assert.notEqual(result.status,'applied')
 console.log('AFTER_UNCERTAIN_504',JSON.stringify({entryUncertain:s.getState().entries.find(e=>e.id===1000).uncertain,error:s.getState().writeErrors[1000]}))
 s.noteExposed(1000);s.noteExposed(999);await s.nextPage();await settle()
 console.log('FRONTEND_PUT_ATTEMPTS',JSON.stringify(writes),'ACTUAL_UPSTREAM_MUTATIONS_AFTER_FENCE',l.writes.length)
 assert.equal(writes.length,2);assert.deepEqual(writes[1].body.entry_ids,[999],'potentially-late write target was silently included in auto-read attempt after uncertain 504')
 s.dispose()
})

test('plain SDK/network rejection holds the target across unflagged refresh and detail reads',async()=>{
 const l=createLibrary({count:3,newest:103});let attempts=0
 const rest=async(path,opts)=>{
  if(opts?.method==='PUT'&&path==='/entries/103/starred'){attempts++;throw new Error('Failed to fetch')}
  return l.rest(path,opts)
 }
 const s=internals.createReaderStore({rest,scope:{profile:'default'}});await s.init()
 assert.equal((await s.setStarred(103,true)).status,'error')
 await s.refresh();await s.openEntry(103)
 assert.equal(s.getState().entries.find(e=>e.id===103).uncertain,true)
 assert.equal(s.getState().article.uncertain,true)
 assert.equal((await s.setRead(103,true)).status,'uncertain');assert.equal(attempts,1)
 assert.equal((await s.setStarred(102,true)).status,'applied')
 s.dispose()
})

test('queued cross-field mutation is never dispatched after plain rejection',async()=>{
 const l=createLibrary({count:3,newest:103});let release,started=false;const sent=[]
 const rest=async(path,opts)=>{
  if(opts?.method==='PUT')sent.push(path)
  if(path==='/entries/103/starred'){started=true;await new Promise(r=>release=r);throw new Error('Failed to fetch')}
  return l.rest(path,opts)
 }
 const s=internals.createReaderStore({rest,scope:{profile:'default'}});await s.init()
 const first=s.setStarred(103,true);await settleUntil(()=>started)
 const next=s.setRead(103,true);release();assert.equal((await first).status,'error')
 assert.equal((await next).status,'uncertain');assert.deepEqual(sent,['/entries/103/starred'])
 s.dispose()
})

test('rejected status batch holds every target without guessing canonical states',async()=>{
 const l=createLibrary({count:60,newest:1000})
 const rest=async(path,opts)=>{if(opts?.method==='PUT'&&path==='/entries/status')throw new Error('Failed to fetch');return l.rest(path,opts)}
 const s=internals.createReaderStore({rest,scope:{profile:'default'},autoRead:'page-turn',isVisible:()=>true});await s.init()
 s.noteExposed(1000);s.noteExposed(999);await s.nextPage();await settle();await s.prevPage()
 for(const id of [1000,999]){
  const entry=s.getState().entries.find(e=>e.id===id)
  assert.equal(entry.status,'unread');assert.equal(entry.starred,false);assert.equal(entry.uncertain,true)
  assert.equal((await s.setStarred(id,true)).status,'uncertain')
 }
 assert.equal((await s.setStarred(998,true)).status,'applied');s.dispose()
})

test('local rejection holds are bounded without evicting old uncertain entries',async()=>{
 const l=createLibrary({count:3,newest:103});let attempts=0
 const rest=async(path,opts)=>{if(opts?.method==='PUT'){attempts++;throw new Error('Failed to fetch')}return l.rest(path,opts)}
 const s=internals.createReaderStore({rest,scope:{profile:'default'}});await s.init()
 for(let id=1;id<=256;id++)assert.equal((await s.setStarred(id,true)).status,'error')
 assert.equal((await s.setStarred(257,true)).status,'busy');assert.equal(attempts,256)
 assert.equal((await s.setRead(1,true)).status,'uncertain');assert.equal(attempts,256)
 await s.refresh();assert.equal(s.getState().entries.find(e=>e.id===103).uncertain,true)
 s.dispose()
})
