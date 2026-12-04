/**
 * The minimal DOM has no scrolling engine. The reader never cancels wheel, touch or key input
 * on its list and never animates it: the browser scrolls it natively, like every other column.
 * These helpers play the browser's part after the reader has seen an input - an uncancelled
 * trusted wheel notch or scroll key starts a native smooth scroll (retargeted by the next
 * notch, aborted by a programmatic jump), a touch pan follows the finger, a fling glides on.
 * Each step assigns `scrollTop` and dispatches `scroll`, which is all a real engine shows the
 * page. A bare `root.scrollTop = n` + `scroll` in a test remains a programmatic jump.
 *
 * Frames advance through the test's own fake `requestAnimationFrame`; nothing here measures
 * real Chromium curves, frame times or input latency.
 */
import { FakeEvent } from './dom.mjs'
import { settle } from './mount.mjs'

const ease = t => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)
const EDITABLE = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

export function createNativeScroll({ root, maxTop = () => Infinity, duration = 8 }) {
  const el = () => root()
  const fire = (type, props = {}, target = el()) => {
    const event = new FakeEvent(type)
    Object.assign(event, props)
    target.dispatchEvent(event)
    return event
  }
  const clamp = top => Math.max(0, Math.min(maxTop(), top))
  let anim = null
  let touchY = null

  const step = () => {
    const a = anim
    if (!a) return
    // A programmatic assignment (or the list being replaced) aborts the native animation.
    if (el() !== a.element || el().scrollTop !== a.last) { anim = null; return }
    a.step += 1
    const top = Math.round(a.from + (a.target - a.from) * ease(Math.min(1, a.step / a.frames)))
    el().scrollTop = top
    a.last = top
    fire('scroll')
    if (a.step < a.frames) window.requestAnimationFrame(step)
    else anim = null
  }

  /** Native scroll by *dy*: a smooth animation retargets an unfinished one, else one step. */
  function scrollBy(dy, { smooth = true, frames = duration } = {}) {
    const top = el().scrollTop
    if (!smooth) {
      anim = null
      el().scrollTop = clamp(top + dy)
      fire('scroll')
      return
    }
    const target = clamp((anim ? anim.target : top) + dy)
    const running = anim !== null
    anim = { element: el(), from: top, target, step: 0, frames, last: top }
    if (!running) window.requestAnimationFrame(step)
  }

  const blocked = (event, props) =>
    event.defaultPrevented || event.isTrusted === false || props.ctrlKey || props.metaKey || props.altKey || props.shiftKey

  return {
    fire,
    scrollBy,
    get animating() { return anim !== null },

    /** A trusted wheel notch on the list, then (unless cancelled) its native scroll. */
    wheel(deltaY, props = {}, options = {}) {
      return settle(() => {
        const event = fire('wheel', { deltaY, deltaMode: 0, ...props })
        if (!blocked(event, props)) {
          const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? el().clientHeight || 0 : 1
          scrollBy(deltaY * unit, options)
        }
        return event
      })
    },

    /** A trusted keydown, then the browser's own key scrolling of the focused list. */
    key(key, target = el(), props = {}, options = {}) {
      return settle(() => {
        const event = fire('keydown', { key, ...props }, target)
        if (blocked(event, props) || EDITABLE.has(target.tagName)) return event
        if (target.tagName === 'BUTTON' && (key === ' ' || key === 'Enter')) return event
        const page = (el().clientHeight || el().getBoundingClientRect().height) * 0.875
        const dy = { ArrowDown: 40, ArrowUp: -40, PageDown: page, ' ': page, PageUp: -page, End: Infinity, Home: -Infinity }[key]
        if (dy !== undefined) scrollBy(Number.isFinite(dy) ? dy : dy > 0 ? maxTop() : -el().scrollTop, options)
        return event
      })
    },

    /** One finger down at *y*. */
    touchStart(y) {
      return settle(() => {
        anim = null
        touchY = y
        return fire('touchstart', { touches: [{ clientY: y }] })
      })
    },

    /** The finger moves to *y*; an uncancelled move pans the list by the same distance. */
    touchMove(y) {
      return settle(() => {
        const event = fire('touchmove', { touches: [{ clientY: y }] })
        if (!event.defaultPrevented && touchY !== null) {
          el().scrollTop = clamp(el().scrollTop + (touchY - y))
          fire('scroll')
        }
        touchY = y
        return event
      })
    },

    /** The finger lifts; a native fling of *fling* px may continue over *frames* frames. */
    touchEnd({ fling = 0, frames = 12 } = {}) {
      return settle(() => {
        touchY = null
        const event = fire('touchend', { touches: [] })
        if (fling) scrollBy(fling, { frames })
        return event
      })
    }
  }
}
