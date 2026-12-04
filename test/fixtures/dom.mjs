/**
 * A MINIMAL, TEST-ONLY DOM for mounting the reader with the real `react-dom/client`.
 *
 * jsdom/happy-dom are not available offline and no dependency may be installed, so this
 * implements just the node/element/event surface React 19's client renderer uses (create,
 * insert, remove, attributes, inline style, text, capture/bubble event dispatch, focus), plus
 * a controllable `IntersectionObserver` and `document.visibilityState`.
 *
 * It is NOT a browser. Passing a mounted test proves the component tree, effects, event
 * handlers and observer wiring behave as asserted under real React - not native layout,
 * scrolling or real intersection geometry. Each `node --test` file runs in its own process,
 * so these globals never leak into another test file.
 *
 * Import this module BEFORE `react-dom/client`: React decides `canUseDOM` at load time.
 */

const HTML_NS = 'http://www.w3.org/1999/xhtml'

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type
    this.bubbles = init.bubbles !== false
    this.cancelable = init.cancelable !== false
    this.defaultPrevented = false
    this.target = null
    this.currentTarget = null
    this.eventPhase = 0
    this.timeStamp = Date.now()
    this.isTrusted = true
    this.button = 0
    this.key = init.key
    this._stop = false
  }

  stopPropagation() {
    this._stop = true
  }

  stopImmediatePropagation() {
    this._stop = true
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true
  }
}

class FakeEventTarget {
  constructor() {
    this._listeners = []
  }

  addEventListener(type, listener, options) {
    const capture = typeof options === 'boolean' ? options : Boolean(options && options.capture)
    if (!listener) return
    if (this._listeners.some(l => l.type === type && l.listener === listener && l.capture === capture)) return
    this._listeners.push({ type, listener, capture })
  }

  removeEventListener(type, listener, options) {
    const capture = typeof options === 'boolean' ? options : Boolean(options && options.capture)
    this._listeners = this._listeners.filter(
      l => !(l.type === type && l.listener === listener && l.capture === capture)
    )
  }

  _invoke(event, capture) {
    for (const entry of [...this._listeners]) {
      if (entry.type !== event.type || entry.capture !== capture) continue
      event.currentTarget = this
      if (typeof entry.listener === 'function') entry.listener.call(this, event)
      else entry.listener.handleEvent(event)
      if (event._stop) return
    }
  }

  dispatchEvent(event) {
    event.target = this
    const path = []
    for (let node = this; node; node = node.parentNode || (node.nodeType === 9 ? node.defaultView : null)) {
      path.push(node)
      if (node === globalThis.window) break
    }
    const previous = globalThis.window ? globalThis.window.event : undefined
    if (globalThis.window) globalThis.window.event = event
    try {
      for (let i = path.length - 1; i >= 0 && !event._stop; i -= 1) {
        event.eventPhase = i === 0 ? 2 : 1
        path[i]._invoke(event, true)
      }
      for (let i = 0; i < path.length && !event._stop; i += 1) {
        if (i > 0 && !event.bubbles) break
        event.eventPhase = i === 0 ? 2 : 3
        path[i]._invoke(event, false)
      }
    } finally {
      if (globalThis.window) globalThis.window.event = previous
    }
    event.currentTarget = null
    return !event.defaultPrevented
  }
}

class FakeNode extends FakeEventTarget {
  constructor(ownerDocument, nodeType, nodeName) {
    super()
    this.ownerDocument = ownerDocument
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.parentNode = null
    this.childNodes = []
  }

  get firstChild() {
    return this.childNodes[0] || null
  }

  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] || null
  }

  get nextSibling() {
    if (!this.parentNode) return null
    const siblings = this.parentNode.childNodes
    return siblings[siblings.indexOf(this) + 1] || null
  }

  get previousSibling() {
    if (!this.parentNode) return null
    const siblings = this.parentNode.childNodes
    return siblings[siblings.indexOf(this) - 1] || null
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null
  }

  get isConnected() {
    for (let node = this; node; node = node.parentNode) if (node.nodeType === 9) return true
    return false
  }

  appendChild(child) {
    return this.insertBefore(child, null)
  }

  insertBefore(child, reference) {
    if (child.parentNode) child.parentNode.removeChild(child)
    const index = reference ? this.childNodes.indexOf(reference) : -1
    if (index === -1) this.childNodes.push(child)
    else this.childNodes.splice(index, 0, child)
    child.parentNode = this
    return child
  }

  removeChild(child) {
    const index = this.childNodes.indexOf(child)
    if (index === -1) throw new Error('fake-dom: removeChild of a non-child')
    this.childNodes.splice(index, 1)
    child.parentNode = null
    return child
  }

  contains(other) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true
    return false
  }

  get textContent() {
    if (this.nodeType === 3 || this.nodeType === 8) return this.nodeValue
    return this.childNodes.map(child => child.textContent).join('')
  }

  set textContent(value) {
    for (const child of [...this.childNodes]) this.removeChild(child)
    const text = value == null ? '' : String(value)
    if (text) this.appendChild(this.ownerDocument.createTextNode(text))
  }
}

class FakeText extends FakeNode {
  constructor(ownerDocument, value) {
    super(ownerDocument, 3, '#text')
    this.nodeValue = String(value)
  }

  get data() {
    return this.nodeValue
  }
}

class FakeComment extends FakeNode {
  constructor(ownerDocument, value) {
    super(ownerDocument, 8, '#comment')
    this.nodeValue = String(value)
  }
}

class FakeStyle {
  setProperty(name, value) {
    this[name] = String(value)
  }

  removeProperty(name) {
    delete this[name]
  }

  getPropertyValue(name) {
    return this[name] ?? ''
  }
}

class FakeElement extends FakeNode {
  constructor(ownerDocument, tagName, namespaceURI = HTML_NS) {
    super(ownerDocument, 1, tagName.toUpperCase())
    this.tagName = tagName.toUpperCase()
    this.localName = tagName.toLowerCase()
    this.namespaceURI = namespaceURI
    this._attributes = new Map()
    this.style = new FakeStyle()
    this.scrollTop = 0
  }

  setAttribute(name, value) {
    this._attributes.set(String(name).toLowerCase(), String(value))
  }

  setAttributeNS(_ns, name, value) {
    this.setAttribute(name, value)
  }

  getAttribute(name) {
    const value = this._attributes.get(String(name).toLowerCase())
    return value === undefined ? null : value
  }

  hasAttribute(name) {
    return this._attributes.has(String(name).toLowerCase())
  }

  removeAttribute(name) {
    this._attributes.delete(String(name).toLowerCase())
  }

  removeAttributeNS(_ns, name) {
    this.removeAttribute(name)
  }

  get attributes() {
    return [...this._attributes].map(([name, value]) => ({ name, value }))
  }

  get children() {
    return this.childNodes.filter(node => node.nodeType === 1)
  }

  get disabled() {
    return this.hasAttribute('disabled')
  }

  /** The reflected `type`, which React's change-event plugin reads to recognise text inputs. */
  get type() {
    const type = this.getAttribute('type')
    if (type !== null) return type.toLowerCase()
    return this.localName === 'input' ? 'text' : this.localName === 'button' ? 'submit' : undefined
  }

  set type(next) {
    this.setAttribute('type', next)
  }

  /** `<select>`'s option list, as React's controlled-select code reads it. */
  get options() {
    return this.localName === 'select' ? this.querySelectorAll('option') : undefined
  }

  /** Form values: a select reports its selected option; an option its value attribute or text. */
  get value() {
    if (this.localName === 'select') {
      const options = this.options
      const chosen = options.find(option => option.selected) || options[0]
      return chosen ? chosen.value : ''
    }
    if (this.localName === 'option') return this._value !== undefined ? this._value : (this.getAttribute('value') ?? this.textContent)
    return this._value === undefined ? '' : this._value
  }

  set value(next) {
    if (this.localName === 'select') {
      for (const option of this.options) option.selected = option.value === String(next)
      return
    }
    this._value = String(next)
  }

  focus() {
    this.ownerDocument.activeElement = this
  }

  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body
  }

  click() {
    if (this.disabled) return
    this.dispatchEvent(new FakeEvent('click'))
  }

  getBoundingClientRect() {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }

  querySelectorAll(selector) {
    const match = compileSelector(selector)
    const out = []
    const walk = node => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue
        if (match(child)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null
  }

  closest(selector) {
    const match = compileSelector(selector)
    for (let node = this; node?.nodeType === 1; node = node.parentNode) {
      if (match(node)) return node
    }
    return null
  }
}

/** Compound selectors only: `tag`, `[attr]`, `[attr="value"]`, joined without spaces. */
function compileSelector(selector) {
  const tag = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(selector)
  const attrs = [...selector.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)].map(m => [m[1], m[2]])
  return element =>
    (!tag || element.localName === tag[0].toLowerCase()) &&
    attrs.every(([name, value]) =>
      value === undefined ? element.hasAttribute(name) : element.getAttribute(name) === value
    )
}

class FakeDocument extends FakeNode {
  constructor() {
    super(null, 9, '#document')
    this.ownerDocument = null
    // React feature-detects the native `input` event with `'oninput' in document`; without it,
    // controlled text inputs fall back to an IE-era polyfill this fixture does not drive.
    this.oninput = null
    this.documentElement = new FakeElement(this, 'html')
    // The host stamps its UI language here; tests run in English unless they say otherwise.
    this.documentElement.setAttribute('lang', 'en')
    this.head = new FakeElement(this, 'head')
    this.body = new FakeElement(this, 'body')
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
    this.visibilityState = 'visible'
    this.defaultView = null
  }

  get hidden() {
    return this.visibilityState !== 'visible'
  }

  createElement(tagName) {
    return new FakeElement(this, tagName)
  }

  createElementNS(namespaceURI, tagName) {
    return new FakeElement(this, tagName, namespaceURI)
  }

  createTextNode(value) {
    return new FakeText(this, value)
  }

  createComment(value) {
    return new FakeComment(this, value)
  }

  querySelectorAll(selector) {
    return this.documentElement.querySelectorAll(selector)
  }
}

/** Every IntersectionObserver the code under test created, live or disconnected. */
export const observers = []

export class FakeIntersectionObserver {
  constructor(callback, options = {}) {
    this.callback = callback
    this.root = options.root ?? null
    this.threshold = options.threshold
    this.targets = new Set()
    this.disconnected = false
    observers.push(this)
  }

  observe(target) {
    if (!this.disconnected) this.targets.add(target)
  }

  unobserve(target) {
    this.targets.delete(target)
  }

  disconnect() {
    this.targets.clear()
    this.disconnected = true
  }

  takeRecords() {
    return []
  }
}

/** Report *target* as intersecting the observer's root at *ratio* (0 = not visible). */
export function intersect(target, ratio = 1) {
  let delivered = 0
  for (const observer of observers) {
    if (observer.disconnected || !observer.targets.has(target)) continue
    observer.callback(
      [{ target, isIntersecting: ratio > 0, intersectionRatio: ratio, time: Date.now() }],
      observer
    )
    delivered += 1
  }
  return delivered
}

export const liveObservers = () => observers.filter(observer => !observer.disconnected)

export function setVisibility(state) {
  globalThis.document.visibilityState = state
  globalThis.document.dispatchEvent(new FakeEvent('visibilitychange', { bubbles: false }))
}

class FakeIFrame {}

export function installDom() {
  if (globalThis.__FAKE_DOM__) return globalThis.__FAKE_DOM__
  const document = new FakeDocument()
  const window = new FakeEventTarget()
  Object.assign(window, {
    document,
    HTMLIFrameElement: FakeIFrame,
    IntersectionObserver: FakeIntersectionObserver,
    event: undefined,
    location: { hash: '#/miniflux', href: 'app://desktop/#/miniflux' },
    getComputedStyle: () => new FakeStyle(),
    requestAnimationFrame: fn => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: id => clearTimeout(id)
  })
  window.window = window
  document.defaultView = window
  globalThis.window = window
  globalThis.document = document
  globalThis.IntersectionObserver = FakeIntersectionObserver
  globalThis.HTMLIFrameElement = FakeIFrame
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.__FAKE_DOM__ = { window, document }
  return globalThis.__FAKE_DOM__
}

export { FakeEvent }

/** Dispatch a real (fake-DOM) click that React's root listener will see. */
export function click(element) {
  if (!element) throw new Error('fake-dom: click on a missing element')
  element.click()
}

installDom()
