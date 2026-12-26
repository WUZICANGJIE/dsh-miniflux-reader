// Disposable Miniflux API for host integration. Never points at a real account.
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

export function createMockMiniflux({ beforeRequest } = {}) {
  const calls = []
  const categories = [
    { id: 1, title: 'Technology', hide_globally: false },
    { id: 2, title: 'Hidden category', hide_globally: true },
  ]
  const feeds = [
    { id: 1, title: 'Engineering', site_url: 'https://example.org', category: categories[0] },
    { id: 2, title: 'Hidden feed', site_url: 'https://example.org', category: categories[0], hide_globally: true },
    { id: 3, title: 'Category feed', site_url: 'https://example.org', category: categories[1] },
  ]
  const entries = Array.from({ length: 650 }, (_, i) => ({
    id: 650 - i, user_id: 1, feed_id: i % 3 + 1, feed: feeds[i % 3],
    title: `Article ${650 - i}`, url: `https://example.org/articles/${650 - i}`,
    status: 'unread', starred: i % 7 === 0, author: 'Example author', reading_time: 3,
    published_at: '2026-11-12T00:00:00Z',
    content: '<h2>Stored article</h2><p>This is the body stored in Miniflux.</p><p><a href="javascript:alert(1)">Unsafe link</a></p><script>alert(1)</script><img src="https://example.org/image.png" onerror="alert(1)" alt="Example image">',
  }))
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    let body = ''
    for await (const chunk of req) body += chunk
    const data = body ? JSON.parse(body) : null
    const call = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: data }
    calls.push(call)
    const send = (code, value) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (req.headers['x-auth-token'] !== 'fixture-token') return send(401, { error_message: 'Unauthorized' })
    if (await beforeRequest?.({ call, req, res, send })) return
    if (req.method === 'GET' && url.pathname === '/v1/me') return send(200, { id: 1, username: 'fixture' })
    if (req.method === 'GET' && url.pathname === '/v1/version') return send(200, { version: '2.3.6' })
    if (req.method === 'GET' && url.pathname === '/v1/categories') return send(200, categories.map(category => ({ ...category, total_unread: entries.filter(e => e.feed.category.id === category.id && e.status === 'unread').length, feed_count: feeds.filter(f => f.category.id === category.id).length })))
    if (req.method === 'GET' && url.pathname === '/v1/feeds') return send(200, feeds)
    if (req.method === 'GET' && url.pathname === '/v1/feeds/counters') return send(200, {
      unreads: Object.fromEntries(feeds.map(f => [f.id, entries.filter(e => e.feed_id === f.id && e.status === 'unread').length])),
      reads: Object.fromEntries(feeds.map(f => [f.id, entries.filter(e => e.feed_id === f.id && e.status === 'read').length])),
    })
    if (req.method === 'GET' && ['/v1/entries', '/v1/entries/ids'].includes(url.pathname)) {
      const q = url.searchParams
      let rows = entries.filter(e => (!q.has('status') || e.status === q.get('status')) && (!q.has('starred') || e.starred === (q.get('starred') === 'true')) && (!q.has('feed_id') || e.feed_id === Number(q.get('feed_id'))) && (!q.has('category_id') || e.feed.category.id === Number(q.get('category_id'))) && (!q.has('before_entry_id') || e.id < Number(q.get('before_entry_id'))) && (q.get('globally_visible') !== 'true' || !e.feed.hide_globally && !e.feed.category.hide_globally) && (!q.has('search') || e.title.toLowerCase().includes(q.get('search').toLowerCase())))
      const total = rows.length
      rows = rows.slice(Number(q.get('offset') || 0), Number(q.get('offset') || 0) + Number(q.get('limit') || 100))
      if (url.pathname === '/v1/entries/ids') return send(200, { total, entry_ids: rows.map(row => row.id) })
      return send(200, { total, entries: rows })
    }
    const detail = url.pathname.match(/^\/v1\/entries\/(\d+)$/)
    if (req.method === 'GET' && detail) return send(entries.some(e => e.id === Number(detail[1])) ? 200 : 404, entries.find(e => e.id === Number(detail[1])) || {})
    if (req.method === 'PUT' && url.pathname === '/v1/entries') {
      for (const entry of entries.filter(e => data.entry_ids.includes(e.id))) {
        if (data.status !== undefined) entry.status = data.status
        if (data.starred !== undefined) entry.starred = data.starred
      }
      return send(204)
    }
    const bulk = url.pathname.match(/^\/v1\/(users|feeds|categories)\/(\d+)\/mark-all-as-read$/)
    if (req.method === 'PUT' && bulk) {
      for (const entry of entries) if (bulk[1] === 'users' || bulk[1] === 'feeds' && entry.feed_id === Number(bulk[2]) || bulk[1] === 'categories' && entry.feed.category.id === Number(bulk[2])) entry.status = 'read'
      return send(204)
    }
    send(404, { error_message: 'Unsupported fixture route' })
  })
  return { server, calls, entries }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = createMockMiniflux()
  server.listen(Number(process.argv[2] || 13991), '127.0.0.1', () => console.log(`Mock Miniflux listening on ${server.address().port}`))
}
