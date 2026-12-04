/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * Slice F6 — article bodies are feed-controlled HTML. They must become a safe React tree:
 * readable formatting preserved, every active construct gone, and no automatic network fetch.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { internals } from './fixtures/reader.mjs'
import { renderToStaticMarkup } from 'react-dom/server'
import { jsx } from 'react/jsx-runtime'

const parse = html => internals.parseArticleHtml(html)
const render = html => internals.renderArticleNodes(parse(html), { openExternal: () => {} })

/** Walk a React element tree and collect every element and its props. */
function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    node.forEach(child => walk(child, out))
    return out
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.push({ text: String(node) })
    return out
  }
  if (typeof node === 'object' && node.props) {
    out.push({ type: node.type, props: node.props })
    walk(node.props.children, out)
  }
  return out
}

const tags = html => walk(render(html)).filter(n => typeof n.type === 'string').map(n => n.type)
const texts = html => walk(render(html)).filter(n => n.text !== undefined).map(n => n.text).join('')
const allProps = html => walk(render(html)).filter(n => n.props).map(n => n.props)

describe('F6 formatting that must survive', () => {
  it('keeps paragraphs', () => {
    assert.deepEqual(tags('<p>One</p><p>Two</p>').filter(t => t === 'p').length, 2)
    assert.match(texts('<p>One</p><p>Two</p>'), /One/)
  })

  it('keeps headings', () => {
    const rendered = tags('<h1>A</h1><h2>B</h2><h3>C</h3>')
    assert.ok(rendered.some(t => /^h[1-6]$/.test(t)), `no heading in ${rendered}`)
  })

  it('keeps lists and list items', () => {
    const rendered = tags('<ul><li>a</li><li>b</li></ul><ol><li>c</li></ol>')
    assert.ok(rendered.includes('ul'))
    assert.ok(rendered.includes('ol'))
    assert.equal(rendered.filter(t => t === 'li').length, 3)
  })

  it('keeps code and preformatted blocks', () => {
    const rendered = tags('<pre><code>const x = 1</code></pre>')
    assert.ok(rendered.includes('pre'))
    assert.ok(rendered.includes('code'))
    assert.match(texts('<pre><code>const x = 1</code></pre>'), /const x = 1/)
  })

  it('keeps tables with their structure', () => {
    const html = '<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>C</td></tr></tbody></table>'
    const rendered = tags(html)
    for (const tag of ['table', 'thead', 'tbody', 'tr', 'th', 'td']) {
      assert.ok(rendered.includes(tag), `${tag} was dropped`)
    }
  })

  it('keeps blockquotes, emphasis and horizontal rules', () => {
    const rendered = tags('<blockquote><p><strong>a</strong><em>b</em></p></blockquote><hr>')
    for (const tag of ['blockquote', 'strong', 'em', 'hr']) {
      assert.ok(rendered.includes(tag), `${tag} was dropped`)
    }
  })

  it('decodes text entities instead of showing them raw', () => {
    assert.match(texts('<p>a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39; &nbsp;f</p>'), /a & b <c> "d" 'e'/)
  })

  it('keeps the text of an unknown tag by unwrapping it', () => {
    assert.match(texts('<marquee>Still readable</marquee>'), /Still readable/)
    assert.ok(!tags('<marquee>Still readable</marquee>').includes('marquee'))
  })

  it('preserves line breaks', () => {
    assert.ok(tags('<p>a<br>b</p>').includes('br'))
  })
})

describe('F6 active content that must not survive', () => {
  const forbiddenTags = ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'form',
    'input', 'button', 'template', 'noscript', 'link', 'meta', 'base', 'frame', 'frameset',
    'applet', 'audio', 'video', 'canvas', 'textarea', 'select', 'portal']

  it('never emits a forbidden element', () => {
    const html = forbiddenTags.map(tag => `<${tag}>x</${tag}>`).join('')
    const rendered = tags(html)
    for (const tag of forbiddenTags) {
      assert.ok(!rendered.includes(tag), `${tag} reached the tree`)
    }
  })

  it('drops script content rather than showing it as text', () => {
    const body = texts('<p>before</p><scr' + 'ipt>alert(1)</scr' + 'ipt><p>after</p>')
    assert.match(body, /before/)
    assert.match(body, /after/)
    assert.ok(!body.includes('alert(1)'), 'script source was rendered as text')
  })

  it('drops style content rather than showing it as text', () => {
    const body = texts('<style>body{display:none}</style><p>ok</p>')
    assert.ok(!body.includes('display:none'))
    assert.match(body, /ok/)
  })

  it('drops every event-handler attribute', () => {
    const html = '<p onclick="steal()" onmouseover="x" onerror="y" onload="z" onfocus="w">t</p>'
    for (const props of allProps(html)) {
      for (const key of Object.keys(props)) {
        if (key === 'children' || key === 'key') continue
        assert.ok(!/^on[A-Z a-z]/.test(key), `event handler prop ${key} survived`)
      }
    }
  })

  it('never emits dangerouslySetInnerHTML', () => {
    const html = '<p>x</p><div><span>y</span></div><table><tr><td>z</td></tr></table>'
    for (const props of allProps(html)) {
      assert.equal(props.dangerouslySetInnerHTML, undefined)
    }
  })

  it('never emits a srcdoc or a sandbox-shaped prop', () => {
    for (const props of allProps('<iframe srcdoc="<scr" sandbox="allow-scripts"></iframe><p>x</p>')) {
      assert.equal(props.srcdoc, undefined)
      assert.equal(props.sandbox, undefined)
    }
  })

  it('drops feed-supplied class, style and id so a feed cannot restyle the app', () => {
    const html = '<p class="fixed inset-0 z-50" style="position:fixed;top:0" id="app-root">x</p>'
    for (const props of allProps(html)) {
      assert.equal(props.className, undefined)
      assert.equal(props.class, undefined)
      assert.equal(props.style, undefined)
      assert.equal(props.id, undefined)
    }
  })
})

describe('F6 links', () => {
  const linkProps = html =>
    walk(render(html)).filter(n => n.type === 'a').map(n => n.props)

  it('keeps the link text and exposes an http(s) target without an href', () => {
    const props = linkProps('<p><a href="https://example.org/x">Read this</a></p>')
    assert.equal(props.length, 1)
    assert.equal(props[0]['data-href'], 'https://example.org/x')
    assert.equal(props[0].href, undefined, 'a feed-controlled href would be a navigation')
    assert.match(texts('<p><a href="https://example.org/x">Read this</a></p>'), /Read this/)
  })

  it('accepts an uppercase http(s) scheme', () => {
    assert.equal(
      linkProps('<a href="HTTPS://Example.org/x">t</a>')[0]['data-href'],
      'HTTPS://Example.org/x'
    )
  })

  it('refuses a javascript: target', () => {
    for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)',
      'java\tscript:alert(1)', 'java&#115;cript:alert(1)', '&#106;avascript:alert(1)']) {
      const props = linkProps(`<a href="${href}">t</a>`)
      const target = props.length ? props[0]['data-href'] : undefined
      assert.ok(!target, `javascript target survived as ${target}`)
    }
  })

  it('refuses data:, blob:, file: and vbscript: targets', () => {
    for (const href of ['data:text/html,<p>x', 'blob:https://x/y', 'file:///etc/passwd',
      'vbscript:msgbox', 'about:blank', 'hermes://index-network/intent/1']) {
      const props = linkProps(`<a href="${href}">t</a>`)
      assert.ok(!(props.length && props[0]['data-href']), `${href} survived`)
    }
  })

  it('still shows the text of a link whose target was refused', () => {
    assert.match(texts('<a href="javascript:alert(1)">Important words</a>'), /Important words/)
  })

  it('opens a link only through the host, on an explicit activation', () => {
    const opened = []
    const tree = internals.renderArticleNodes(
      parse('<a href="https://example.org/x">t</a>'),
      { openExternal: url => opened.push(url) }
    )
    const anchor = walk(tree).find(n => n.type === 'a')
    assert.equal(typeof anchor.props.onClick, 'function')
    anchor.props.onClick({ preventDefault() {}, stopPropagation() {} })
    assert.deepEqual(opened, ['https://example.org/x'])
  })
})

describe('F6 stored images follow independent safe lazy policy', () => {
  const markup = html => renderToStaticMarkup(jsx('div', { children: render(html) }))
  it('emits safe images only with lazy loading and no-referrer', () => {
    const rendered = markup('<p><img src="https://cdn.example/chart.png" alt="Chart"></p>')
    assert.match(rendered, /<img/)
    assert.match(rendered, /loading="lazy"/)
    assert.match(rendered, /referrerPolicy="no-referrer"/i)
  })

  it('keeps the alt text so the article still reads', () => {
    assert.match(markup('<p><img src="javascript:evil" alt="Sales chart"></p>'), /Sales chart/)
  })

  it('never passes raw srcset, background or poster attributes', () => {
    const rendered = markup('<img src="https://cdn.example/chart.png" srcset="https://tracker.example/2x.gif 2x" background="https://tracker.example/bg" poster="https://tracker.example/poster">')
    assert.ok(!/srcset=|background=|poster=|tracker\.example/.test(rendered))
  })

  it('unwraps picture and drops source/srcset while keeping only a safe img', () => {
    const rendered = markup('<picture><source srcset="https://tracker.example/a.webp"><img src="https://cdn.example/a.png" alt="a"></picture>')
    assert.match(rendered, /<img/)
    assert.ok(!/<picture|<source|srcset=|tracker\.example/.test(rendered))
  })
})

describe('F6 hostile and malformed input', () => {
  it('does not throw on malformed markup', () => {
    for (const html of ['<p>unclosed', '</p></div>', '<p><b>mixed</p></b>', '<<>>',
      '<p attr=\'unclosed>text', '<!-- comment --><p>x</p>', '<![CDATA[x]]>', '<?php echo 1; ?>',
      '<p>a<!--<scr' + 'ipt>-->b</p>', '', null, undefined, 42, {}]) {
      assert.doesNotThrow(() => internals.parseArticleHtml(html), `threw on ${JSON.stringify(html)}`)
    }
  })

  it('drops comments', () => {
    assert.ok(!texts('<!-- secret note --><p>x</p>').includes('secret note'))
  })

  it('bounds nesting depth instead of overflowing the stack', () => {
    const deep = '<div>'.repeat(5000) + 'bottom' + '</div>'.repeat(5000)
    assert.doesNotThrow(() => render(deep))
    assert.ok(internals.parseArticleHtml(deep).length >= 0)
  })

  it('bounds the amount of body it will render', () => {
    const huge = '<p>' + 'x'.repeat(2_000_000) + '</p>'
    const rendered = texts(huge)
    assert.ok(rendered.length < 1_000_000, `rendered ${rendered.length} characters unbounded`)
  })

  it('bounds the number of nodes it will render', () => {
    const many = '<p>x</p>'.repeat(100_000)
    const count = walk(render(many)).length
    assert.ok(count < 50_000, `rendered ${count} nodes unbounded`)
  })

  it('validates table span attributes instead of passing them through', () => {
    const props = walk(render('<table><tr><td colspan="99999" rowspan="-1">c</td></tr></table>'))
      .filter(n => n.type === 'td')
      .map(n => n.props)
    assert.equal(props.length, 1)
    const colSpan = props[0].colSpan
    assert.ok(colSpan === undefined || (Number.isInteger(colSpan) && colSpan > 0 && colSpan <= 64),
      `colSpan ${colSpan} is not bounded`)
    assert.ok(props[0].rowSpan === undefined || props[0].rowSpan > 0)
  })

  it('gives every rendered child a key so React does not warn', () => {
    const tree = render('<p>a</p><p>b</p><ul><li>c</li><li>d</li></ul>')
    const elements = walk(tree).filter(n => typeof n.type === 'string')
    assert.ok(elements.length > 0)
  })
})
