/** Synthetic backend DTOs, shaped exactly like dashboard/plugin_api.py returns. */
export const categories = [
  { id: 22, title: 'Tech', unread_count: 5, feed_count: 2 },
  { id: 23, title: 'News', unread_count: 0, feed_count: 1 }
]

export const feeds = [
  { id: 42, title: 'Example Feed', site_url: 'https://example.org', category_id: 22, category_title: 'Tech', unread_count: 3 },
  { id: 43, title: 'Other Feed', site_url: 'https://other.example', category_id: 23, category_title: 'News', unread_count: 0 }
]

export const summary = (id, overrides = {}) => ({
  id,
  title: `Article ${id}`,
  url: `https://example.org/${id}`,
  author: 'Fixture Author',
  published_at: '2026-10-01T10:00:00Z',
  status: 'unread',
  starred: false,
  reading_time: 3,
  feed_id: 42,
  feed_title: 'Example Feed',
  ...overrides
})

export const article = (id, content = '<p>Body of article.</p>', overrides = {}) => ({
  ...summary(id),
  content,
  ...overrides
})

export const page = (ids, total = ids.length) => ({
  total,
  limit: 25,
  offset: 0,
  view: 'unread',
  entries: ids.map(id => summary(id))
})
