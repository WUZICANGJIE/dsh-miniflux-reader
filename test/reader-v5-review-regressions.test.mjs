import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import { FakeEvent } from './fixtures/dom.mjs'
import { host, resetFixture, ROUTES_AREA } from './fixtures/reader.mjs'
import plugin, { internals } from './fixtures/reader.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { createContextFixture, deferred } from './fixtures/rest.mjs'
import * as data from './fixtures/data.mjs'
const wait = ms => new Promise(r=>setTimeout(r,ms))

test('late search response retains same-account uncertainty and refuses a later write', async()=>{
 const lib=createLibrary({count:6,newest:106})
 const store=internals.createReaderStore({rest:lib.rest,scope:{profile:'default'},autoRead:'off',isVisible:()=>false})
 try {
 await store.init()
 lib.fixture.on('/entries', q=>q.get('search')==='alpha' ? deferred({search:'alpha', total:1, entries:[data.summary(106,{uncertain:true})]}) : {search:q.get('search'),total:1,entries:[data.summary(106)]})
 const old=store.setSearch('alpha')
 await store.setSearch('beta')
 lib.fixture.flush(); await old
 const outcome=await store.setRead(106,true)
 console.log('late-search evidence',JSON.stringify({search:store.getState().search,uncertain:store.getState().entries[0].uncertain,outcome:outcome.status,writes:writeCalls(lib.fixture).length}))
 assert.equal(outcome.status,'uncertain'); assert.equal(writeCalls(lib.fixture).length,0)
 } finally {store.dispose()}
})

for (const aba of [false, true]) test(`mounted unapplied search draft does not follow an account switch (ABA=${aba})`,async()=>{
 resetFixture(); const lib=createLibrary({count:3,newest:103}); const harness=createContextFixture(lib.rest)
 plugin.register(harness.ctx); const mounted=await mount(harness.registered.find(c=>c.area===ROUTES_AREA).render())
 try {
 await settleUntil(()=>mounted.$('[data-entry-id="103"]'))
 const input=mounted.$('[data-control="search"]')
 await settle(()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,'private-alpha');input.dispatchEvent(new FakeEvent('input'))})
 await settle(()=>host.state.connectionId.set('other-account'))
 if (aba) await settle(()=>host.state.connectionId.set(null))
 await settle(()=>wait(450))
 const queries=lib.fixture.calls.filter(c=>c.bare==='/entries').map(c=>new URLSearchParams(c.query).get('search'))
 console.log('scope-search evidence',JSON.stringify({input:mounted.$('[data-control="search"]').value,queries}))
 assert.equal(queries.at(-1),null); assert.equal(mounted.$('[data-control="search"]').value,'')
 } finally {await mounted.unmount();harness.cleanup();resetFixture()}
})

test('late append search response retains uncertainty after a new search',async()=>{
 const lib=createLibrary({count:60,newest:160}); const store=internals.createReaderStore({rest:lib.rest,scope:{profile:'default'},autoRead:'off',isVisible:()=>false})
 try{await store.init();await store.setSearch('alpha');
 lib.fixture.on('/entries',q=>q.get('before_entry_id') ? deferred({search:'alpha',total:1,entries:[data.summary(106,{uncertain:true})]}) : {search:q.get('search'),total:1,entries:[data.summary(106)]})
 const old=store.loadMore();await store.setSearch('beta');lib.fixture.flush();await old;
 assert.equal(store.getState().search,'beta');assert.equal(store.getState().status,'ready');
 const outcome=await store.setRead(106,true);console.log('late-append evidence',JSON.stringify({outcome:outcome.status,writes:writeCalls(lib.fixture).length}));assert.equal(outcome.status,'uncertain')
 }finally{store.dispose()}
})

test('mounted portalled modal and editable focus do not route reader keys',async()=>{
 resetFixture();const lib=createLibrary({count:3,newest:103});const harness=createContextFixture(lib.rest);plugin.register(harness.ctx);const mounted=await mount(harness.registered.find(c=>c.area===ROUTES_AREA).render());const modal=document.createElement('div');modal.setAttribute('role','dialog');const button=document.createElement('button');modal.appendChild(button);document.body.appendChild(modal);
 try{await settleUntil(()=>mounted.$('[data-entry-id="103"]'));await settle(()=>button.dispatchEvent(new FakeEvent('keydown',{key:'j'})));assert.equal(mounted.$('[data-article-body="true"]'),null);const input=mounted.$('[data-control="search"]');await settle(()=>input.dispatchEvent(new FakeEvent('keydown',{key:'j'})));assert.equal(writeCalls(lib.fixture).length,0);await settle(()=>document.body.dispatchEvent(new FakeEvent('keydown',{key:'j'})));await settleUntil(()=>mounted.$('[data-article-body="true"]'));assert.equal(writeCalls(lib.fixture).length,1)}finally{document.body.removeChild(modal);await mounted.unmount();harness.cleanup();resetFixture()}
})

test('cached article retains a live uncertainty fence despite false readback',async()=>{
 const lib=createLibrary({count:6,newest:106});const store=internals.createReaderStore({rest:lib.rest,scope:{profile:'default'},autoRead:'off',isVisible:()=>false})
 try{await store.init();lib.fixture.on('/entries/106',data.article(106,'<p>cached</p>',{uncertain:true}));await store.openEntry(106);await store.openEntry(105);lib.fixture.on('/entries/106',()=>deferred(data.article(106)));const pending=store.openEntry(106);assert.equal(store.getState().article.uncertain,true);lib.fixture.flush();await pending;assert.equal(store.getState().article.uncertain,true);assert.equal((await store.setRead(106,true)).status,'uncertain');assert.equal(writeCalls(lib.fixture).length,0);assert.equal((await store.setRead(105,true)).status,'applied')}finally{store.dispose()}
})
