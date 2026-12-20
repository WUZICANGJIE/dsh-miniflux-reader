// List geometry only. Input ownership, sampling and writes belong to the host.
// Copyright (c) 2026 WUZICANGJIE, MITNC-1.0 (see LICENSE).
export const ROW_HEIGHT = 88
export const ROW_OVERSCAN = 4
export const MAX_DOM_ROWS = 64
export const EXPOSURE_RATIO = 0.6

export function windowRowCount(height) {
  return Math.min(MAX_DOM_ROWS, Math.ceil(height / ROW_HEIGHT) + 2 * ROW_OVERSCAN)
}

// Global row indices, even after the beginning of the stream has been evicted.
// Keep the window until its buffer runs low, then favour the direction of travel.
export function rowWindowAnchor(top, height, base, length, anchor, delta) {
  const first = Math.floor(top / ROW_HEIGHT)
  const visible = Math.ceil((top + height) / ROW_HEIGHT) - first
  const count = windowRowCount(height)
  const spare = Math.max(0, count - visible)
  const edge = Math.min(2, Math.floor(spare / 2))
  const last = Math.max(base, base + length - count)
  const clamp = index => Math.min(last, Math.max(base, index))
  const current = clamp(anchor)
  if ((current === base || first >= current + edge) &&
      (current === last || first + visible + edge <= current + count)) return current
  const behind = delta > 0 ? edge : delta < 0 ? spare - edge : Math.floor(spare / 2)
  return clamp(first - behind)
}

// Row bottoms in (before, after]. Crossing alone is not proof of reading.
export function crossedRowIds(entries, base, before, after) {
  const start = Math.max(0, Math.floor(before / ROW_HEIGHT) - base)
  const end = Math.min(entries.length, Math.floor(after / ROW_HEIGHT) - base)
  const ids = []
  for (let i = start; i < end; i++) ids.push(entries[i].id)
  return ids
}

export function exposureClip(rect, width, height) {
  return {
    top: Math.max(0, rect.top), left: Math.max(0, rect.left),
    bottom: Number.isFinite(height) ? Math.min(height, rect.bottom) : rect.bottom,
    right: Number.isFinite(width) ? Math.min(width, rect.right) : rect.right
  }
}

export function rowIsExposed(card, clip) {
  const height = Math.max(0, Math.min(card.bottom, clip.bottom) - Math.max(card.top, clip.top))
  const width = Math.max(0, Math.min(card.right, clip.right) - Math.max(card.left, clip.left))
  return card.height > 0 && card.width > 0 && height * width / (card.height * card.width) >= EXPOSURE_RATIO
}

export function scrollbarExplains(pointer, net, range, height) {
  const ratio = Math.max(0, range - height) / Math.max(24, height / 2)
  return pointer > 0 && net > 0 && net <= pointer * ratio + ROW_HEIGHT
}
