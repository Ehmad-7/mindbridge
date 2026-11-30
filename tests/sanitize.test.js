/* =========================================
Fixture sanitizer tests
(tools/fixtures/sanitize.js)

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { loadTools } = require("./fixtures-loader")
const { h, text, createDocument, getComputedStyle } = require("./fake-dom")

const { Descriptor, Sanitize } = loadTools()

// A raw (unsanitized) fixture built from a fake page full of "private" data
const PRIVATE = [
  "Ahmad", "ahmad@example.com", "Lahore", "4242", "hunter2",
  "8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f", "abcDEF1234567", "msg_77",
  "Secret", "plans", "Pasted", "refund"
]

const rawFixture = ({ kind = "page" } = {}) => {

  const body = h("body", {},
    h("main", { attrs: { role: "main", class: "chat-9 p-4" }, rect: [0, 0, 800, 600] },
      h("div", { attrs: { "data-message-author-role": "user", "data-message-id": "abcDEF1234567", "data-turn": "msg_77" } },
        h("span", { style: { position: "absolute" }, rect: [0, 0, 1, 1] }, text("You said")),
        text("Hi, I'm Ahmad from Lahore (ahmad@example.com). PIN 4242!")),
      h("div", { attrs: { "data-message-author-role": "assistant", "aria-label": "Secret plans" } },
        h("pre", {}, text("const pw = 'hunter2';\n  return pw;")),
        h("ul", {}, h("li", {}, text("Pasted item")), h("li", {}, text("refund"))),
        h("time", { attrs: { datetime: "2026-11-29T10:30:00Z" } }, text("10:30")),
        h("time", { attrs: { datetime: "2026-11-28T09:00:00Z" } }, text("9:00")),
        h("time", { attrs: { datetime: "not a date" } }, text("?"))
      ),
      h("button", { attrs: { type: "submit", "aria-label": "Assistant" } }),
      h("span", { attrs: { "aria-label": "You said:" } })
    )
  )

  const doc = createDocument(body, { title: "Secret plans for Ahmad - ChatGPT" })

  const tree = Descriptor.describe(body, { getComputedStyle, document: doc })

  const page = {
    path: "/c/8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f?model=x#frag",
    title: doc.title,
    viewport: { w: 1280.4, h: 800 }
  }

  const base = {
    format: "mindbridge-fixture",
    version: 1,
    kind,
    meta: { site: "chatgpt.com", locale: "en", synthetic: false, descriptorVersion: 1 },
    page,
    expected: {
      eligible: true,
      messageCount: 2,
      roles: ["user", "assistant"],
      conversationId: "8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f",
      title: "Secret plans for Ahmad"
    }
  }

  if (kind === "page") return { ...base, tree }

  return {
    ...base,
    frames: [
      { t: 0.4, path: page.path, title: page.title, tree },
      { t: 1500.6, path: "/c/0a1b2c3d4e5f60718293a4b5c6", title: "Other Ahmad chat - Claude", tree }
    ]
  }

}

const texts = (node, out = []) => {
  if (node.tag === "#text") out.push(node.text)
  node.children.forEach(c => texts(c, out))
  return out
}

const find = (node, pred) => {
  if (pred(node)) return node
  for (const c of node.children) {
    const hit = find(c, pred)
    if (hit) return hit
  }
  return null
}

test("text keeps its shape: case, digits, whitespace, punctuation, code layout", () => {

  assert.equal(Sanitize.sanitizeText("Hi, I'm Ahmad! 42"), "Xx, X'x Xxxxx! 00")
  assert.equal(Sanitize.sanitizeText("const pw = 'x';\n  return pw;"), "xxxxx xx = 'x';\n  xxxxxx xx;")
  assert.equal(Sanitize.sanitizeText("| a | b |\n|---|---|"), "| x | x |\n|---|---|")
  assert.equal(Sanitize.sanitizeText("- one\n- two"), "- xxx\n- xxx")
  assert.equal(Sanitize.sanitizeText("Ümlaut Ωmega 日本 ٣"), "Xxxxxx Xxxxx xx 0")
  // 👍🏽 is two code points (emoji + skin-tone modifier)
  assert.equal(Sanitize.sanitizeText("ok 👍🏽 → ✓"), "xx ** * *")
  assert.equal(Sanitize.sanitizeText("é​"), "x")

})

test("only the exact approved labels survive", () => {

  for (const label of ["You", "You said", "Assistant", "ChatGPT", "Claude", "  You  "])
    assert.equal(Sanitize.sanitizeText(label), label)

  for (const label of ["You said:", "you", "Assistant!", "ChatGPT said", "Claude 3", "Ahmad", "YOU"])
    assert.notEqual(Sanitize.sanitizeText(label), label, `${label} must be sanitized`)

  assert.deepEqual([...Sanitize.LABELS].sort(), ["Assistant", "ChatGPT", "Claude", "You", "You said"])

})

test("titles keep approved site names only", () => {

  assert.equal(Sanitize.sanitizeTitle("Secret plans - ChatGPT"), "Xxxxxx xxxxx - ChatGPT")
  assert.equal(Sanitize.sanitizeTitle("Claude"), "Claude")
  assert.equal(Sanitize.sanitizeTitle("You said - Gemini"), "Xxx xxxx - Xxxxxx")

})

test("paths: ID-like segments faked in the same format; route words kept; query/hash dropped", () => {

  assert.equal(
    Sanitize.sanitizePath("/c/8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f?model=x#y"),
    "/c/0a00a00a-aaaa-000a-0a0a-0a0a0a0a0a0b"
  )

  const fake = Sanitize.sanitizePath("/c/8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f").split("/")[2]
  assert.match(fake, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "still a UUID")

  assert.equal(Sanitize.sanitizePath("/chat/abcDEF1234567"), "/chat/aaaAAA0000001")
  assert.equal(Sanitize.sanitizePath("/g/g-p-myproject/c/x"), "/x/x-x-xxxxxxxxx/c/x")
  assert.equal(Sanitize.sanitizePath("/app"), "/app")
  assert.equal(Sanitize.sanitizePath("/u/ahmad"), "/x/xxxxx")

})

test("sanitize: approved role words kept, other data-* values faked consistently", () => {

  const out = Sanitize.sanitize(rawFixture())
  const root = out.tree.root

  const user = find(root, n => n.attrs["data-message-author-role"] === "user")
  const assistant = find(root, n => n.attrs["data-message-author-role"] === "assistant")

  assert.ok(user && assistant, "role words survive")
  assert.equal(user.attrs["data-message-id"], "aaaAAA0000001")
  assert.equal(user.attrs["data-turn"], "aaa_01")

  // the conversation ID in the path and in expected map to the same fake
  assert.equal(out.expected.conversationId, out.page.path.split("/")[2])

})

test("sanitize: labels, datetimes, classes, rect and viewport", () => {

  const out = Sanitize.sanitize(rawFixture())
  const root = out.tree.root

  assert.equal(find(root, n => n.tag === "button").attrs["aria-label"], "Assistant")
  assert.equal(find(root, n => n.attrs["aria-label"] === "Xxxxxx xxxxx") !== null, true)
  assert.equal(find(root, n => n.tag === "span" && n.attrs["aria-label"]).attrs["aria-label"], "Xxx xxxx:")

  const times = []
  const visit = (n) => { if (n.tag === "time") times.push(n.attrs.datetime); n.children.forEach(visit) }
  visit(root)

  // 10:30 on the 29th came after 09:00 on the 28th: order kept, values synthetic
  assert.deepEqual(times, ["2000-01-01T00:01:00.000Z", "2000-01-01T00:00:00.000Z", null])

  // class tokens are pseudonymized: same shape, no words or digits survive
  assert.equal(find(root, n => n.tag === "main").attrs.class, "aaaa-1 a-1")
  assert.deepEqual(out.page.viewport, { w: 1280, h: 800 })

})

test("sanitize: no private value survives anywhere", () => {

  for (const kind of ["page", "replay"]) {
    const json = JSON.stringify(Sanitize.sanitize(rawFixture({ kind })))
    for (const value of PRIVATE)
      assert.ok(!json.toLowerCase().includes(value.toLowerCase()), `${kind}: "${value}" leaked`)
  }

})

test("sanitize is deterministic and idempotent", () => {

  const raw = rawFixture()

  const a = Sanitize.sanitize(raw)
  const b = Sanitize.sanitize(structuredClone(raw))

  assert.deepEqual(a, b)
  assert.deepEqual(Sanitize.sanitize(a), a)
  assert.deepEqual(Sanitize.sanitize(Sanitize.sanitize(a)), a)

  const replay = Sanitize.sanitize(rawFixture({ kind: "replay" }))
  assert.deepEqual(Sanitize.sanitize(replay), replay)
  assert.deepEqual(replay.frames.map(f => f.t), [0, 1501])

})

test("sanitize never mutates its input", () => {

  const raw = rawFixture()
  const copy = structuredClone(raw)

  Sanitize.sanitize(raw)

  assert.deepEqual(raw, copy)

})

test("sanitized fixtures pass isSanitized; raw fixtures fail", () => {

  for (const kind of ["page", "replay"]) {

    const raw = rawFixture({ kind })

    assert.equal(Sanitize.isSanitized(raw).ok, false, `raw ${kind} must fail`)

    // even with a sanitizer version stamped on, raw content fails
    const stamped = structuredClone(raw)
    stamped.meta.sanitizerVersion = Sanitize.SANITIZER_VERSION
    const result = Sanitize.isSanitized(stamped)
    assert.equal(result.ok, false)

    const clean = Sanitize.sanitize(raw)
    assert.deepEqual(Sanitize.isSanitized(clean), { ok: true, problems: [] })

  }

})

test("isSanitized catches a single unsanitized value of any kind", () => {

  const clean = Sanitize.sanitize(rawFixture())

  const tamper = (mutate) => {
    const f = structuredClone(clean)
    mutate(f)
    return Sanitize.isSanitized(f)
  }

  const firstText = (f) => find(f.tree.root, n => n.tag === "#text" && n.text !== "You said")

  const cases = {
    text: f => { firstText(f).text = "Ahmad" },
    textHexLookalike: f => { firstText(f).text = "face" },
    label: f => { find(f.tree.root, n => n.tag === "button").attrs["aria-label"] = "Pay now" },
    dataValue: f => { find(f.tree.root, n => n.attrs["data-turn"]).attrs["data-turn"] = "msg_77" },
    dataHexLookalike: f => { find(f.tree.root, n => n.attrs["data-turn"]).attrs["data-turn"] = "abc_12" },
    path: f => { f.page.path = "/c/8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f" },
    title: f => { f.page.title = "Secret - ChatGPT" },
    datetime: f => { find(f.tree.root, n => n.tag === "time").attrs.datetime = "2026-11-29T10:30:00.000Z" },
    classDigits: f => { find(f.tree.root, n => n.tag === "main").attrs.class = "chat-9" },
    expectedTitle: f => { f.expected.title = "Ahmad" },
    expectedId: f => { f.expected.conversationId = "8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f" },
    site: f => { f.meta.site = "evil.example" },
    version: f => { f.meta.sanitizerVersion = 0 }
  }

  for (const [name, mutate] of Object.entries(cases)) {
    const result = tamper(mutate)
    assert.equal(result.ok, false, `${name} must fail isSanitized`)
    const joined = result.problems.join(" ")
    for (const value of PRIVATE)
      assert.ok(!joined.includes(value), `${name}: problems must not echo values`)
  }

})

test("sanitize refuses malformed input with value-free errors", () => {

  const raw = rawFixture()

  const cases = [
    f => { f.format = "x" },
    f => { f.kind = "video" },
    f => { f.tree.nodeCount = 1 },
    f => { f.tree.root.attrs.href = "https://Ahmad.example" },
    f => { f.expected.roles = ["user", "Ahmad"] },
    f => { f.expected.messageCount = 3 },
    f => { f.extra = "Ahmad" }
  ]

  for (const mutate of cases) {
    const f = structuredClone(raw)
    mutate(f)
    assert.throws(
      () => Sanitize.sanitize(f),
      error => error.name === "SanitizeError" && !JSON.stringify(error.problems).includes("Ahmad")
    )
  }

})

test("fake IDs: many distinct values of one shape stay distinct; overflow is dropped", () => {

  // 1-digit values: capacity 9 distinct fakes, then dropped (null)
  const body = h("body", {},
    ...Array.from({ length: 12 }, (_, i) => h("div", { attrs: { "data-index": String((i + 3) % 10), "data-n": `n${i}` } }))
  )

  const raw = {
    format: "mindbridge-fixture", version: 1, kind: "page",
    meta: { site: "synthetic", locale: "", synthetic: true, descriptorVersion: 1 },
    page: { path: "/", title: "", viewport: { w: 0, h: 0 } },
    tree: Descriptor.describe(body, { getComputedStyle }),
    expected: Sanitize.emptyExpected()
  }

  const out = Sanitize.sanitize(raw)
  const values = out.tree.root.children.map(n => n.attrs["data-index"])

  // raw values 3,4,5,6,7,8,9,0,1,2,3,4 -> 10 distinct raws, 9 encodable
  assert.deepEqual(values.slice(0, 9), ["1", "2", "3", "4", "5", "6", "7", "8", "9"])
  assert.equal(values[9], null, "the 10th distinct value cannot be encoded: dropped")
  assert.deepEqual(values.slice(10), ["1", "2"], "repeated raw values reuse their fake")

  assert.deepEqual(Sanitize.sanitize(out), out)
  assert.ok(Sanitize.isSanitized(out).ok)

})

/* =========================================
Audit regressions: adversarial input
========================================= */

const SECRET = /secret|hunter|ahmad|4242|lahore/i

const node = (o = {}) => ({ tag: "div", role: null, attrs: {}, text: null, rect: null, flags: {}, children: [], ...o })

const countAll = (n) => 1 + n.children.reduce((s, c) => s + countAll(c), 0)

const fixtureOf = (root, { kind = "page", page = {} } = {}) => {
  const tree = { format: "mindbridge-descriptor", version: 1, truncated: false, nodeCount: countAll(root), root }
  const base = {
    format: "mindbridge-fixture", version: 1, kind,
    meta: { site: "synthetic", locale: "", synthetic: true, descriptorVersion: 1 },
    page: { path: "/", title: "", viewport: { w: 0, h: 0 }, ...page },
    expected: Sanitize.emptyExpected()
  }
  return kind === "page"
    ? { ...base, tree }
    : { ...base, frames: [{ t: 0, path: "/c/secretAhmad4242", title: "Secret Ahmad", tree }] }
}

// every field that used to be kept verbatim, carrying private text
const hostileRoot = () => node({
  tag: "x-secret-ahmad",
  role: "secret ahmad button",
  attrs: {
    class: "avatar-ahmad secret p-4242",
    "data-secret-ahmad": "user",
    "data-message-author-role": "assistant",
    "data-user-4242": "hunter2",
    "aria-live": "secret ahmad",
    "aria-busy": "hunter",
    "aria-hidden": "secret",
    contenteditable: "ahmad",
    hidden: "secret"
  },
  children: [
    node({ tag: "input", attrs: { type: "secret", autocomplete: "my secret is hunter cc-number section-ahmad" } }),
    node({ tag: "button", attrs: { type: "submit" } }),
    node({ tag: "secretahmad" }),
    node({ tag: "#text", text: "Ahmad from Lahore" })
  ]
})

test("no private text survives in tags, roles, classes, data names or enumerated attributes", () => {

  for (const kind of ["page", "replay"]) {

    const out = Sanitize.sanitize(fixtureOf(hostileRoot(), { kind }))
    const json = JSON.stringify(out)

    assert.doesNotMatch(json, SECRET, kind)
    assert.ok(Sanitize.isSanitized(out).ok, kind)

    const root = kind === "page" ? out.tree.root : out.frames[0].tree.root

    assert.match(root.tag, /^[a-f0-9-]+$/, "custom element name is a fake")
    assert.ok(root.tag.includes("-"), "still a custom element shape")
    assert.equal(root.role, "button", "only ARIA role tokens kept")
    assert.ok(root.attrs.class.split(" ").every(t => /^[0-9a-f_:.-]+$/.test(t)))
    assert.equal(root.attrs["data-message-author-role"], "assistant", "structural names and role words kept")
    assert.equal(root.attrs["aria-live"], null)
    assert.equal(root.attrs["aria-busy"], null)
    assert.equal(root.attrs["aria-hidden"], null)
    assert.equal(root.attrs.contenteditable, null)
    assert.equal(root.attrs.hidden, null)
    assert.equal(root.children[0].attrs.type, null)
    assert.equal(root.children[0].attrs.autocomplete, "cc-number", "only spec autocomplete tokens kept")
    assert.equal(root.children[1].attrs.type, "submit")
    assert.equal(root.children[2].tag, "unknown", "non-standard, non-custom tag")

  }

})

test("data-* names: structural words kept, other words and digits faked", () => {

  const out = Sanitize.sanitize(fixtureOf(node({ attrs: {
    "data-message-author-role": "user",
    "data-testid": "x",
    "data-secret-turn": "y",
    "data-user-4242": "z"
  } })))

  const names = Object.keys(out.tree.root.attrs)

  assert.ok(names.includes("data-message-author-role"))
  assert.ok(names.includes("data-testid"))
  assert.ok(names.some(n => /^data-[a-f0-9]+-turn$/.test(n)), "unknown word faked, known word kept")
  assert.ok(names.some(n => /^data-user-[0-9]{4}$/.test(n) && n !== "data-user-4242"), "digits faked")

  // a vocabulary word that looked like a fake would be ambiguous
  for (const word of Sanitize.DATA_NAME_WORDS)
    assert.doesNotMatch(word, /^[0-9a-f]+$/, `vocabulary word ${word}`)

})

test("adversarial fixtures are idempotent and pass isSanitized only after sanitizing", () => {

  for (const kind of ["page", "replay"]) {

    const raw = fixtureOf(hostileRoot(), { kind })
    const once = Sanitize.sanitize(raw)

    assert.deepEqual(Sanitize.sanitize(once), once, kind)
    assert.equal(Sanitize.isSanitized({ ...raw, meta: { ...raw.meta, sanitizerVersion: 1 } }).ok, false, kind)

  }

})

test("isSanitized rejects private text planted in any kept-verbatim field", () => {

  const clean = Sanitize.sanitize(fixtureOf(node({
    attrs: { class: "c", "data-role": "user", "aria-live": "polite" },
    children: [node({ tag: "input", attrs: { type: "text", autocomplete: "off" } })]
  })))

  const plant = {
    role: f => { f.tree.root.role = "secret" },
    tag: f => { f.tree.root.tag = "secretahmad" },
    customTag: f => { f.tree.root.tag = "x-secret" },
    classWords: f => { f.tree.root.attrs.class = "secret" },
    dataName: f => { f.tree.root.attrs["data-secret"] = null },
    enum: f => { f.tree.root.attrs["aria-live"] = "secret words" },
    type: f => { f.tree.root.children[0].attrs.type = "secret" },
    autocomplete: f => { f.tree.root.children[0].attrs.autocomplete = "off secret" },
    pageKey: f => { f.page.notes = "secret" },
    viewportKey: f => { f.page.viewport.note = "secret" },
    metaKey: f => { f.meta.notes = "secret" }
  }

  for (const [name, mutate] of Object.entries(plant)) {
    const f = structuredClone(clean)
    mutate(f)
    const result = Sanitize.isSanitized(f)
    assert.equal(result.ok, false, name)
    assert.doesNotMatch(result.problems.join(" "), SECRET, `${name}: no values in problems`)
  }

})

test("strict validation names unexpected page and viewport keys", () => {

  const clean = Sanitize.sanitize(fixtureOf(node()))

  const withNotes = structuredClone(clean)
  withNotes.page.notes = "x"
  assert.match(Sanitize.validateFixture(withNotes).errors.join(" "), /\$\.page: must have exactly path, title, viewport/)

  const withNote = structuredClone(clean)
  withNote.page.viewport.note = "x"
  assert.match(Sanitize.validateFixture(withNote).errors.join(" "), /\$\.page\.viewport: must have exactly w, h/)

  // a raw fixture with extra keys is accepted as input, but they never reach the output
  const raw = fixtureOf(node(), { page: { notes: "secret" } })
  assert.equal("notes" in Sanitize.sanitize(raw).page, false)

})

test("getters, prototypes and non-JSON values can't smuggle data through", () => {

  // a getter that returns safe data first, then private data
  let reads = 0
  const tricky = fixtureOf(node({ tag: "#text", text: "x" }))
  const root = tricky.tree.root
  delete root.text
  Object.defineProperty(root, "text", { enumerable: true, get: () => (reads++ ? "Secret Ahmad" : "x") })
  tricky.tree.root = node({ children: [root] })
  tricky.tree.nodeCount = 2

  const out = Sanitize.sanitize(tricky)
  assert.doesNotMatch(JSON.stringify(out), SECRET)
  assert.ok(Sanitize.isSanitized(out).ok)

  // inherited properties are ignored (JSON copy keeps own data only)
  const proto = fixtureOf(node())
  Object.setPrototypeOf(proto.tree.root.attrs, { "aria-label": "Secret Ahmad" })
  assert.doesNotMatch(JSON.stringify(Sanitize.sanitize(proto)), SECRET)

  // a JSON "__proto__" key is an own property: rejected, not merged
  const polluted = JSON.parse(JSON.stringify(fixtureOf(node())).replace('"attrs":{}', '"attrs":{"__proto__":{"x":"secret"}}'))
  assert.throws(() => Sanitize.sanitize(polluted), /malformed/)

  // values JSON can't represent are refused outright
  const cyclic = fixtureOf(node())
  cyclic.tree.root.self = cyclic
  assert.throws(() => Sanitize.sanitize(cyclic), /not plain JSON/)

  const bigint = fixtureOf(node())
  bigint.page.viewport.w = 10n
  assert.throws(() => Sanitize.sanitize(bigint), /not plain JSON/)

})

test("nested objects or arrays in value fields are rejected, with value-free errors", () => {

  const cases = [
    f => { f.tree.root.attrs.class = ["secret"] },
    f => { f.tree.root.attrs["data-role"] = { user: "secret" } },
    f => { f.tree.root.role = ["secret"] },
    f => { f.tree.root.rect = { x: 0, y: 0, w: 0, h: 0, note: "secret" } },
    f => { f.tree.root.flags = { hidden: "secret" } },
    f => { f.expected.roles = [["secret"]] },
    f => { f.expected.title = { secret: true } },
    f => { f.meta.site = ["secret"] },
    f => { f.page.title = { secret: true } }
  ]

  cases.forEach((mutate, i) => {
    const f = fixtureOf(node())
    mutate(f)
    assert.throws(
      () => Sanitize.sanitize(f),
      error => error.name === "SanitizeError" && !SECRET.test(JSON.stringify(error.problems)),
      `case ${i}`
    )
  })

})

test("oversized input is rejected before sanitizing", () => {

  const { maxText, maxDepth } = Descriptor.LIMITS

  const huge = fixtureOf(node({ children: [node({ tag: "#text", text: "a".repeat(maxText + 1) })] }))
  assert.throws(() => Sanitize.sanitize(huge), /malformed/)

  let deep = node()
  for (let i = 0; i < maxDepth + 1; i++) deep = node({ children: [deep] })
  assert.throws(() => Sanitize.sanitize(fixtureOf(deep)), /malformed/)

  const longPath = fixtureOf(node(), { page: { path: "/" + "a".repeat(3000) } })
  assert.throws(() => Sanitize.sanitize(longPath), /malformed/)

  const manyFrames = fixtureOf(node(), { kind: "replay" })
  manyFrames.frames = Array.from({ length: Sanitize.MAX_FRAMES + 1 }, (_, t) => ({ ...manyFrames.frames[0], t }))
  assert.throws(() => Sanitize.sanitize(manyFrames), /malformed/)

})

test("replay frames: every frame's path, title and tree is sanitized consistently", () => {

  const raw = fixtureOf(hostileRoot(), { kind: "replay" })
  raw.frames.push({ t: 10, path: "/c/secretAhmad4242", title: "Ahmad again - Claude", tree: raw.frames[0].tree })

  const out = Sanitize.sanitize(raw)

  assert.doesNotMatch(JSON.stringify(out.frames), SECRET)
  assert.equal(out.frames[0].path, out.frames[1].path, "same raw ID -> same fake in every frame")
  assert.equal(out.frames[1].title, "Xxxxx xxxxx - Claude")
  assert.deepEqual(out.frames[0].tree, out.frames[1].tree)

})

test("negative scroll.top (column-reverse) survives sanitizing and passes isSanitized", () => {

  const raw = fixtureOf(node({ flags: { scrollable: true, scroll: { top: -340, height: 2000, client: 600 } } }))
  const out = Sanitize.sanitize(raw)

  assert.deepEqual(out.tree.root.flags.scroll, { top: -340, height: 2000, client: 600 })
  assert.ok(Sanitize.isSanitized(out).ok)

})
