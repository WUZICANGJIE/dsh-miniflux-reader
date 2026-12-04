/**
 * A synthetic Miniflux library behind the REST fixture, answering exactly the shapes
 * `dashboard/plugin_api.py` returns (list with cursor, article, the two desired-state writes).
 *
 * The library holds canonical read/starred state, so a test can mark a page read and check
 * what the NEXT page really contains - the counterexample offset paging fails.
 */
import * as data from './data.mjs'
import { createRestFixture, deferred } from './rest.mjs'

export function createLibrary({ count = 60, newest = 1000, limitDefault = 25 } = {}) {
  /** id -> { status, starred } */
  const server = new Map()
  for (let i = 0; i < count; i += 1) server.set(newest - i, { status: 'unread', starred: false })
  const writes = []
  /** When set, write handlers return `deferred(...)` so a test controls their completion. */
  const hold = { status: false, starred: false }
  /** Optional hooks a test can use to shape a write's response. */
  const hooks = { status: null, starred: null }

  const matches = (view, state) =>
    view === 'unread' ? state.status === 'unread' : view === 'starred' ? state.starred : true

  const fixture = createRestFixture()
    .on('/status', { configured: true, base_url: 'https://rss.example.test' })
    .on('/categories', { categories: data.categories })
    .on('/feeds', { feeds: data.feeds })
    .on('/reset', { cleared: true })
    .on('/entries', query => {
      const view = query.get('view') || 'unread'
      const limit = Number(query.get('limit') || limitDefault)
      const cursor = query.get('before_entry_id')
      let ids = [...server.keys()].sort((a, b) => b - a).filter(id => matches(view, server.get(id)))
      if (cursor) ids = ids.filter(id => id < Number(cursor))
      // Miniflux applies offset AFTER filtering - which is exactly why offset paging skips.
      const offset = Number(query.get('offset') || 0)
      const page = ids.slice(offset, offset + limit)
      return {
        total: ids.length,
        limit,
        offset: 0,
        before_entry_id: cursor ? Number(cursor) : null,
        view,
        search: query.get('search'),
        entries: page.map(id => data.summary(id, server.get(id)))
      }
    })
    .on('/entries/status', (query, call) => {
      const body = call.opts.body
      writes.push({ kind: 'status', body })
      const answer = () => {
        if (hooks.status) return hooks.status(body)
        for (const id of body.entry_ids) if (server.has(id)) server.get(id).status = body.status
        return {
          entries: body.entry_ids.filter(id => server.has(id)).map(id => ({ id, ...server.get(id) })),
          missing: body.entry_ids.filter(id => !server.has(id)),
          outcome: 'applied',
          uncertain: false
        }
      }
      return hold.status ? deferredCall(answer) : answer()
    })
    .match(/^\/entries\/\d+\/starred$/, (query, call) => {
      const id = Number(call.bare.split('/')[2])
      writes.push({ kind: 'starred', id, body: call.opts.body })
      const answer = () => {
        if (hooks.starred) return hooks.starred(id, call.opts.body)
        server.get(id).starred = call.opts.body.starred
        return { entry: { id, ...server.get(id) }, outcome: 'applied', uncertain: false }
      }
      return hold.starred ? deferredCall(answer) : answer()
    })
    .match(/^\/entries\/\d+$/, (query, call) => {
      const id = Number(call.bare.split('/')[2])
      return data.article(id, `<p>Body of ${id}.</p>`, server.get(id))
    })

  /** Defer, computing the answer only when flushed (so canonical state changes then). */
  function deferredCall(answer) {
    const holder = deferred(undefined)
    Object.defineProperty(holder, 'value', { get: answer })
    return holder
  }

  return { fixture, rest: fixture.rest, server, writes, hold, hooks }
}

/** The PUT calls the reader made, in order. */
export const writeCalls = fixture => fixture.calls.filter(call => call.method !== 'GET')
