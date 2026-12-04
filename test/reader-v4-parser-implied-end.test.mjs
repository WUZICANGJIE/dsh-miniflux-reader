/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * Feed HTML often leaves <p> and <li> unclosed. The tokenizer used to nest every following
 * paragraph inside the previous one, and its parent lookup and closing-tag scans walked an
 * unbounded open-tag stack, so a long malformed body froze the reader for ~0.5 s per open.
 * It now applies the HTML parser's implied end tags for p/li/dt/dd and bounds the stack.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { internals } from './fixtures/reader.mjs'

const parse = html => internals.parseArticleHtml(html, 'https://example.test/a')
/** A compact shape: element tags with children, text as strings. */
const shape = nodes => nodes.map(n => n.type === 'text' ? n.value : n.type === 'element' ? { [n.tag]: shape(n.children) } : n.type)

describe('implied end tags', () => {
  it('unclosed paragraphs are siblings', () => {
    assert.deepEqual(shape(parse('<p>one<p>two<p>three')), [{ p: ['one'] }, { p: ['two'] }, { p: ['three'] }])
  })

  it('block elements close an open paragraph; inline ones do not', () => {
    assert.deepEqual(shape(parse('<p>intro<div>block</div><p>a <b>bold<i>x</i></b> end')), [
      { p: ['intro'] }, { div: ['block'] }, { p: ['a ', { b: ['bold', { i: ['x'] }] }, ' end'] }
    ])
    assert.deepEqual(shape(parse('<p>before<hr>after')), [{ p: ['before'] }, { hr: [] }, 'after'])
  })

  it('a table cell is a boundary for closing an outer paragraph', () => {
    assert.deepEqual(shape(parse('<table><tbody><tr><td><p>cell<p>next</td></tr></tbody></table>')), [
      { table: [{ tbody: [{ tr: [{ td: [{ p: ['cell'] }, { p: ['next'] }] }] }] }] }
    ])
  })

  it('unclosed list items are siblings, nested lists stay nested', () => {
    assert.deepEqual(shape(parse('<ul><li>a<ul><li>b<li>c</ul><li>d</ul>')), [
      { ul: [{ li: ['a', { ul: [{ li: ['b'] }, { li: ['c'] }] }] }, { li: ['d'] }] }
    ])
  })

  it('unclosed dt/dd alternate as siblings', () => {
    assert.deepEqual(shape(parse('<dl><dt>term<dd>one<dd>two<dt>next</dl>')), [
      { dl: [{ dt: ['term'] }, { dd: ['one'] }, { dd: ['two'] }, { dt: ['next'] }] }
    ])
  })

  it('dropped subtrees still swallow everything inside them, implied tags included', () => {
    // <svg> is inline: it does not close the paragraph, and nothing inside it renders.
    assert.deepEqual(shape(parse('<p>keep<svg><p>gone</p><li>gone</svg>after')), [{ p: ['keepafter'] }])
  })
})

describe('text that only looks like markup', () => {
  it("a bare '<' is text and cannot swallow the rest of the body", () => {
    assert.deepEqual(shape(parse("<p>if a < b then it isn't hard</p><p>next <b>bold</b></p>")), [
      { p: ["if a < b then it isn't hard"] }, { p: ['next ', { b: ['bold'] }] }
    ])
    assert.deepEqual(shape(parse('<p>1 <2 and <3, x<</p>')), [{ p: ['1 <2 and <3, x<'] }])
  })

  it('raw-text elements end at their own close tag, whatever the case and the text before', () => {
    const body = '<p>' + 'İ'.repeat(40) + '<SCRIPT>bad()</ScRiPt>after</p><style>.x{}</STYLE><p>tail</p>'
    assert.deepEqual(shape(parse(body)), [{ p: ['İ'.repeat(40) + 'after'] }, { p: ['tail'] }])
  })
})

describe('bounded tokenizer cost', () => {
  const best = html => {
    let fastest = Infinity
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now()
      parse(html)
      fastest = Math.min(fastest, performance.now() - t0)
    }
    return fastest
  }

  for (const [name, unit] of [['unclosed unknown tags', '<font>text '], ['stray closing tags over unclosed ones', '<font>a </span>b '], ['unclosed paragraphs', '<p>text '], ['many raw-text elements', '<style>.a{}</style><p>x</p>']]) {
    it(`${name} grow linearly`, () => {
      const small = best(unit.repeat(5000))
      const large = best(unit.repeat(20000))
      // Linear: about 4x. The old quadratic walk was about 16x.
      assert.ok(large / Math.max(small, 0.5) < 9, `${name}: ${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`)
    })
  }

  it('text past a very deep unclosed nesting still renders in order', () => {
    const nodes = parse('<span>'.repeat(1000) + 'deep text' + '</span>'.repeat(1000) + '<p>after</p>')
    const text = JSON.stringify(nodes)
    assert.ok(text.indexOf('deep text') !== -1 && text.indexOf('deep text') < text.indexOf('after'))
  })
})
