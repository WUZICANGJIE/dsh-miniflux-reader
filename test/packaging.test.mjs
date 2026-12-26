import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { mount, settle } from './fixtures/mount.mjs'
import { primitives } from './fixtures/reader.mjs'

test('DSH shows localized plugin names instead of the npm identifier', async () => {
  const { readFile } = await import('node:fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.name, 'dsh-miniflux-reader')
  for (const [locale, title] of Object.entries({ en: 'Miniflux Reader', zh: 'Miniflux 阅读器' })) {
    const url = import.meta.resolve(`${pkg.name}/locale/${locale}.json`)
    const { meta } = JSON.parse(await readFile(new URL(url), 'utf8'))
    assert.equal(meta?.title, title)
    assert.ok(meta.description.trim())
  }
})

test('the plugin list icon is exported and included in the package', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.ok(manifest.files.includes('icon.svg'))
  const svg = await readFile(new URL(import.meta.resolve(`${manifest.name}/icon`)), 'utf8')
  assert.match(svg, /<svg\b[^>]*viewBox="0 0 36 36"/u)
})

async function loadBundle(t, ctx = {}) {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let registration
  const elements = []
  const document = { createElement: () => ({ dataset: {}, remove() {} }), head: { appendChild: node => elements.push(node) } }
  runInNewContext(source, { window: { __ModuleLoader__: { load: module => { registration = module } }, addEventListener() {}, removeEventListener() {} },
    document, console, setTimeout, clearTimeout, setInterval, clearInterval, URL, TextDecoder, AbortController,
    fetch: async url => {
      assert.equal(url, 'api/miniflux-reader/status')
      return Response.json({ configured: false })
    },
  })
  assert.equal(registration.id, 'dsh-miniflux-reader')
  const requests = []
  const plugin = registration.factory(name => {
    requests.push(name)
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return {
      ...primitives, Toast: ({ text }) => React.createElement('div', { role: 'alert' }, text),
    }
    throw new Error(`Unexpected runtime import: ${name}`)
  })
  assert.deepEqual(requests, ['react', '@deepseek-ai/dsh-client-ui-primitives'])
  const slots = []
  const disposals = []
  const generation = { id: 1 }
  plugin.apply({
    connection: { generation: { getSnapshot: () => generation, subscribe: () => () => {} } },
    ...ctx,
    effect: fn => { disposals.push(fn()); return () => {} },
    slots: {
      inject: (name, fn) => fn(),
      register: ({ name, key, id }, component) => { slots.push({ name, id: key || id, component }); return () => {} },
    },
  })
  t.after(() => { for (const dispose of disposals.reverse()) dispose?.() })
  assert.equal(elements.length, 1)
  assert.doesNotMatch(source, /BASETEN_API_KEY|X-Auth-Token|@hermes\/plugin-sdk/)
  return slots
}

test('shipped browser bundle registers only the reader, its sidebar entry and bundle settings', async t => {
  const slots = await loadBundle(t)
  assert.deepEqual(slots.map(({ name, id, component }) => [name, id, typeof component]), [
    ['main', 'miniflux-reader', 'function'],
    ['plugins.bundle.config', 'dsh-miniflux-reader', 'function'],
    ['sidebar.panellist', 'miniflux-reader', 'function'],
  ])
})

test('both reader settings buttons open the installed bundle without selecting a standalone panel', async t => {
  const opened = [], panels = []
  const slots = await loadBundle(t, {
    get: name => name === 'pluginNavigation' ? { openBundle: id => opened.push(id) } : undefined,
    layout: { selectPanel: id => panels.push(id) },
  })
  const Page = slots.find(slot => slot.name === 'main').component
  const view = await mount(React.createElement(Page))
  try {
    const settings = view.$$('button').find(button => button.textContent === 'Settings')
    assert.ok(settings, 'Settings button for an unconfigured reader')
    await settle(() => settings.click())
    await settle(() => view.$('[data-control="more"]').click())
    assert.deepEqual(view.$$('[role="menuitem"]').map(item => item.getAttribute('data-value')), ['auto-read', 'shortcuts', 'settings'])
    await settle(() => view.$('[data-value="settings"]').click())
    assert.deepEqual(panels, [])
    assert.deepEqual(opened, ['dsh-miniflux-reader', 'dsh-miniflux-reader'])
  } finally { await view.unmount() }
})

for (const [active, path, navigation] of [
  ['en', 'Plugins → Miniflux Reader → Settings', undefined],
  ['zh-CN', '插件 → Miniflux 阅读器 → 设置', { openBundle() { throw new Error('Access revoked') } }],
]) {
  test(`reader shows the ${active} path when the plugin manager is unavailable`, async t => {
    const slots = await loadBundle(t, {
      get: name => name === 'pluginNavigation' ? navigation : undefined,
      locale: { getSnapshot: () => ({ active }) },
    })
    const Page = slots.find(slot => slot.name === 'main').component
    const view = await mount(React.createElement(Page))
    try {
      await settle(() => view.$$('button').find(button => button.textContent === 'Settings').click())
      assert.ok(view.$('[role="alert"]')?.textContent.includes(path), path)
      assert.ok(!view.$('[data-miniflux-settings]'))
    } finally { await view.unmount() }
  })
}
