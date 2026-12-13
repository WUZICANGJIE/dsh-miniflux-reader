import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import React from 'react'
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

test('shipped browser bundle loads from host identities and registers a global panel', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let registration
  const elements = []
  const document = { createElement: () => ({ dataset: {}, remove() {} }), head: { appendChild: node => elements.push(node) } }
  runInNewContext(source, { window: { __ModuleLoader__: { load: module => { registration = module } }, addEventListener() {}, removeEventListener() {} }, document, console, setTimeout, clearTimeout })
  assert.equal(registration.id, 'dsh-miniflux-reader')
  const requests = []
  const plugin = registration.factory(name => {
    requests.push(name)
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`Unexpected runtime import: ${name}`)
  })
  assert.deepEqual(requests, ['react', '@deepseek-ai/dsh-client-ui-primitives'])
  const slots = []
  const disposals = []
  plugin.apply({
    connection: { generation: { subscribe: () => () => {} } },
    effect: fn => { disposals.push(fn()); return () => {} },
    slots: {
      inject: (name, fn) => { slots.push(['scope', name]); return fn() },
      register: (slot, component) => { slots.push(['register', slot.name, slot.key || slot.id, typeof component]); return () => {} },
    },
  })
  assert.ok(slots.some(s => s[0] === 'register' && s[1] === 'main' && s[2] === 'miniflux-reader'))
  assert.ok(slots.some(s => s[0] === 'register' && s[1] === 'sidebar.panellist'))
  assert.ok(slots.some(s => s[0] === 'register' && s[1] === 'settings.section' && s[2] === 'miniflux-reader'))
  assert.ok(slots.some(s => s[0] === 'register' && s[1] === 'plugins.bundle.config' && s[2] === 'dsh-miniflux-reader'))
  assert.equal(elements.length, 1)
  assert.doesNotMatch(source, /BASETEN_API_KEY|X-Auth-Token|@hermes\/plugin-sdk/)
  for (const dispose of disposals.reverse()) dispose?.()
})
