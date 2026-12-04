/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * F-R1 regression - a tag or entity NAME must never resolve to an inherited Object property.
 *
 * Review finding: ``TAG_MAP[tag.name]`` on a plain object literal resolves prototype
 * properties, so ``<constructor>evil</constructor>`` produced ``tag = Object`` and real React
 * rendering threw "Objects are not valid as a React child".
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { internals } from './fixtures/reader.mjs'

const PROTOTYPE_NAMES = [
  'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf',
  'propertyIsEnumerable', 'toLocaleString', '__defineGetter__', '__defineSetter__',
  '__lookupGetter__', '__lookupSetter__'
]

const renderBody = html =>
  renderToStaticMarkup(
    internals.ReaderView({
      state: {
        status: 'ready', error: null, view: 'unread', categoryId: null, feedId: null,
        limit: 25, offset: 0, total: 1, scopeKey: 'local/default', configured: true,
        categories: [], feeds: [], entries: [], selectedId: 7, articleStatus: 'ready',
        articleError: null, pendingHandoff: null,
        article: { id: 7, title: 'T', url: '', author: '', published_at: '', status: 'unread', starred: false, reading_time: 1, feed_id: 1, feed_title: 'F', content: html }
      },
      actions: new Proxy({}, { get: () => () => {} })
    })
  )

describe('F-R1 prototype property names', () => {
  it('does not crash real React rendering for any prototype tag name', () => {
    for (const name of PROTOTYPE_NAMES) {
      const html = `<${name}>evil</${name}>`
      assert.doesNotThrow(() => renderBody(html), `<${name}> crashed the renderer`)
    }
  })

  it('every parsed element tag is a plain string', () => {
    for (const name of [...PROTOTYPE_NAMES, 'p', 'div', '__proto__']) {
      const walk = nodes => {
        for (const node of nodes) {
          if (node.type === 'element') {
            assert.equal(typeof node.tag, 'string', `<${name}> produced a non-string tag`)
            walk(node.children)
          }
        }
      }
      walk(internals.parseArticleHtml(`<${name}>x</${name}>`))
    }
  })

  it('unwraps a prototype-named tag and keeps its text', () => {
    for (const name of PROTOTYPE_NAMES) {
      const html = renderBody(`<${name}>still readable</${name}>`)
      assert.match(html, /still readable/, `<${name}> lost its text`)
      assert.ok(!html.includes(`<${name}`), `<${name}> reached the markup`)
    }
  })

  it('a prototype-named entity does not inject a function source into the text', () => {
    for (const name of [...PROTOTYPE_NAMES, 'proto']) {
      const decoded = internals.decodeEntities(`before &${name}; after`)
      assert.ok(!decoded.includes('native code'), `&${name}; leaked a function body`)
      assert.ok(!decoded.includes('function'), `&${name}; leaked a function`)
      assert.equal(decoded, `before &${name}; after`, `&${name}; was wrongly decoded`)
    }
  })

  it('__proto__ cannot reach the tag map or pollute it', () => {
    internals.parseArticleHtml('<__proto__>x</__proto__>')
    assert.equal(internals.parseArticleHtml('<p>probe</p>')[0].tag, 'p')
    assert.doesNotThrow(() => renderBody('<__proto__>x</__proto__>'))
  })

  it('a real allowlisted tag still maps normally', () => {
    const nodes = internals.parseArticleHtml('<p>kept</p><strong>bold</strong>')
    assert.deepEqual(nodes.map(n => n.tag), ['p', 'strong'])
  })
})

describe('F-R1 cleanup - table rows get a tbody', () => {
  it('synthesizes a tbody so React does not warn about tr inside table', () => {
    const nodes = internals.parseArticleHtml('<table><tr><td>c</td></tr></table>')
    const table = nodes.find(n => n.tag === 'table')
    assert.ok(table, 'no table was produced')
    assert.deepEqual(table.children.filter(c => c.type === 'element').map(c => c.tag), ['tbody'])
    const tbody = table.children.find(c => c.tag === 'tbody')
    assert.deepEqual(tbody.children.map(c => c.tag), ['tr'])
  })

  it('leaves an explicit thead/tbody alone', () => {
    const nodes = internals.parseArticleHtml(
      '<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>c</td></tr></tbody></table>')
    const table = nodes.find(n => n.tag === 'table')
    assert.deepEqual(
      table.children.filter(c => c.type === 'element').map(c => c.tag), ['thead', 'tbody'])
  })

  it('a rendered table emits no bare tr child of table', () => {
    const html = renderBody('<table><tr><td>cell</td></tr></table>')
    assert.match(html, /<tbody>/)
    assert.ok(!/<table[^>]*>\s*<tr/.test(html), 'a tr is still a direct child of table')
    assert.match(html, /cell/)
  })
})
