/* =========================================
Shadow mode tests (P3)
src/generic/shadow.js and its read-only tap
in src/content/content-script.js

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const { loadTools, ROOT } = require("./fixtures-loader")
const { h, text, createDocument, getComputedStyle, FakeMutationObserver } = require("./fake-dom")
const { createWorld, settle } = require("./harness")

loadTools()

for (const file of ["src/generic/engine.js", "src/generic/shadow.js"])
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, file), "utf8"), { filename: file })

const Shadow = globalThis.MindBridgeShadow

const ID = "00000000-0000-0000-0000-000000000001"

const SECRET = "Zebra-secret-text"

const page = ({ busy = false } = {}) => {
  const msg = (role, content) =>
    h("div", { attrs: { class: "turn", "data-message-author-role": role } }, h("p", {}, text(content)))
  const body = h("body", {}, h("main", busy ? { attrs: { "aria-busy": "true" } } : {},
    msg("user", `Question ${SECRET}?`),
    msg("assistant", "Answer here, longer.")))
  const doc = createDocument(body, { title: `${SECRET} - ChatGPT` })
  doc.querySelector = (sel) => busy && sel === '[aria-busy="true"]' ? body.childNodes[0] : null
  return doc
}

const fakeTimers = () => {
  const pending = new Map()
  let next = 1
  return {
    setTimeout: (fn) => { const id = next++; pending.set(id, fn); return id },
    clearTimeout: (id) => pending.delete(id),
    flush: () => { const fns = [...pending.values()]; pending.clear(); fns.forEach(fn => fn()) },
    pending
  }
}

const runner = ({ enabled = true, busy = false, hostname = "chatgpt.com", pathname = `/c/${ID}` } = {}) => {
  const timers = fakeTimers()
  const location = { hostname, pathname }
  const shadow = Shadow.create({
    enabled, document: page({ busy }), location, getComputedStyle,
    MutationObserver: FakeMutationObserver,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout
  })
  return { shadow, timers, location }
}

const structured = (overrides = {}) => ({
  platform: "chatgpt", conversationId: ID, title: SECRET,
  messages: [{ role: "user", content: `Question ${SECRET}?` }, { role: "assistant", content: "Answer here, longer." }],
  ...overrides
})

/* ---------- off by default ---------- */

test("shadow mode is off by default and inert when off", () => {

  assert.equal(Shadow.SHADOW_ENABLED, false)

  const { shadow, timers } = runner({ enabled: false })

  assert.equal(shadow.start(), false)
  shadow.observeStructured(structured())
  assert.equal(timers.pending.size, 0)
  assert.deepEqual(shadow.metrics(), {})

})

test("runs only on the built-in sites (G1)", () => {

  assert.equal(runner({ hostname: "example.com" }).shadow.start(), false)

})

/* ---------- comparator ---------- */

test("compare: numbers only — counts, role agreement, unknown rate, similarity", () => {

  const dom = { messages: [{ role: "user", content: "a b" }, { role: "unknown", content: "c d" }, { role: "assistant", content: "x" }] }
  const s = { messages: [{ role: "user", content: "a b" }, { role: "assistant", content: "c d" }] }

  const r = Shadow.compare(dom, s)

  assert.deepEqual(r, {
    domCount: 3, structuredCount: 2, countExact: false,
    roleAgreement: 1,          // unknown is not counted as agreement or disagreement
    unknownRate: 1 / 3,
    similarity: 4 / 5
  })

  assert.ok(Object.values(r).every(v => typeof v === "number" || typeof v === "boolean" || v === null))

})

/* ---------- runner ---------- */

test("after a quiet period: engine runs, compared against the structured result; metrics hold no text", () => {

  const { shadow, timers } = runner()

  assert.equal(shadow.start(), true)
  shadow.observeStructured(structured())

  FakeMutationObserver.instances.at(-1).trigger()
  timers.flush()

  const m = shadow.metrics().chatgpt

  assert.equal(m.runs, 1)
  assert.equal(m.eligible, 1)
  assert.equal(m.compared, 1)
  assert.equal(m.countExactRate, 1)
  assert.equal(m.meanRoleAgreement, 1)
  assert.equal(m.meanSimilarity, 1)

  const dump = JSON.stringify(shadow.metrics())
  assert.doesNotMatch(dump, new RegExp(`${SECRET}|${ID}|Question|Answer`))

})

test("no structured result for this conversation: counted, not compared", () => {

  const { shadow, timers } = runner()

  shadow.start()
  shadow.observeStructured(structured({ conversationId: "other-conversation-0001" }))
  timers.flush()

  assert.equal(shadow.metrics().chatgpt.compared, 0)
  assert.equal(shadow.metrics().chatgpt.notCompared, 1)

})

test("streaming indicator (aria-busy) defers the snapshot", () => {

  const { shadow, timers } = runner({ busy: true })

  shadow.start()
  timers.flush()

  assert.deepEqual(shadow.metrics(), {})

})

test("SPA path change: final snapshot for the old path, structured result dropped", () => {

  const { shadow, timers, location } = runner()

  shadow.start()
  shadow.observeStructured(structured())

  location.pathname = "/c/00000000-0000-0000-0000-000000000002"
  FakeMutationObserver.instances.at(-1).trigger()

  // the pending run for the old path happened immediately
  assert.equal(shadow.metrics().chatgpt.compared, 1)

  timers.flush()

  // the new path has no structured result yet
  assert.equal(shadow.metrics().chatgpt.runs, 2)
  assert.equal(shadow.metrics().chatgpt.compared, 1)

})

/* ---------- contract: no writes, no logs ---------- */

test("shadow code has no storage, messaging, network or console access", () => {

  const code = fs.readFileSync(path.join(ROOT, "src/generic/shadow.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")

  assert.doesNotMatch(code, /\bchrome\b|STORE_CHAT|sendMessage|postMessage|\bfetch\s*\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|console\./)

})

test("content-script tap: structured chat reaches the shadow; live store unchanged", async () => {

  const seen = []
  const world = createWorld()
  const tab = world.openTab({ path: "/c/chat-0001", shadow: { observeStructured: (c) => seen.push(c.conversationId) } })

  tab.fetched("chat-0001")
  await settle()

  assert.deepEqual(seen, ["chat-0001"])
  assert.deepEqual(world.keys(), ["chatgpt:chat-0001"])

})

test("content-script tap: a throwing shadow can't break capture", async () => {

  const world = createWorld()
  const tab = world.openTab({ path: "/c/chat-0001", shadow: { observeStructured: () => { throw new Error("boom") } } })

  tab.fetched("chat-0001")
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:chat-0001"])

})

test("manifest: generic files load in a separate ISOLATED entry; permissions are only the agreed ones", () => {

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"))

  const entry = manifest.content_scripts.find(s => s.js.includes("src/generic/shadow.js"))

  assert.deepEqual(entry.js, ["src/generic/descriptor.js", "src/generic/engine.js", "src/generic/shadow.js"])
  assert.equal(entry.world, undefined)
  assert.deepEqual(manifest.permissions, ["storage", "activeTab", "scripting", "sidePanel"])
  assert.deepEqual(manifest.host_permissions, ["https://chatgpt.com/*", "https://claude.ai/*"])

})
