/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test, afterEach, mock } from 'node:test'
import { jsx } from 'react/jsx-runtime'
import { useSyncExternalStore } from 'react'
import { FakeEvent, setVisibility } from './fixtures/dom.mjs'
import { mount, settle } from './fixtures/mount.mjs'
import { createReaderStore, internals } from './fixtures/reader.mjs'
import { createNativeScroll } from './fixtures/native-scroll.mjs'

// Independent contract harness. Only transport and physical geometry are controlled;
// all exposure, authorization, scheduling, virtual rows and consumers are production.
const hold = () => { let resolve, reject; const promise = new Promise((a,b)=>{resolve=a;reject=b}); return {promise,resolve,reject} }
const entry = id => ({id,title:'Offline '+id,status:'unread',starred:false,feed_title:'Offline',url:'https://example.test/'+id,published_at:'2026-10-01T00:00:00Z'})
let ui, store, root, io, frames = new Map(), seq = 0, h=352, hidden=false, narrow=false, profile='A'
const observers=[]
// Physical CSS I/O: the minimal DOM's default computed style is intentionally empty.
window.getComputedStyle = element => ({ display: 'block', visibility: 'visible', opacity: '1', ...element.style })
window.requestAnimationFrame = cb => { const n=++seq;frames.set(n,cb);return n }
window.cancelAnimationFrame = n=>frames.delete(n)
globalThis.ResizeObserver = class { constructor(cb){this.cb=cb;observers.push(this)} observe(){} disconnect(){this.dead=true} }
const proto=Object.getPrototypeOf(document.createElement('div')), original=proto.getBoundingClientRect
proto.getBoundingClientRect=function(){
 if(this.hasAttribute('data-list-scroller')) return {top:0,bottom:hidden?0:h,height:hidden?0:h,left:0,right:320,width:320}
 if(this.hasAttribute('data-entry-row')) { const top=Number(this.getAttribute('data-row-index'))*88-(root?.scrollTop||0);return {top,bottom:top+88,height:88,left:0,right:320,width:320} }
 return original.call(this)
}
function transport(n){
 const records=[], server=new Map(Array.from({length:n},(_,i)=>[10000-i,entry(10000-i)]));const controls={list:null,write:null,detail:null};
 const rest=async(path,opts={})=>{
  const rec={path,method:opts.method||'GET',body:opts.body};records.push(rec)
  if(opts.method==='PUT') {
   if(controls.write) await controls.write(rec)
   if(path==='/entries/status'){for(const id of opts.body.entry_ids) if(server.has(id))server.get(id).status=opts.body.status;return {outcome:'applied',uncertain:false,missing:[],entries:opts.body.entry_ids.map(id=>({id,status:opts.body.status,starred:false}))}}
   const id=Number(path.split('/')[2]);return {outcome:'applied',uncertain:false,entry:{id,status:server.get(id)?.status||'unread',starred:opts.body.starred}}
  }
  if(path==='/status')return {configured:true}
  if(path==='/feeds')return {feeds:[]};if(path==='/categories')return {categories:[]};if(path==='/reset')return {}
  if(path.startsWith('/entries?')){
   const q=new URLSearchParams(path.split('?')[1]);const rows=[...server.values()].filter(e=>(q.get('view')!=='unread'||e.status==='unread')&&(!q.has('before_entry_id')||e.id<Number(q.get('before_entry_id'))));const body={entries:rows.slice(0,Number(q.get('limit'))).map(e=>({...e})),total:rows.length};
   return controls.list?await controls.list(rec,body):body
  }
  if(controls.detail)await controls.detail(rec)
  const id=Number(path.split('/')[2]);return {...(server.get(id)||entry(id)),content:'<p>Offline body</p>'}
 };return {rest,records,controls,server}
}
const event=(type,props={},target=root)=>{const e=new FakeEvent(type);Object.assign(e,props);target.dispatchEvent(e);return e}
const tick=()=>settle(()=>{const batch=[...frames.values()];frames.clear();for(const cb of batch)cb(0)})
const ticks=async(n=9)=>{for(let i=0;i<n;i++)await tick()}
const delay=(ms=180)=>settle(async()=>{for(let i=0;i<10;i++)await Promise.resolve();mock.timers.tick(ms);for(let i=0;i<10;i++)await Promise.resolve()})
const status=()=>io.records.filter(x=>x.method==='PUT'&&x.path==='/entries/status')
const ids=()=>status().flatMap(x=>x.body.entry_ids)
// The browser scrolls the list natively (native-scroll.mjs plays its part after real input).
// A manual scrollTop assignment remains exclusively a programmatic move.
const native=createNativeScroll({root:()=>root,maxTop:()=>Number.isFinite(root.scrollHeight)?root.scrollHeight-h:Math.max(0,(store.getState().baseIndex+store.getState().entries.length)*88-h)})
async function move(top,props=null){if(props){const {deltaY,...rest}=props;await native.wheel(deltaY,rest)}else await settle(()=>{root.scrollTop=top;event('scroll')});await ticks(props?12:2)}
async function setup(n=200){mock.timers.enable({apis:['setTimeout','Date']});h=352;hidden=false;narrow=false;profile='A';setVisibility('visible');io=transport(n);store=createReaderStore({rest:io.rest,scope:()=>({profile}),isVisible:()=>document.visibilityState==='visible'});await store.init();const actions=internals.createReaderActions({store});function Live(){const state=useSyncExternalStore(store.subscribe,store.getState,store.getState);return jsx(internals.ReaderView,{state,actions,narrow})}ui=await mount(jsx(Live,{}));root=ui.$('[data-list-scroller]');await ticks(2)}
afterEach(async()=>{if(ui)await ui.unmount();store?.dispose();ui=null;root=null;frames.clear();mock.timers.reset()})

// A wheel explains at most its own distance (plus one briefly tolerated step).
test('same-frame trusted wheel followed by a programmatic jump past its distance must not authorize',async()=>{
 await setup();await settle(()=>{event('wheel',{deltaY:176});root.scrollTop=528;event('scroll')});await ticks();await delay();assert.deepEqual(ids(),[],'programmatic jump consumed wheel authorization')
})
test('upward wheel after downward wheel cancels downward authorization',async()=>{
 await setup();await settle(()=>{event('wheel',{deltaY:176});event('wheel',{deltaY:-176});root.scrollTop=176;event('scroll')});await ticks();await delay();assert.deepEqual(ids(),[],'opposite wheel left stale authorization')
})
test('touch movement has a success control, native fling continuation also crosses exposed rows',async()=>{
 await setup();await native.touchStart(300);await native.touchMove(212);await ticks(2);assert.equal(store.getScrollBounds().candidates,1,'the pan crossed 10000');
 // A fling only follows a finger still moving at release (a held finger lifts without one).
 await native.touchEnd({fling:88});await ticks(14);await delay();assert.deepEqual(ids(),[10000,9999],'fling failed to mark previously exposed row')
})
for(const mod of ['ctrlKey','altKey','shiftKey','metaKey'])test('keyboard '+mod+' does not own scrolling',async()=>{await setup();const e=await settle(()=>event('keydown',{key:'PageDown',[mod]:true}));await ticks();assert.equal(e.defaultPrevented,false);assert.equal(root.scrollTop,0);assert.deepEqual(ids(),[])})
test('keyboard on editable child is not prevented or authorized',async()=>{await setup();const input=document.createElement('input');root.appendChild(input);const e=await settle(()=>event('keydown',{key:'PageDown'},input));await ticks();assert.equal(e.defaultPrevented,false);assert.equal(root.scrollTop,0);await move(88);await delay();assert.deepEqual(ids(),[])})
for(const change of ['off','resize','hide','queryABA','scopeABA','leave'])test('queued auto proof rechecked after '+change,async()=>{
 await setup();const barrier=hold();io.controls.write=rec=>rec.path.endsWith('/starred')?barrier.promise:null;let first;await settle(()=>{first=store.setStarred(9990,true)});await move(88,{deltaY:88});await delay();assert.equal(store.getState().pending[10000]?.read,1);assert.deepEqual(ids(),[]);
 if(change==='off')await settle(()=>store.setAutoRead('off'))
 if(change==='resize')await settle(()=>{h=440;observers.filter(o=>!o.dead).forEach(o=>o.cb())})
 if(change==='hide')hidden=true
 if(change==='queryABA'){await settle(()=>store.setView('all'));await settle(()=>store.setView('unread'))}
 if(change==='scopeABA'){profile='B';await settle(()=>store.setScope({profile}));profile='A';await settle(()=>store.setScope({profile}))}
 if(change==='leave'){await ui.unmount();ui=null}
 await settle(()=>{barrier.resolve();return first});await delay();assert.deepEqual(ids(),[])
})
test('in-flight auto before manual unread settles to unread in canonical and stream',async()=>{
 await setup();const b=hold();io.controls.write=rec=>rec.path==='/entries/status'&&rec.body.status==='read'?b.promise:null;await move(88,{deltaY:88});await delay();assert.deepEqual(ids(),[10000]);let manual;await settle(()=>{manual=store.setRead(10000,false)});await settle(()=>{b.resolve();return manual});assert.equal(io.server.get(10000).status,'unread');assert.equal(store.getState().entries[0].status,'unread');assert.deepEqual(status().map(x=>x.body.status),['read','unread'])
})
test('eligible scroll read resumes after temporary hidden-ancestor visibility restore',async()=>{
 await setup();const b=hold();io.controls.write=rec=>rec.path==='/entries/status'&&rec.body.entry_ids.includes(10000)?b.promise:null;
 await move(88,{deltaY:88});await delay();assert.deepEqual(ids(),[10000]);
 await move(176,{deltaY:88});assert.equal(store.getScrollBounds().candidates,1);
 root.parentElement.style.opacity='0';
 await settle(()=>{b.resolve()});await delay();
 assert.deepEqual(ids(),[10000]);assert.equal(store.getScrollBounds().candidates,1);
 root.parentElement.style.opacity='1';
 await native.wheel(-88);await ticks(12);
 await native.wheel(88);await ticks(12);
 await delay(500);
 assert.deepEqual(ids(),[10000,9999]);assert.equal(store.getScrollBounds().candidates,0);
})
test('512 explicit intents pause without eviction, older manual choice remains usable',async()=>{
 await setup(1200);for(let id=10000;id>9488;id--)await settle(()=>store.setRead(id,false));assert.equal(store.getScrollBounds().intents,512);assert.equal(store.getScrollBounds().suppressed,512);await settle(()=>store.refresh());root=ui.$('[data-list-scroller]');await ticks(2);await move(88,{deltaY:88});await delay();assert.ok(store.getState().autoReadPaused);assert.equal(status().length,512);const refused=await settle(()=>store.setRead(9000,true));assert.equal(refused.status,'busy');await settle(()=>store.setRead(10000,true));assert.equal(io.server.get(10000).status,'read');assert.equal(store.getScrollBounds().intents,512)
})
test('deferred append coalesces, stale response cannot unlock later query append',async()=>{
 await setup();const old=hold(),fresh=hold();let phase='old';io.controls.list=(rec,body)=>rec.path.includes('before_entry_id')?(phase==='old'?old.promise:fresh.promise):body;
 let a,b,c;await settle(()=>{a=store.loadMore();b=store.loadMore()});assert.equal(a,b);await settle(()=>store.setView('all'));await ticks(2);phase='new';await settle(()=>{c=store.loadMore()});assert.equal(store.getState().loadingMore,true);await settle(()=>old.resolve({entries:[entry(9000)],total:30}));assert.equal(store.getState().loadingMore,true);assert.equal(store.getState().entries.some(e=>e.id===9000),false);await settle(()=>fresh.resolve({entries:[entry(9975)],total:1}));await Promise.all([a,b,c]);assert.equal(store.getState().loadingMore,false);assert.equal(store.getState().lastScannedCursor,9975)
})
test('append no-progress preserves stream, explicit retry succeeds and exhausted prevents new reads',async()=>{
 await setup(26);const before=store.getState().entries.map(e=>e.id);let fail=true;io.controls.list=(rec,body)=>rec.path.includes('before_entry_id')&&fail?{entries:[],total:1}:body;await settle(()=>store.loadMore());assert.deepEqual(store.getState().entries.map(e=>e.id),before);assert.ok(store.getState().loadMoreError);const reads=io.records.length;await settle(()=>store.loadMore());assert.equal(io.records.length,reads);fail=false;await settle(()=>store.retryLoadMore());assert.equal(store.getState().entries.length,26);assert.equal(store.getState().exhausted,true);const done=io.records.length;await settle(()=>store.loadMore());assert.equal(io.records.length,done)
})
test('650+ stream retains 500, independent response cursor, anchored logical rows and read-only prune',async()=>{
 await setup(1000);await settle(()=>store.setAutoRead('off'));for(let n=0;n<30;n++){const s=store.getState();await move((s.baseIndex+s.entries.length-4)*88);await ticks(2);assert.ok(store.getState().entries.length<=500);assert.ok(ui.$$('[data-entry-row]').length<=12)}assert.ok(store.getState().baseIndex>0);const s=store.getState();assert.equal(s.lastScannedCursor,s.entries.at(-1).id);assert.ok(s.lastScannedCursor<9500);const rendered=ui.$$('[data-entry-row]');for(const el of rendered){const i=Number(el.getAttribute('data-row-index'));assert.equal(Number(el.getAttribute('data-entry-row')),10000-i)}assert.ok(ui.$('[data-reload-newest]'));assert.deepEqual(ids(),[]);await settle(()=>ui.$('[data-reload-newest]').click());root=ui.$('[data-list-scroller]');await ticks(2);assert.equal(store.getState().baseIndex,0);assert.equal(root.scrollTop,0)
})
test('batch size <=25 and one automatic request with 40 exposed crossings',async()=>{
 await setup();h=3520;await settle(()=>observers.filter(o=>!o.dead).forEach(o=>o.cb()));await ticks(3);root.scrollHeight=100*88;const b=hold();io.controls.write=rec=>rec.path==='/entries/status'?b.promise:null;await move(3520,{deltaY:3520});await delay();assert.equal(status().length,1);assert.equal(status()[0].body.entry_ids.length,25);assert.equal(store.getScrollBounds().automaticBatches,1);io.controls.write=null;await settle(()=>b.resolve());await delay();assert.ok(status().every(r=>r.body.entry_ids.length<=25));assert.equal(new Set(ids()).size,ids().length);assert.equal(ids().length,40)
})
test('less than 60 percent physical area is never exposure',async()=>{
 await setup();root.getBoundingClientRect=()=>({top:0,bottom:h,height:h,left:0,right:188,width:188});await settle(()=>observers.filter(o=>!o.dead).forEach(o=>o.cb()));await ticks(2);await move(88,{deltaY:88});await delay();assert.deepEqual(ids(),[])
})
test('coalesced touchpad wheel burst succeeds; ctrl-wheel zoom is not scroll authorization',async()=>{
 await setup();await native.wheel(40,{},{smooth:false});await native.wheel(48,{},{smooth:false});await ticks(2);await delay();assert.deepEqual(ids(),[10000]);await settle(()=>{event('wheel',{deltaY:88,ctrlKey:true});root.scrollTop=176;event('scroll')});await ticks(2);await delay();assert.deepEqual(ids(),[10000],'zoom wheel authorized a programmatic list jump')
})

for (const capture of [true, false]) test('ancestor '+(capture?'capture':'bubble')+' cancelled wheel retains no proof', async()=>{
 await setup();const cancel=e=>e.preventDefault();document.addEventListener('wheel',cancel,capture);
 try {const e=await settle(()=>event('wheel',{deltaY:88}));assert.equal(e.defaultPrevented,true);await move(88);await delay();assert.deepEqual(ids(),[],'cancelled user event licensed a programmatic status write')}
 finally {document.removeEventListener('wheel',cancel,capture)}
})
test('ancestor opacity hide cancels queued auto before dispatch',async()=>{
 await setup();await move(88,{deltaY:88});root.parentElement.style.opacity='0';await delay();assert.deepEqual(ids(),[],'transparent ancestor still counted as visible at dispatch')
})
test('nonzero padding cannot authorize the premature mathematical crossing',async()=>{
 await setup();root.style.paddingTop='24px';const row=ui.$('[data-entry-row="10000"]');row.getBoundingClientRect=()=>({top:24-root.scrollTop,bottom:112-root.scrollTop,height:88,left:0,right:320,width:320});await tick();await move(88,{deltaY:88});await delay();assert.deepEqual(ids(),[],'88px math marked a row whose actual bottom remains 24px inside viewport')
})
for(const key of ['ArrowDown','PageDown'])test('visible article button '+key+' scrolls natively and reads exposed rows',async()=>{
 await setup();const button=ui.$('[data-entry-id="10000"]');button.focus();const presses=key==='ArrowDown'?3:1;let e;for(let i=0;i<presses;i++){e=await native.key(key,button);await ticks()}await delay();assert.equal(e.defaultPrevented,false);const read=key==='ArrowDown'?[10000]:[10000,9999,9998];assert.deepEqual(ids(),read);await move(root.scrollTop+88);await delay();assert.deepEqual(ids(),read)
})
for(const key of [' ','Enter'])test('article button '+key+' activation is not hijacked',async()=>{
 await setup();const button=ui.$('[data-entry-id="10000"]');const e=await settle(()=>event('keydown',{key},button));await ticks();assert.equal(e.defaultPrevented,false);assert.equal(root.scrollTop,0);assert.deepEqual(ids(),[])
})

// The pan itself passed 10000 genuinely. A programmatic jump during a fling outruns the finger
// and explains nothing; after the fling rests its explanation is over.
for(const phase of ['before-first-frame','during-inertia','after-inertia'])test('native fling rejects program motion '+phase,async()=>{
 await setup();await native.touchStart(300);await native.touchMove(212);await ticks(2);await native.touchEnd({fling:88});
 if(phase==='during-inertia')await tick();if(phase==='after-inertia'){await ticks(20);await delay()}
 const prior=phase==='after-inertia'?ids():[10000];root.scrollTop=440;event('scroll');await ticks(20);await delay();assert.equal(root.scrollTop,440,'the native fling fought the programmatic interruption');assert.deepEqual(ids(),prior)
})
for(const interruption of ['off','hide','ancestor','resize','queryABA','scopeABA','unmount','touchcancel'])test('native fling interruption cancels unsent proof '+interruption,async()=>{
 await setup();await native.touchStart(300);await native.touchMove(212);await ticks(2);await native.touchEnd({fling:88});await tick();
 if(interruption==='off')await settle(()=>store.setAutoRead('off'));
 if(interruption==='hide')hidden=true;
 if(interruption==='ancestor')root.parentElement.style.opacity='0';
 if(interruption==='resize'){h=440;observers.filter(o=>!o.dead).forEach(o=>o.cb())}
 if(interruption==='queryABA'){await settle(()=>store.setView('all'));await settle(()=>store.setView('unread'))}
 if(interruption==='scopeABA'){profile='B';await settle(()=>store.setScope({profile}));profile='A';await settle(()=>store.setScope({profile}))}
 if(interruption==='unmount'){await ui.unmount();ui=null}
 if(interruption==='touchcancel')event('touchcancel');
 await ticks(20);await delay();assert.deepEqual(ids(),[])
})
test('touch end right after the move: pan and fling read, and the fling explanation ends at rest',async()=>{
 await setup();await native.touchStart(300);await native.touchMove(212);await native.touchEnd({fling:88});await ticks(20);await delay();assert.deepEqual(ids(),[10000,9999]);const top=root.scrollTop;await ticks(20);assert.equal(root.scrollTop,top);await move(top+88);await delay();assert.deepEqual(ids(),[10000,9999])
})
for (const phase of ['touchstart', 'touchmove']) {
  for (const cancellation of ['before-list', 'ancestor']) {
    for (const sampleBeforeEnd of [false, true]) {
      test(`cancelled ${phase} (${cancellation}, sample=${sampleBeforeEnd}) cannot seed pan or fling`, async () => {
        await setup()
        const ancestor = root.parentElement
        const cancel = e => e.preventDefault()
        if (cancellation === 'ancestor') ancestor.addEventListener(phase, cancel)
        const fire = (type, y) => event(type, {
          touches: y === undefined ? [] : [{ clientY: y }],
          defaultPrevented: cancellation === 'before-list' && type === phase
        })
        await settle(() => {
          fire('touchstart', 300)
          fire('touchmove', 212)
        })
        ancestor.removeEventListener(phase, cancel)
        if (sampleBeforeEnd) await tick()
        await settle(() => {
          if (phase === 'touchstart') fire('touchmove', 124)
          fire('touchend')
          root.scrollTop = 88
          event('scroll')
        })
        await ticks(); await delay()
        assert.deepEqual(ids(), [], 'cancelled gesture dispatched an automatic read')
      })
    }
  }
}
test('an ancestor-cancelled move cannot be revived by a later uncancelled move', async () => {
  await setup()
  const ancestor = root.parentElement
  const cancel = e => e.preventDefault()
  await settle(() => event('touchstart', { touches: [{ clientY: 300 }] }))
  ancestor.addEventListener('touchmove', cancel)
  await settle(() => event('touchmove', { touches: [{ clientY: 212 }] }))
  ancestor.removeEventListener('touchmove', cancel)
  await settle(() => {
    event('touchmove', { touches: [{ clientY: 124 }] })
    event('touchend', { touches: [] })
    root.scrollTop = 88
    event('scroll')
  })
  await ticks(); await delay()
  assert.deepEqual(ids(), [])
  await native.touchStart(300); await native.touchMove(212); await ticks(2)
  await native.touchEnd({ fling: 88 }); await ticks(20); await delay()
  assert.deepEqual(ids(), [9999, 9998])
})

test('cancelled touch move does not drive list or license programmatic crossing',async()=>{
 await setup();await native.touchStart(300);const cancel=e=>e.preventDefault();document.addEventListener('touchmove',cancel);
 try {const e=await native.touchMove(212);assert.equal(e.defaultPrevented,true);await ticks(2);assert.equal(root.scrollTop,0);await move(88);await delay();assert.deepEqual(ids(),[])}finally{document.removeEventListener('touchmove',cancel)}
})

test('program jump earlier in wheel capture cannot enter the owned motion baseline',async()=>{
 await setup();const jump=()=>{root.scrollTop=176};root.addEventListener('wheel',jump,true);
 try {event('wheel',{deltaY:352});await ticks();await delay();assert.equal(root.scrollTop,176);assert.deepEqual(ids(),[])}finally{root.removeEventListener('wheel',jump,true)}
})
test('a release without a recent finger movement starts no fling explanation',async()=>{
 await setup();await native.touchStart(300);await native.touchMove(212);await ticks(2);await delay(380);await native.touchEnd();const top=root.scrollTop;await ticks(20);assert.equal(root.scrollTop,top);const before=ids();await move(top+88);await delay();assert.deepEqual(ids(),before)
})
test('EntryRow click authorization survives refresh/append but filter ABA invalidates queued click',async()=>{
 await setup();const b=hold();io.controls.write=rec=>rec.path.endsWith('/starred')?b.promise:null;let star;await settle(()=>{star=store.setStarred(9990,true)});await settle(()=>ui.$('[data-entry-id="10000"]').click());assert.equal(store.getState().selectedId,10000);await settle(()=>store.loadMore());assert.equal(store.getState().selectedId,10000);await settle(()=>store.refresh());await settle(()=>{b.resolve();return star});await delay();assert.deepEqual(status().map(x=>x.body),[{entry_ids:[10000],status:'read'}]);
 const c=hold();io.controls.write=rec=>rec.path.endsWith('/starred')?c.promise:null;let star2;await settle(()=>{star2=store.setStarred(9990,true)});root=ui.$('[data-list-scroller]');await settle(()=>ui.$('[data-entry-id="9999"]').click());await settle(()=>store.setView('all'));await settle(()=>store.setView('unread'));await settle(()=>{c.resolve();return star2});await delay();assert.equal(status().length,1);assert.equal(ui.$('[data-page-next]'),null)
})
