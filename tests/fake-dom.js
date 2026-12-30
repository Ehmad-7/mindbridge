/* =========================================
Minimal fake DOM for descriptor/recorder
tests (no dependencies)

Only what src/generic/descriptor.js reads:
nodeType, localName, attributes,
childNodes, shadowRoot, rect, scroll
metrics, computed style, getElementById.
Not a DOM emulator.

  const { h, text, createDocument } = require("./fake-dom")
  const doc = createDocument(
    h("body", {},
      h("p", { attrs: { class: "msg" }, rect: [0, 0, 100, 20] }, text("Hi")))
  )
========================================= */

const STYLE_DEFAULTS = {
  display: "block",
  visibility: "visible",
  position: "static",
  overflow: "visible",
  overflowY: "visible",
  flexDirection: "row",
  whiteSpace: "normal",
  clip: "auto",
  clipPath: "none"
}

class FakeText {

  constructor(data) {
    this.nodeType = 3
    this.data = String(data)
    this.parentNode = null
  }

  get nodeValue() { return this.data }

  get textContent() { return this.data }

}

class FakeShadowRoot {

  constructor(host, children) {
    this.nodeType = 11
    this.host = host
    this.childNodes = []
    children.forEach(child => this.append(child))
  }

  append(child) {
    child.parentNode = this
    this.childNodes.push(child)
  }

}

class FakeElement {

  constructor(tag, props = {}, children = []) {

    this.nodeType = 1
    this.localName = tag.toLowerCase()
    this.tagName = tag.toUpperCase()
    this.parentNode = null
    this.childNodes = []
    this._attrs = new Map(Object.entries(props.attrs || {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
    this._style = { ...(props.style || {}) }
    this._rect = props.rect || null
    this.scrollTop = props.scroll?.top ?? 0
    this.scrollHeight = props.scroll?.height ?? 0
    this.clientHeight = props.scroll?.client ?? 0

    // DOM properties the descriptor must NEVER read into a descriptor
    if ("value" in props) this.value = props.value

    this.shadowRoot = props.shadow ? new FakeShadowRoot(this, props.shadow) : null

    children.forEach(child => this.append(child))

  }

  append(child) {
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  remove() {
    const list = this.parentNode?.childNodes
    if (list) list.splice(list.indexOf(this), 1)
    this.parentNode = null
  }

  getAttributeNames() { return [...this._attrs.keys()] }

  getAttribute(name) { return this._attrs.has(name.toLowerCase()) ? this._attrs.get(name.toLowerCase()) : null }

  hasAttribute(name) { return this._attrs.has(name.toLowerCase()) }

  setAttribute(name, value) { this._attrs.set(name.toLowerCase(), String(value)) }

  get attributes() { return [...this._attrs].map(([name, value]) => ({ name, value })) }

  get id() { return this.getAttribute("id") || "" }

  get textContent() {
    return this.childNodes.map(child => child.textContent).join("")
  }

  /* ---------- simple selectors only: tag, .class, [name="value"],
     descendants and lists ---------- */

  matches(selector) {

    const one = (el, part) => {
      const [, tag, rest] = /^([a-z][a-z0-9-]*)?(.*)$/i.exec(part)
      if (tag && el.localName !== tag) return false
      const tests = rest.match(/\.[\w-]+|\[[^\]]+\]/g) || []
      if (tests.join("") !== rest) throw new Error("fake-dom: unsupported selector")
      return tests.every(t => {
        if (t[0] === ".") return (el.getAttribute("class") || "").split(/\s+/).includes(t.slice(1))
        const [name, value] = t.slice(1, -1).split("=")
        return value === undefined ? el.hasAttribute(name) : el.getAttribute(name) === value.slice(1, -1)
      })
    }

    return selector.split(",").some(list => {
      const parts = list.trim().split(/\s+/)
      if (!one(this, parts.pop())) return false
      let up = this.parentNode
      while (parts.length) {
        while (up && !(up.nodeType === 1 && one(up, parts.at(-1)))) up = up.parentNode
        if (!up) return false
        parts.pop()
        up = up.parentNode
      }
      return true
    })

  }

  querySelectorAll(selector) {
    const found = []
    const visit = (node) => node.childNodes?.forEach(child => {
      if (child.nodeType === 1 && child.matches(selector)) found.push(child)
      visit(child)
    })
    visit(this)
    return found
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }

  getBoundingClientRect() {
    if (!this._rect) return { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0 }
    const [x, y, width, height] = this._rect
    return { x, y, left: x, top: y, width, height }
  }

}

const h = (tag, props, ...children) =>
  new FakeElement(tag, props || {}, children.flat())

const text = (data) => new FakeText(data)

const walk = (node, visit) => {
  visit(node)
  ;(node.shadowRoot?.childNodes || []).forEach(child => walk(child, visit))
  ;(node.childNodes || []).forEach(child => walk(child, visit))
}

const createDocument = (body, { title = "", lang = "en" } = {}) => {

  const html = h("html", { attrs: lang ? { lang } : {} }, body)

  const document = {
    nodeType: 9,
    documentElement: html,
    body,
    title,
    querySelectorAll: (selector) => html.querySelectorAll(selector),
    querySelector: (selector) => html.querySelector(selector),
    getElementById(id) {
      let found = null
      walk(html, node => {
        if (!found && node.nodeType === 1 && node.getAttribute("id") === id) found = node
      })
      return found
    }
  }

  walk(html, node => { if (node.nodeType === 1) node.ownerDocument = document })

  return document

}

const getComputedStyle = (el) => ({ ...STYLE_DEFAULTS, ...el._style })

// Fake MutationObserver: tests call trigger() to simulate DOM mutations
class FakeMutationObserver {

  constructor(callback) {
    this.callback = callback
    this.target = null
    FakeMutationObserver.instances.push(this)
  }

  observe(target) { this.target = target }

  disconnect() { this.target = null }

  trigger() { if (this.target) this.callback([], this) }

}

FakeMutationObserver.instances = []

module.exports = {
  h,
  text,
  createDocument,
  getComputedStyle,
  FakeElement,
  FakeText,
  FakeMutationObserver,
  STYLE_DEFAULTS
}
