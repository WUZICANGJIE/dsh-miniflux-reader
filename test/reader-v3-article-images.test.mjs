/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test, afterEach } from 'node:test'
import { FakeEvent } from './fixtures/dom.mjs'
import { mount, settle } from './fixtures/mount.mjs'
import { jsx } from 'react/jsx-runtime'
import { internals } from './fixtures/reader.mjs'

let mounted
afterEach(async () => { if (mounted) await mounted.unmount(); mounted = null })
const images = (html, base) => {
  const out = []
  const visit = node => { if (node.type === 'image') out.push(node); (node.children || []).forEach(visit) }
  internals.parseArticleHtml(html, base).forEach(visit)
  return out
}

test('stored safe absolute, relative and protocol-relative images resolve against article source', () => {
  const proxy = 'https://rss.example.org/proxy/abc123/aHR0cHM6Ly9pbWcudGVzdC9waG90by5wbmc='
  const nodes = images(`<img src="https://cdn.example.org/photo.png?q=1&amp;x=2" alt="A &amp; B"><img src="../chart.png"><img src="//cdn.example.org/a.png"><img src="${proxy}">`, 'https://news.example.org/posts/story')
  assert.deepEqual(nodes.map(n => n.src), ['https://cdn.example.org/photo.png?q=1&x=2', 'https://news.example.org/chart.png', 'https://cdn.example.org/a.png', proxy])
  assert.equal(nodes[0].alt, 'A & B')
})

const forbidden = [
  'https://user:pass@cdn.example.org/a.png', 'https://user@cdn.example.org/a.png',
  'javascript:alert(1)', 'JaVa&#115;Cript:alert(1)', 'java\tscript:alert(1)',
  'data:image/svg+xml,evil', 'blob:https://cdn.example.org/id', 'file:///a.png',
  'http://127.0.0.1/a', 'http://127.1/a', 'http://2130706433/a', 'http://0x7f000001/a',
  'http://0177.0.0.1/a', 'http://0/a', 'http://10.1.2.3/a', 'http://172.16.1.1/a',
  'http://172.31.255.255/a', 'http://192.168.1.2/a', 'http://169.254.169.254/a',
  'http://100.64.0.1/a', 'http://224.0.0.1/a', 'http://255.255.255.255/a',
  'http://[::1]/a', 'http://[::]/a', 'http://[::ffff:127.0.0.1]/a',
  'http://[0:0:0:0:0:ffff:7f00:1]/a', 'http://[fc00::1]/a', 'http://[fd12::1]/a',
  'http://[fe80::1]/a', 'http://[ff02::1]/a', 'http://[2002:7f00:1::]/a',
  'http://localhost/a', 'http://localhost./a', 'http://a.localhost/a', 'http://printer/a',
  'http://machine.local/a', 'http://nas.lan/a', 'http://box.internal/a', 'http://box.home.arpa/a',
  '//127.1/a', 'http://%31%32%37.0.0.1/a', 'http://cdn.example.org@127.1/a',
  'http://127.1\\@cdn.example.org/a', 'http://127.65535/i', 'http://&#49;&#50;&#55;.1/i',
  'https://u%73er:pw@cdn.example.org/i', 'https://user&#64;cdn.example.org/i',
  '&#106;avascript:evil', 'java&#x0a;script:evil', 'https://nas.local./x', 'http://sub.localhost./x'
]
for (const src of forbidden) test(`rejects unsafe image target ${JSON.stringify(src)}`, () => {
  assert.equal(images(`<img src="${src}" alt="blocked">`, 'https://news.example.org/post')[0].src, '')
})

test('feed <base> tags and encoded scheme strings cannot hijack relative image resolution', () => {
  const base = 'https://news.example.org/posts/story'
  assert.equal(images('<base href="http://127.1/"><img src="i.png">', base)[0].src, 'https://news.example.org/posts/i.png')
  for (const src of ['javascript%3Aevil', 'data%3Aevil', '%zz']) {
    const safe = images(`<img src="${src}">`, base)[0].src
    assert.ok(!safe || new URL(safe).origin === 'https://news.example.org', 'encoded scheme must not escape safe public base')
  }
})

test('decoded Unicode whitespace (NBSP) preserves same-origin resolution and exact path bytes', () => {
  const base = 'https://news.example.org/posts/story'
  assert.equal(
    images('<img src="&#160;//cdn.example.org/p">', base)[0].src,
    'https://news.example.org/posts/%C2%A0//cdn.example.org/p'
  )
  assert.equal(
    images('<img src="photo.png&#160;">', base)[0].src,
    'https://news.example.org/posts/photo.png%C2%A0'
  )
  assert.equal(
    images('<img src="&#160;https://cdn.example.org/p">', base)[0].src,
    'https://news.example.org/posts/%C2%A0https://cdn.example.org/p'
  )
  assert.equal(
    images('<img src="  https://cdn.example.org/p  ">', base)[0].src,
    'https://cdn.example.org/p'
  )
})

test('safe public literal and absolute images work even without a valid source base; unsafe bases refuse relative images', () => {
  for (const src of ['https://8.8.8.8/a.png', 'https://[2001:4860:4860::8888]/a.png', 'http://cdn.example.org/a.png']) {
    assert.equal(images(`<img src="${src}">`, 'not a source URL')[0].src, src)
  }
  for (const base of [undefined, 'javascript:evil', 'http://127.1/post', 'https://user:pass@news.example.org/post']) {
    assert.equal(images('<img src="relative.png">', base)[0].src, '')
  }
})

test('only bounded alt and safe src survive; raw dimensions, style, events, srcset and attributes are discarded', () => {
  const [node] = images(`<img src="https://cdn.example.org/a.png" alt="${'x'.repeat(1000)}" width="9999999" height="9999999" srcset="https://tracker.example.org/2x 2x" style="position:fixed" onerror="steal()" onclick="steal()" class="overlay" id="app" crossorigin="use-credentials" referrerpolicy="unsafe-url">`)
  assert.deepEqual(Object.keys(node).sort(), ['alt', 'src', 'type'])
  assert.equal(node.alt.length, 300)
  assert.equal(images(`<img src="https://cdn.example.org/${'x'.repeat(2050)}">`)[0].src, '')
  assert.equal(images('<svg><image href="https://cdn.example.org/a"></image></svg>').length, 0)
  assert.equal(images('<img src="a" alt="&lt;script&gt;evil&lt;/script&gt;">')[0].alt, '<script>evil</script>')
})

test('image URL resolution stays bounded after base resolution and canonical percent encoding', () => {
  const cases = [
    ['a.png', 'https://news.example.org/' + 'x'.repeat(2200) + '/story'],
    ['https://cdn.example.org/' + '雪'.repeat(500), undefined],
    ['   ', 'https://news.example.org/story']
  ]
  for (const [src, base] of cases) assert.ok(!images(`<img src="${src}">`, base)[0].src, 'unsafe or oversized canonical URL must be discarded')
})

test('mounted stored images use native responsive lazy no-referrer loading without adding CORS or credentials, with safe error fallback', async () => {
  const proxy = 'https://rss.example.org/proxy/signed/encoded-origin'
  const parsed = internals.parseArticleHtml(`<img src="${proxy}" alt="Chart" width="9999999" height="9999999" onerror="steal()"><img src="javascript:evil" alt="Bad">`)
  const render = nodes => jsx('div', { children: internals.renderArticleNodes(nodes) })
  mounted = await mount(render(parsed))
  const img = mounted.$('img')
  assert.ok(img, 'safe stored image must render as an image, not only alt text')
  assert.equal(img.getAttribute('src'), proxy)
  assert.equal(img.getAttribute('alt'), 'Chart')
  assert.equal(img.getAttribute('loading'), 'lazy')
  assert.equal(img.getAttribute('decoding'), 'async')
  assert.equal(img.getAttribute('referrerpolicy'), 'no-referrer')
  assert.equal(img.getAttribute('crossorigin'), null, 'ordinary images must not acquire a new CORS requirement')
  assert.equal(img.style.maxWidth, '100%')
  assert.equal(img.style.height, 'auto')
  assert.equal(img.style.objectFit, 'contain')
  assert.equal(img.getAttribute('width'), null)
  assert.equal(img.getAttribute('height'), null)
  assert.equal(img.getAttribute('srcset'), null)
  assert.match(mounted.$('[data-image="blocked"]').textContent, /Bad/)
  await settle(() => img.dispatchEvent(new FakeEvent('error', { bubbles: false })))
  assert.equal(mounted.$('img'), null, 'failed proxy must not fall back to any other origin')
  assert.match(mounted.$('[data-image="failed"]').textContent, /Chart/)
  await settle(() => mounted.root.render(render(parsed)))
  assert.equal(mounted.$('img'), null, 'unchanged render must not retry failed tracking requests')
  await settle(() => mounted.root.render(render(internals.parseArticleHtml('<img src="https://cdn.example.org/new.png" alt="New">'))))
  assert.equal(mounted.$('img').getAttribute('src'), 'https://cdn.example.org/new.png')
  assert.match(internals.articleText('<p>Body</p><img src="https://cdn.example.org/a.png" alt="Chart">').text, /Body[\s\S]*\[Image: Chart\]/)
})
