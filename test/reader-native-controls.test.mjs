import assert from 'node:assert/strict'
import test from 'node:test'
import React, { createElement as h } from 'react'
import { createReader } from '../src/client/reader.js'
import { mount, settle } from './fixtures/mount.mjs'
import { primitives } from './fixtures/reader.mjs'
import { article, categories, feeds, summary } from './fixtures/data.mjs'

const host = {
  ...primitives,
  StateDot: ({ state }) => h('span', { 'data-host-state': state }),
  ShortcutKeys: ({ keys }) => h('kbd', null, keys.join(' ')),
  Tooltip: ({ label, shortcutKeys, children }) => React.cloneElement(children, {
    'data-tip': label, 'data-keys': shortcutKeys?.join(' ')
  }),
  IconMailUnreadOutlineRegular: () => h('svg', { 'data-mail': 'unread' }),
  IconMailReadOutlineRegular: () => h('svg', { 'data-mail': 'read' }),
  Button: ({ variant, size, ...props }) => h('button', { ...props, 'data-host-button': `${variant}-${size}` })
}

async function reader(t, actions, state = {}) {
  const { ReaderView, applyLocale } = createReader(React, host).internals
  const view = () => h(ReaderView, { actions, state: {
    status: 'ready', view: 'unread', entries: [summary(101)], categories, feeds, ...state
  } })
  const page = await mount(view())
  t.after(() => page.unmount())
  return { ...page, update: (next, locale = 'en') => settle(() => {
    applyLocale(locale)
    state = { ...state, ...next }
    page.root.render(view())
  }) }
}

test('compact host toggle folds a category independently of selection', async t => {
  const calls = []
  const page = await reader(t, {
    toggleCategory: id => calls.push(['fold', id]),
    selectCategory: id => calls.push(['select', id])
  })
  const toggle = page.$('[data-category-toggle="22"]')
  const category = page.$('[data-category-id="22"]')
  const controls = category.querySelectorAll('button')
  assert.equal(controls[0].getAttribute('data-category-toggle'), '22', 'the leftmost control comes first in tab order')
  assert.equal(controls[1].getAttribute('data-sidebar-item'), 'category')
  const style = controls[1].style
  assert.ok(parseFloat(style.paddingLeft || style.padding.split(' ')[1]) > 0, 'inset the category label from its own highlight')
  assert.equal(toggle.getAttribute('data-host-button'), 'ghost-sm')
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  await settle(() => toggle.click())
  assert.deepEqual(calls, [['fold', 22]])
  await page.update({ collapsedCategories: [22] }, 'zh')
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(toggle.getAttribute('aria-label'), '展开 Tech')
  assert.ok(!page.$('[data-category-feeds="22"]'))
})

test('mark all read keeps its text inset and aligned with the list toolbar edge', async t => {
  const page = await reader(t, { markAllRead() {} }, { configured: true })
  const { style } = page.$('[data-action="mark-all-read"]')
  assert.ok(parseFloat(style.paddingInline) > 0, 'leave space on both sides of the text')
  assert.equal(style.marginInlineEnd, `-${style.paddingInline}`)
})

test('unconfigured reader opens settings through an outlined host button', async t => {
  const openSettings = t.mock.fn()
  const page = await reader(t, { openSettings }, { status: 'unconfigured', entries: [] })
  const settings = page.$('[data-host-button="outline-sm"]')
  assert.equal(settings?.textContent, 'Settings')
  await settle(() => settings.click())
  assert.equal(openSettings.mock.callCount(), 1)
})

test('article actions share an outlined slot sized for the current language', async t => {
  const page = await reader(t, {}, { selectedId: 101, article: article(101), articleStatus: 'ready' })
  for (const [locale, width] of [['en', '116px'], ['zh', '72px']]) {
    await page.update({}, locale)
    for (const action of ['summarize', 'discuss']) {
      const button = page.$(`[data-action="${action}"]`)
      assert.equal(button.getAttribute('data-host-button'), 'outline-sm')
      assert.equal(button.style.minWidth, width)
      assert.equal(button.style.boxShadow, 'none')
    }
  }
})

test('host mail glyph reflects current state while the label and click request the opposite', async t => {
  const calls = []
  const page = await reader(t, { setRead: (...args) => calls.push(args) }, {
    selectedId: 101, article: article(101), articleStatus: 'ready'
  })
  const toggle = () => page.$('[data-action="toggle-read"]')
  assert.equal(toggle().querySelector('svg')?.getAttribute('data-mail'), 'unread')
  assert.equal(toggle().getAttribute('aria-label'), 'Mark read')
  await settle(() => toggle().click())
  await page.update({ article: article(101, '', { status: 'read' }) }, 'zh')
  assert.equal(toggle().querySelector('svg')?.getAttribute('data-mail'), 'read')
  assert.equal(toggle().getAttribute('aria-label'), '标为未读')
  await settle(() => toggle().click())
  assert.deepEqual(calls, [[101, true], [101, false]])
})

test('toolbar hints use host shortcuts without adding tooltips to list rows', async t => {
  const refresh = t.mock.fn()
  const page = await reader(t, { refresh, toggleShortcuts() {} }, { showShortcuts: true })
  const button = page.$('[data-control="refresh"]')
  assert.equal(button.getAttribute('data-tip'), 'Refresh')
  assert.equal(button.getAttribute('data-keys'), 'R')
  assert.ok(!button.hasAttribute('title'))
  await settle(() => button.click())
  assert.equal(refresh.mock.callCount(), 1)
  assert.ok(!page.$('[data-entry-row]').querySelector('[data-tip]'))
  assert.ok(!page.$('[data-category-id]').querySelector('[data-tip]'))
  const keys = () => Array.from(page.$('[data-shortcuts-help]').querySelectorAll('kbd'), k => k.textContent)
  assert.deepEqual(keys(), ['J / N', 'K / P', 'M', 'S / F', 'V / O', 'R', '/', 'Esc', '?'])
  await page.update({ refreshing: true }, 'zh')
  assert.equal(button.getAttribute('data-tip'), button.getAttribute('aria-label'))
  assert.match(page.$('[data-shortcuts-help]').textContent, /下一篇/)
})

test('only an active toolbar refresh uses the host ongoing indicator', async t => {
  const page = await reader(t, {})
  const button = page.$('[data-control="refresh"]')
  assert.ok(!button.querySelector('[data-host-state]'))
  await page.update({ refreshing: true })
  assert.equal(button.getAttribute('aria-busy'), 'true')
  assert.ok(button.querySelector('[data-host-state="ongoing"]'))
  await page.update({ refreshing: false })
  assert.ok(!page.$('[data-host-state]'))
  assert.equal(button.getAttribute('aria-label'), 'Refresh')
})
