/* =========================================
Descriptor tests (src/generic/descriptor.js)
against the fake DOM (tests/fake-dom.js)

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { loadTools } = require("./fixtures-loader")
const { h, text, createDocument, getComputedStyle } = require("./fake-dom")

const { Descriptor } = loadTools()

const describe = (body, env = {}) =>
  Descriptor.describe(body, { getComputedStyle, document: createDocument(body), ...env })

const find = (node, tag) => {
  if (node.tag === tag) return node
  for (const child of node.children) {
    const hit = find(child, tag)
    if (hit) return hit
  }
  return null
}

const all = (node, out = []) => {
  out.push(node)
  node.children.forEach(child => all(child, out))
  return out
}

test("records only allow-listed attributes; role is its own field", () => {

  const body = h("body", {},
    h("div", {
      attrs: {
        role: "article",
        id: "msg-1",
        title: "tooltip",
        style: "color:red",
        name: "n",
        "aria-label": "You",
        "aria-live": "polite",
        "aria-busy": "true",
        "aria-hidden": "false",
        class: "a  b",
        "data-message-author-role": "user",
        onclick: "steal()",
        placeholder: "Ask anything",
        alt: "x"
      }
    }, text("hi")),
    h("input", { attrs: { type: "password", autocomplete: "current-password", datetime: "nope" } }),
    h("time", { attrs: { datetime: "2026-01-01T00:00:00Z", type: "nope" } }, text("now"))
  )

  const tree = describe(body)
  const div = find(tree.root, "div")

  assert.equal(div.role, "article")
  assert.deepEqual(Object.keys(div.attrs).sort(), [
    "aria-busy", "aria-hidden", "aria-label", "aria-live", "class", "data-message-author-role"
  ])
  assert.equal(div.attrs.class, "a b")

  // per-tag attributes only where allowed
  assert.deepEqual(find(tree.root, "input").attrs, { type: "password", autocomplete: "current-password" })
  assert.deepEqual(find(tree.root, "time").attrs, { datetime: "2026-01-01T00:00:00Z" })

  assert.ok(Descriptor.validate(tree).ok)

})

test("data-* values are kept only when short and token-like", () => {

  const body = h("body", {},
    h("div", { attrs: {
      "data-role": "assistant",
      "data-json": '{"user":"me@example.com"}',
      "data-long": "a".repeat(65),
      "data-Upper_OK": "x"
    } })
  )

  const div = find(describe(body).root, "div")

  assert.equal(div.attrs["data-role"], "assistant")
  assert.equal(div.attrs["data-json"], null)
  assert.equal(div.attrs["data-long"], null)
  assert.equal(div.attrs["data-upper_ok"], "x")

})

test("aria-labelledby is resolved to text, never kept as id references", () => {

  const body = h("body", {},
    h("span", { attrs: { id: "lbl" } }, text("You")),
    h("div", { attrs: { "aria-labelledby": "lbl missing" } }, text("msg"))
  )

  const div = find(describe(body).root, "div")

  assert.equal(div.attrs["aria-labelledby"], "You")

})

test("hidden, visually-hidden, scroll, column-reverse, fixed and sticky flags", () => {

  const body = h("body", {},
    h("div", { attrs: { class: "gone" }, style: { display: "none" } }, text("secret hidden")),
    h("div", { attrs: { class: "invisible" }, style: { visibility: "hidden" } }),
    h("div", { attrs: { class: "attr", hidden: "" } }),
    h("span", { attrs: { class: "sr" }, style: { position: "absolute" }, rect: [0, 0, 1, 1] }, text("You said")),
    h("span", { attrs: { class: "clipped" }, style: { clip: "rect(0px, 0px, 0px, 0px)" }, rect: [0, 0, 50, 10] }, text("Label")),
    h("div", { attrs: { class: "scroller" }, style: { overflowY: "auto" }, scroll: { top: 120.4, height: 900, client: 300 }, rect: [0, 0, 300, 300] }),
    h("div", { attrs: { class: "noscroll" }, style: { overflowY: "auto" }, scroll: { top: 0, height: 100, client: 300 } }),
    h("div", { attrs: { class: "rev" }, style: { display: "flex", flexDirection: "column-reverse" } }),
    h("div", { attrs: { class: "fix" }, style: { position: "fixed" }, rect: [0, 0, 200, 50] }),
    h("div", { attrs: { class: "stick" }, style: { position: "sticky" } })
  )

  const tree = describe(body)
  const byClass = Object.fromEntries(
    all(tree.root).filter(n => n.attrs.class).map(n => [n.attrs.class, n])
  )

  assert.deepEqual(byClass.gone.flags, { hidden: true, omitted: "hidden" })
  assert.deepEqual(byClass.gone.children, [], "hidden subtree is not recorded")
  assert.equal(byClass.invisible.flags.hidden, true)
  assert.equal(byClass.attr.flags.hidden, true)

  assert.equal(byClass.sr.flags.visuallyHidden, true)
  assert.equal(byClass.sr.children[0].text, "You said", "screen-reader labels keep their text")
  assert.equal(byClass.clipped.flags.visuallyHidden, true)

  assert.deepEqual(byClass.scroller.flags, { scrollable: true, scroll: { top: 120, height: 900, client: 300 } })
  assert.deepEqual(byClass.noscroll.flags, {})
  assert.equal(byClass.rev.flags.columnReverse, true)
  assert.equal(byClass.fix.flags.fixed, true)
  assert.equal(byClass.stick.flags.sticky, true)

  assert.deepEqual(byClass.fix.rect, { x: 0, y: 0, w: 200, h: 50 })
  assert.ok(Descriptor.validate(tree).ok)

})

test("input values, editable text, URLs, scripts and iframe contents never appear", () => {

  const body = h("body", {},
    h("input", { attrs: { type: "text", value: "SECRET-ATTR-VALUE" }, value: "SECRET-PROP-VALUE" }),
    h("textarea", { value: "SECRET-DRAFT" }, text("SECRET-DEFAULT")),
    h("select", {}, h("option", {}, text("SECRET-OPTION"))),
    h("div", { attrs: { contenteditable: "true" } }, text("SECRET-EDITABLE")),
    h("div", { attrs: { role: "textbox" } }, text("SECRET-TEXTBOX")),
    h("div", { attrs: { contenteditable: "false" } }, text("visible-not-editable")),
    h("a", { attrs: { href: "https://SECRET-HREF.example/x" } }, text("link")),
    h("img", { attrs: { src: "https://SECRET-SRC.example/a.png", alt: "SECRET-ALT" } }),
    h("iframe", { attrs: { src: "https://SECRET-FRAME.example" } }, h("p", {}, text("SECRET-IFRAME"))),
    h("script", {}, text("SECRET-SCRIPT")),
    h("style", {}, text("SECRET-STYLE")),
    h("template", {}, text("SECRET-TEMPLATE")),
    h("noscript", {}, text("SECRET-NOSCRIPT"))
  )

  const tree = describe(body)
  const json = JSON.stringify(tree)

  assert.doesNotMatch(json, /SECRET/)
  assert.match(json, /visible-not-editable/)

  assert.equal(find(tree.root, "textarea").flags.omitted, "form-control")
  assert.equal(find(tree.root, "iframe").flags.omitted, "embedded")
  assert.equal(find(tree.root, "img").flags.omitted, "media")
  assert.equal(find(tree.root, "script"), null)
  assert.equal(find(tree.root, "style"), null)
  assert.equal(
    all(tree.root).filter(n => n.flags.omitted === "editable").length, 2
  )

  assert.ok(Descriptor.validate(tree).ok)

})

test("whitespace-only text is dropped except inside pre", () => {

  const body = h("body", {},
    h("p", {}, text("  "), text("a"), text("\n")),
    h("pre", {}, text("  x\n"), text("   "))
  )

  const tree = describe(body)

  assert.equal(find(tree.root, "p").children.length, 1)
  assert.deepEqual(find(tree.root, "pre").children.map(c => c.text), ["  x\n", "   "])

})

test("long text is clipped and flagged", () => {

  const body = h("body", {}, h("p", {}, text("a".repeat(10050))))

  const node = find(describe(body).root, "p").children[0]

  assert.equal(node.text.length, 10000)
  assert.deepEqual(node.flags, { truncated: true })

})

test("node-count limit stops the walk and marks the tree truncated", () => {

  const items = Array.from({ length: 50 }, (_, i) => h("li", {}, text(`item ${i}`)))

  const tree = describe(h("body", {}, h("ul", {}, items)), { maxNodes: 20 })

  assert.equal(tree.truncated, true)
  assert.equal(tree.nodeCount, 20)
  assert.equal(all(tree.root).length, 20)
  assert.ok(Descriptor.validate(tree).ok)

})

test("depth limit stops descending and marks the tree truncated", () => {

  let deep = text("bottom")
  for (let i = 0; i < 30; i++) deep = h("div", {}, deep)

  const tree = describe(h("body", {}, deep), { maxDepth: 10 })

  const depthOf = (node) => 1 + Math.max(0, ...node.children.map(depthOf))

  assert.equal(tree.truncated, true)
  assert.equal(depthOf(tree.root), 11)
  assert.ok(Descriptor.validate(tree).ok)

  const shallow = describe(h("body", {}, h("p", {}, text("x"))))
  assert.equal(shallow.truncated, false)

})

test("limits passed in env can only be lowered, never raised", () => {

  const items = Array.from({ length: 5 }, () => h("p", {}, text("x")))
  const tree = describe(h("body", {}, items), { maxNodes: 10 ** 9, maxDepth: 10 ** 9 })

  assert.equal(tree.truncated, false)
  assert.ok(Descriptor.validate(tree).ok)

})

test("open shadow roots are recorded before light-DOM children", () => {

  const host = h("chat-message", {
    attrs: { "data-author": "assistant" },
    shadow: [h("div", { attrs: { class: "bubble" } }, text("from shadow"))]
  }, text("light"))

  const tree = describe(h("body", {}, host))
  const node = find(tree.root, "chat-message")

  assert.equal(node.children[0].tag, "#shadow-root")
  assert.equal(node.children[0].children[0].attrs.class, "bubble")
  assert.equal(node.children[0].children[0].children[0].text, "from shadow")
  assert.equal(node.children[1].text, "light")
  assert.ok(Descriptor.validate(tree).ok)

})

test("MindBridge's own consent overlay is skipped", () => {

  const body = h("body", {},
    h("p", {}, text("page")),
    h("mindbridge-consent", { shadow: [h("p", {}, text("You previously deleted this conversation"))] })
  )

  const tree = describe(body)

  assert.equal(find(tree.root, "mindbridge-consent"), null)
  assert.doesNotMatch(JSON.stringify(tree), /previously deleted/)

})

test("describe accepts a Document and rejects non-elements", () => {

  const body = h("body", {}, h("p", {}, text("x")))
  const doc = createDocument(body)

  assert.equal(Descriptor.describe(doc, { getComputedStyle }).root.tag, "html")
  assert.throws(() => Descriptor.describe(null), /root must be an Element/)
  assert.throws(() => Descriptor.describe(text("x")), /root must be an Element/)

})

test("validate rejects malformed descriptors with value-free errors", () => {

  const good = describe(h("body", {}, h("p", { attrs: { class: "c" } }, text("SECRETVALUE"))))
  assert.ok(Descriptor.validate(good).ok)

  const broken = (mutate) => {
    const tree = structuredClone(good)
    mutate(tree)
    return Descriptor.validate(tree)
  }

  const cases = [
    t => { t.version = 2 },
    t => { t.format = "other" },
    t => { t.nodeCount = 99 },
    t => { t.truncated = "no" },
    t => { t.root.children[0].attrs.href = "https://x" },
    t => { t.root.children[0].attrs.id = "x" },
    t => { t.root.children[0].attrs.class = 5 },
    t => { t.root.children[0].flags.bogus = true },
    t => { t.root.children[0].flags.hidden = false },
    t => { t.root.children[0].flags.scroll = { top: 0, height: 1, client: 1 } },
    t => { t.root.children[0].rect = { x: 0.5, y: 0, w: 0, h: 0 } },
    t => { t.root.children[0].text = "element text" },
    t => { t.root.children[0].children[0].children = [{ ...t.root.children[0].children[0] }] },
    t => { t.root.children[0].children[0].role = "x" },
    t => { t.root.children[0].tag = "script" },
    t => { t.root.children[0].tag = "Bad Tag" },
    t => { delete t.root.children[0].flags },
    t => { t.root.children[0].extra = 1 },
    t => { t.root = t.root.children[0].children[0] }
  ]

  cases.forEach((mutate, i) => {
    const result = broken(mutate)
    assert.equal(result.ok, false, `case ${i} should be rejected`)
    assert.ok(result.errors.length > 0)
    assert.ok(!result.errors.join(" ").includes("SECRETVALUE"), "errors never echo values")
  })

  assert.equal(Descriptor.validate(null).ok, false)
  assert.equal(Descriptor.validate("tree").ok, false)

})

/* =========================================
Audit regressions: limit overrides and
describe()/validate() agreement
========================================= */

const chain = (depth) => {
  let node = text("bottom")
  for (let i = 0; i < depth; i++) node = h("div", {}, node)
  return node
}

const depthOf = (node) => node.children.length ? 1 + Math.max(...node.children.map(depthOf)) : 0

const wide = (count) =>
  h("body", {}, h("ul", {}, Array.from({ length: count }, () => h("li", {}))))

test("lowering node and depth caps works and still validates", () => {

  const byNodes = describe(wide(100), { maxNodes: 30 })
  assert.equal(byNodes.nodeCount, 30)
  assert.equal(byNodes.truncated, true)
  assert.ok(Descriptor.validate(byNodes).ok)

  const byDepth = describe(h("body", {}, chain(40)), { maxDepth: 12 })
  assert.equal(depthOf(byDepth.root), 12)
  assert.equal(byDepth.truncated, true)
  assert.ok(Descriptor.validate(byDepth).ok)

})

test("raising node and depth caps is ignored: the defaults still apply", () => {

  const { maxNodes, maxDepth } = Descriptor.LIMITS

  const many = describe(wide(maxNodes + 500), { maxNodes: maxNodes * 10 })
  assert.equal(many.nodeCount, maxNodes, "never more than the default node cap")
  assert.equal(many.truncated, true)
  assert.ok(Descriptor.validate(many).ok)

  const deep = describe(h("body", {}, chain(maxDepth + 50)), { maxDepth: maxDepth * 10 })
  assert.equal(depthOf(deep.root), maxDepth, "never deeper than the default depth cap")
  assert.equal(deep.truncated, true)
  assert.ok(Descriptor.validate(deep).ok)

  // other caps can't be raised either
  const longText = describe(h("body", {}, h("p", {}, text("a".repeat(20000)))), { maxText: 50000 })
  assert.equal(longText.root.children[0].children[0].text.length, Descriptor.LIMITS.maxText)

})

test("invalid overrides are ignored safely", () => {

  const body = () => wide(40)
  const baseline = describe(body())

  const invalid = [0, -5, 1.5, NaN, Infinity, -Infinity, "10", null, {}, [], true, 10n]

  for (const value of invalid) {
    const tree = describe(body(), { maxNodes: value, maxDepth: value, maxText: value })
    assert.deepEqual(tree, baseline, `override ${String(value)} must be ignored`)
  }

  // env itself may be missing or not an object
  for (const env of [undefined, null, 5, "x"]) {
    const tree = Descriptor.describe(body(), env)
    assert.ok(Descriptor.validate(tree).ok)
  }

})

test("an override is read once: a getter can't pass the check then raise the cap", () => {

  let reads = 0

  const env = {
    getComputedStyle,
    get maxNodes() { reads++; return reads === 1 ? 5 : 10 ** 9 }
  }

  const tree = Descriptor.describe(wide(100), env)

  assert.equal(reads, 1)
  assert.equal(tree.nodeCount, 5)

  const throwing = { get maxNodes() { throw new Error("boom") } }
  assert.equal(Descriptor.describe(wide(10), throwing).nodeCount, 12)

})

test("shadow roots at the depth limit never exceed it", () => {

  let node = h("x-host", { shadow: [h("div", {}, text("inside"))] })
  for (let i = 0; i < 20; i++) node = h("div", {}, node)

  for (const maxDepth of [19, 20, 21, 22, 23]) {
    const tree = describe(h("body", {}, node), { maxDepth })
    assert.ok(depthOf(tree.root) <= maxDepth, `maxDepth ${maxDepth}`)
    assert.ok(Descriptor.validate(tree).ok, `maxDepth ${maxDepth} validates`)
  }

})

test("validate enforces every cap describe applies", () => {

  const { maxNodes, maxDepth, maxText, maxLabel, maxClassTokens, maxDataAttrs } = Descriptor.LIMITS

  const good = describe(h("body", {}, h("p", { attrs: { class: "a" } }, text("x"))))
  const p = (t) => t.root.children[0]

  const rejects = (label, mutate) => {
    const t = structuredClone(good)
    mutate(t)
    assert.equal(Descriptor.validate(t).ok, false, label)
  }

  rejects("text over cap", t => { p(t).children[0].text = "a".repeat(maxText + 1) })
  rejects("label over cap", t => { p(t).attrs["aria-label"] = "a".repeat(maxLabel + 1) })
  rejects("attr over cap", t => { p(t).attrs["aria-live"] = "a".repeat(Descriptor.MAX_ATTR + 1) })
  rejects("too many class tokens", t => { p(t).attrs.class = Array(maxClassTokens + 1).fill("c").join(" ") })
  rejects("bad class token", t => { p(t).attrs.class = "a\"b" })
  rejects("empty class", t => { p(t).attrs.class = "" })
  rejects("too many data attrs", t => {
    for (let i = 0; i <= maxDataAttrs; i++) p(t).attrs[`data-k${i}`] = "v"
  })
  rejects("data value not a token", t => { p(t).attrs["data-x"] = "has space" })
  rejects("negative width", t => { p(t).rect = { x: 0, y: 0, w: -1, h: 0 } })
  rejects("negative scroll height", t => {
    p(t).flags = { scrollable: true, scroll: { top: 0, height: -1, client: 0 } }
  })
  rejects("nodeCount over cap", t => { t.nodeCount = maxNodes + 1 })

  // depth over cap
  const deep = { tag: "div", role: null, attrs: {}, text: null, rect: null, flags: {}, children: [] }
  let cursor = deep
  for (let i = 0; i < maxDepth + 1; i++) {
    const next = { tag: "div", role: null, attrs: {}, text: null, rect: null, flags: {}, children: [] }
    cursor.children.push(next)
    cursor = next
  }
  assert.equal(
    Descriptor.validate({ format: "mindbridge-descriptor", version: 1, truncated: false, nodeCount: maxDepth + 2, root: deep }).ok,
    false,
    "depth over cap"
  )

})

test("negative scrollTop (column-reverse scrollers) is recorded and valid", () => {

  const body = h("body", {},
    h("div", {
      style: { overflowY: "auto", display: "flex", flexDirection: "column-reverse" },
      scroll: { top: -340.6, height: 2000, client: 600 }
    })
  )

  const tree = describe(body)
  const node = tree.root.children[0]

  assert.deepEqual(node.flags, { scrollable: true, scroll: { top: -341, height: 2000, client: 600 }, columnReverse: true })
  assert.ok(Descriptor.validate(tree).ok)

})

test("non-finite layout values and odd tag names still produce a valid tree", () => {

  const weird = h("div", {})
  weird.getBoundingClientRect = () => ({ x: NaN, y: Infinity, width: -Infinity, height: 1e400 })
  weird.scrollHeight = Infinity

  const odd = h("my.widget_x", {}, text("x"))

  const tree = describe(h("body", {}, weird, odd))

  assert.deepEqual(tree.root.children[0].rect, { x: 0, y: 0, w: 0, h: 0 })
  assert.equal(tree.root.children[1].tag, "unknown")
  assert.ok(Descriptor.validate(tree).ok)

})

test("aria-labelledby never copies text from form controls or editable regions", () => {

  const body = h("body", {},
    h("textarea", { attrs: { id: "draft" } }, text("SECRET-DRAFT")),
    h("div", { attrs: { contenteditable: "true" } }, h("span", { attrs: { id: "inner" } }, text("SECRET-EDIT"))),
    h("div", { attrs: { role: "textbox", id: "box" } }, text("SECRET-BOX")),
    h("span", { attrs: { id: "ok" } }, text("You")),
    h("button", { attrs: { "aria-labelledby": "draft inner box ok" } })
  )

  const tree = describe(body)
  const button = tree.root.children.find(n => n.tag === "button")

  assert.equal(button.attrs["aria-labelledby"], "You")
  assert.doesNotMatch(JSON.stringify(tree), /SECRET/)

})

test("attribute names like __proto__ or constructor don't crash describe or validate", () => {

  const body = h("body", {}, h("div", { attrs: { constructor: "x", ["__proto__"]: "y", tostring: "z", "data-ok": "1" } }))

  const tree = describe(body)

  assert.deepEqual(tree.root.children[0].attrs, { "data-ok": "1" })
  assert.ok(Descriptor.validate(tree).ok)

  const polluted = structuredClone(tree)
  Object.defineProperty(polluted.root.children[0].attrs, "constructor", { value: "x", enumerable: true })
  assert.equal(Descriptor.validate(polluted).ok, false)

})
