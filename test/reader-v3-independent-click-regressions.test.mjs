import React from 'react'
import { primitives, createPageFixture } from './fixtures/reader.mjs'
import assert from 'node:assert/strict'
import { test, afterEach } from 'node:test'
import { readFile } from 'node:fs/promises'
import { jsx } from 'react/jsx-runtime'
import { mount, settle } from './fixtures/mount.mjs'
import { FakeEvent } from './fixtures/dom.mjs'
import plugin, { internals } from './fixtures/reader.mjs'
import { resetFixture, ROUTES_AREA } from './fixtures/reader.mjs'
import { createContextFixture } from './fixtures/rest.mjs'
import { click } from './fixtures/dom.mjs'
import { settleUntil } from './fixtures/mount.mjs'

// Independent transport: models only the documented ctx.rest promise and DTO shape.
// No production eligibility, generations, URL policy or intent logic is copied.
const defer = () => { let resolve, reject; const promise = new Promise((r,j)=>{resolve=r;reject=j}); return {promise,resolve,reject} }
const flush = async () => { for(let n=0;n<20;n++) await Promise.resolve() }
const dto = (id, extra={}) => ({id,title:`Independent ${id}`,url:'https://news.example.org/posts/story',content:'<p>Stored</p>',status:'unread',starred:false,feed_id:1,feed_title:'Independent',...extra})
function driver() {
  const calls=[], server=new Map(Array.from({length:15},(_,i)=>[100-i,dto(100-i)]));
  const bodyGates=new Map(), bodyFlags=new Map(), writeGates=[];
  let hold=false;
  const rest=async(path, opts={})=>{
    calls.push({path,method:opts.method||'GET',body:opts.body});
    const bare=path.split('?')[0];
    if(opts.method==='PUT') {
      if(hold) { const gate=defer();writeGates.push(gate);await gate.promise }
      if(bare==='/entries/status') {
        const entries=opts.body.entry_ids.map(id=>{const e=server.get(id);e.status=opts.body.status;return {id,status:e.status,starred:e.starred}});
        return {entries,missing:[],outcome:'applied',uncertain:false};
      }
      const id=Number(bare.split('/')[2]);const e=server.get(id);e.starred=opts.body.starred;
      return {entry:{id,status:e.status,starred:e.starred},outcome:'applied',uncertain:false};
    }
    if(bare==='/status') return {configured:true};
    if(bare==='/reset') return {cleared:true};
    if(bare==='/categories') return {categories:[]};
    if(bare==='/feeds') return {feeds:[]};
    if(bare==='/entries') return {total:server.size,entries:[...server.values()].map(({content,...e})=>({...e}))};
    const id=Number(bare.split('/')[2]);
    if(bodyGates.has(id)) await bodyGates.get(id).promise;
    return {...server.get(id),...(bodyFlags.get(id)||{})};
  };
  return {rest,calls,server,bodyGates,bodyFlags,writeGates,setHold:v=>{hold=v},puts:()=>calls.filter(c=>c.method==='PUT')};
}
async function setup() { const d=driver();let scope={profile:'default',connectionId:'A'}; const s=internals.createReaderStore({rest:d.rest,scope:()=>scope,autoRead:'off',isVisible:()=>true});await s.init();return {d,s,changeScope:v=>{scope=v}} }
let mounted;
afterEach(async()=>{if(mounted) await mounted.unmount();mounted=null;delete globalThis.__INDEPENDENT_PARSE_COUNT__});

test('success controls: raw open is pure; click GET and PUT independently finish with canonical state',async()=>{
  const {d,s}=await setup();await s.openEntry(99);await s.refresh();assert.equal(d.puts().length,0);
  d.bodyGates.set(100,defer());d.setHold(true);const operation=s.openClickedEntry(100);await flush();
  assert.ok(d.calls.some(c=>c.path==='/entries/100'));assert.equal(d.puts().length,1);assert.equal(s.getState().articleStatus,'loading');assert.equal(s.getState().entries[0].status,'unread');
  d.writeGates[0].resolve();await flush();assert.equal(s.getState().entries[0].status,'read');assert.equal(s.getState().articleStatus,'loading');
  d.bodyGates.get(100).resolve();await operation;assert.equal(s.getState().article.status,'read');s.dispose();
});

test('pending dedup, rapid distinct clicks, and newer manual unread use independent deferred transport',async()=>{
  const {d,s}=await setup();d.setHold(true);const occupying=s.setStarred(98,true);await flush();
  const a=s.openClickedEntry(100),duplicate=s.openClickedEntry(100),b=s.openClickedEntry(99),manual=s.setRead(100,false);
  await flush();d.setHold(false);d.writeGates[0].resolve();await Promise.all([occupying,a,duplicate,b,manual]);
  assert.deepEqual(d.puts().map(c=>c.body),[{starred:true},{entry_ids:[99],status:'read'},{entry_ids:[100],status:'unread'}]);
  assert.equal(d.server.get(100).status,'unread');assert.equal(d.server.get(99).status,'read');
  await s.openClickedEntry(100);assert.equal(d.server.get(100).status,'read');s.dispose();
});

for(const transition of ['query-ABA','scope-ABA','dispose','reentrant-query','reentrant-unread']) test(`independent queued/reentrant control: ${transition}`,async()=>{
  const {d,s,changeScope}=await setup();d.setHold(true);const occupying=s.setStarred(98,true);await flush();let manual;
  let acted=false;const unsub=s.subscribe(state=>{
    if(acted||state.selectedId!==100||!transition.startsWith('reentrant')) return;
    acted=true;if(transition==='reentrant-query') void s.setView('all');else manual=s.setRead(100,false);
  });
  const a=s.openClickedEntry(100);await flush();
  if(transition==='query-ABA'){await s.setView('all');await s.setView('unread')}
  if(transition==='scope-ABA'){const B={profile:'default',connectionId:'B'},A={profile:'default',connectionId:'A'};changeScope(B);await s.setScope(B);changeScope(A);await s.setScope(A)}
  if(transition==='dispose')s.dispose();
  d.setHold(false);d.writeGates[0].resolve();await Promise.all([occupying,a,manual]);
  const status=d.puts().filter(c=>c.path==='/entries/status');assert.deepEqual(status.map(c=>c.body),transition==='reentrant-unread'?[{entry_ids:[100],status:'unread'}]:[]);
  unsub();s.dispose();
});

test('capacity refusal opens body and does not silently dispatch the ninth queued write',async()=>{
  const {d,s}=await setup();d.setHold(true);const queued=[];for(let id=99;id>=92;id--)queued.push(s.setStarred(id,true));await flush();
  const clicked=s.openClickedEntry(100);await flush();assert.equal(s.getState().article.id,100);assert.match(s.getState().writeErrors[100],/too many/i);
  d.setHold(false);d.writeGates[0].resolve();await Promise.all([...queued,clicked]);assert.equal(d.puts().length,8);assert.ok(!d.puts().some(c=>c.path==='/entries/status'));s.dispose();
});

const imageNodes=(html,base)=>{const out=[];const visit=n=>{if(n.type==='image')out.push(n);(n.children||[]).forEach(visit)};internals.parseArticleHtml(html,base).forEach(visit);return out};
test('independent URL security vectors and positive public/proxy/relative controls',()=>{
  const base='https://news.example.org/posts/story';
  const blocked=['http://127.65535/i','http://0x7f.1/i','http://0177.1/i','http://%31%32%37.1/i','http://[::ffff:7f00:1]/i','http://[::ffff:a00:1]/i','http://[0:0:0:0:0:ffff:c0a8:1]/i','http://[fe80::abcd]/i','http://[fd00::abcd]/i','https://u%73er:pw@cdn.example.org/i','https://user&#64;cdn.example.org/i','http://&#49;&#50;&#55;.1/i','&#106;avascript:evil','java&#x0a;script:evil','data:image/png,evil','blob:https://cdn.example.org/x','file:///x','https://nas.local./x','http://sub.localhost./x','https://cdn.example.org/'+ 'x'.repeat(2048)];
  for(const src of blocked)assert.equal(imageNodes(`<img src="${src}">`,base)[0].src,'',src);
  for(const [src,expected] of [['../chart.png','https://news.example.org/chart.png'],['//cdn.example.org/i','https://cdn.example.org/i'],['https://rss.example.org/proxy/sign/abc','https://rss.example.org/proxy/sign/abc'],['https://cdn.example.org/p?a=1&amp;b=2','https://cdn.example.org/p?a=1&b=2']])assert.equal(imageNodes(`<img src="${src}">`,base)[0].src,expected);
  assert.equal(imageNodes('<base href="http://127.1/"><img src="i.png">',base)[0].src,'https://news.example.org/posts/i.png');
  for(const badBase of ['http://127.1/post','https://user:pw@news.example.org/post','not-url'])assert.equal(imageNodes('<img src="i.png">',badBase)[0].src,'');
  for(const src of ['javascript%3Aevil','data%3Aevil','%zz']){const safe=imageNodes(`<img src="${src}">`,base)[0].src;assert.ok(!safe||new URL(safe).origin==='https://news.example.org','encoded scheme must not escape safe public base')}
});

test('actual React image failure has no new origin fallback, no CORS/credential attributes or huge dimensions',async()=>{
  const nodes=imageNodes('<img src="https://rss.example.org/proxy/signed/path" alt="A &amp; B" srcset="https://tracker.example.org/i 2x" crossorigin="use-credentials" onerror="evil" style="height:999999px" width="999999" height="999999">');
  const render=()=>jsx('div',{children:internals.renderArticleNodes(nodes)});mounted=await mount(render());const img=mounted.$('img');assert.ok(img);assert.equal(img.getAttribute('crossorigin'),null);assert.equal(img.getAttribute('srcset'),null);assert.equal(img.getAttribute('width'),null);assert.equal(img.getAttribute('height'),null);assert.equal(img.getAttribute('referrerpolicy'),'no-referrer');assert.equal(img.getAttribute('alt'),'A & B');
  await settle(()=>img.dispatchEvent(new FakeEvent('error',{bubbles:false})));assert.equal(mounted.$('img'),null);assert.ok(mounted.$('[data-image="failed"]'));
  await settle(()=>mounted.root.render(render()));assert.equal(mounted.$('img'),null);
});

test('actual React hook lifecycle empty/loading/error/article and memo unchanged body/base',async()=>{
  const source=await readFile(new URL('../src/client/reader.js', import.meta.url),'utf8');globalThis.__INDEPENDENT_PARSE_COUNT__=0;
  const instrumented=source.replace('function parseArticleHtml(html, sourceUrl) {','function parseArticleHtml(html, sourceUrl) { globalThis.__INDEPENDENT_PARSE_COUNT__++;');
  const { createReader }=await import('data:text/javascript;base64,'+Buffer.from(instrumented.replace("'./ui.js'", JSON.stringify(new URL('../src/client/ui.js', import.meta.url).href))).toString('base64'));
 const {internals:actual}=createReader(React,primitives);
  const {s}=await setup();let state=s.getState();const actions=actual.createReaderActions({store:s});const render=()=>jsx(actual.ReaderView,{state,actions});mounted=await mount(render());
  state={...state,selectedId:100,articleStatus:'loading'};await settle(()=>mounted.root.render(render()));
  state={...state,articleStatus:'error',articleError:'Fixture'};await settle(()=>mounted.root.render(render()));
  state={...state,articleStatus:'ready',article:dto(100,{content:'<p>'+ 'body '.repeat(20000)+'</p><img src="i.png">'})};await settle(()=>mounted.root.render(render()));
  const before=globalThis.__INDEPENDENT_PARSE_COUNT__;
  for(let i=0;i<4;i++){state={...state,entries:[...state.entries,dto(200+i)],article:{...state.article,status:i%2?'read':'unread',starred:!!(i%2)}};await settle(()=>mounted.root.render(render()))}
  assert.equal(globalThis.__INDEPENDENT_PARSE_COUNT__,before);assert.ok(mounted.$('img'));
  state={...state,article:{...state.article,id:99,url:'https://different.example.org/post'}};await settle(()=>mounted.root.render(render()));assert.equal(globalThis.__INDEPENDENT_PARSE_COUNT__,before+1);
  state={...state,selectedId:null,article:null,articleStatus:'idle'};await settle(()=>mounted.root.render(render()));assert.equal(mounted.$('img'),null);s.dispose();
});

// Adversarial data can change between a list snapshot and a detail GET.
// Success control: absent a flagged detail, distinct click authorization must survive B.
for(const flagged of [false,true]) test(`detail uncertainty survives selection replacement; flagged=${flagged}`,async()=>{
  const {d,s}=await setup();d.setHold(true);const occupying=s.setStarred(98,true);await flush();
  if(flagged)d.bodyFlags.set(100,{uncertain:true});
  const a=s.openClickedEntry(100);await flush();assert.equal(s.getState().article.id,100);if(flagged)assert.equal(s.getState().article.uncertain,true);
  const b=s.openClickedEntry(99);await flush();assert.equal(s.getState().article.id,99);
  d.setHold(false);d.writeGates[0].resolve();await Promise.all([occupying,a,b]);
  const status=d.puts().filter(c=>c.path==='/entries/status').map(c=>c.body.entry_ids);
  console.log('DETAIL_UNCERTAINTY_OBSERVED',JSON.stringify({flagged,status,finalA:d.server.get(100).status,finalB:d.server.get(99).status}));
  assert.deepEqual(status,flagged?[[99]]:[[100],[99]],'once detail explicitly reports uncertain, selecting B must not reauthorize queued A');s.dispose();
});

for(const flagged of [false,true]) test(`mounted ReaderPage uncertainty versus positive control; flagged=${flagged}`,async()=>{
  resetFixture();const d=driver(), context=createContextFixture(d.rest);context.ctx.storage.set('autoRead','off');
  plugin.register(context.ctx);mounted=await mount(context.registered.find(c=>c.area===ROUTES_AREA).render());
  try {
    await settleUntil(()=>mounted.$('[data-entry-id="98"]'));
    await settle(()=>click(mounted.$('[data-entry-id="98"]')));
    d.setHold(true);await settle(()=>click(mounted.$('[data-action="toggle-star"]')));assert.equal(d.writeGates.length,1);
    if(flagged)d.bodyFlags.set(100,{uncertain:true});
    await settle(()=>click(mounted.$('[data-entry-id="100"]')));assert.match(mounted.$('[data-article-body]').textContent,/Stored/);
    if(flagged)assert.match(mounted.$('[data-region="article"]').textContent,/earlier change may still finish/i);
    await settle(()=>click(mounted.$('[data-entry-id="99"]')));
    d.setHold(false);await settle(()=>d.writeGates[0].resolve());await flush();
    const status=d.puts().filter(c=>c.path==='/entries/status').map(c=>c.body.entry_ids);
    console.log('MOUNTED_UNCERTAINTY_OBSERVED',JSON.stringify({flagged,status,domA:mounted.$('[data-entry-id="100"]').getAttribute('data-entry-status')}));
    assert.deepEqual(status,flagged?[[98],[99]]:[[98],[100],[99]],'UI selection change must preserve observed per-entry uncertainty');
  } finally {
    if(mounted){await mounted.unmount();mounted=null}
    context.cleanup();context.disposers.filter(x=>typeof x==='function').forEach(x=>x());
  }
});
