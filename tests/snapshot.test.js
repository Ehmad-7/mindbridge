/* =========================================
Snapshot classifier + merge tests (P2)
src/generic/snapshot.js

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const ROOT = path.join(__dirname, "..")

vm.runInThisContext(fs.readFileSync(path.join(ROOT, "src/generic/snapshot.js"), "utf8"), { filename: "src/generic/snapshot.js" })

const { classify, merge } = globalThis.MindBridgeSnapshot

const u = (content, extra = {}) => ({ role: "user", content, ...extra })
const a = (content, extra = {}) => ({ role: "assistant", content, ...extra })
const x = (content, extra = {}) => ({ role: "unknown", content, ...extra })

const dom = (messages) => ({ source: "dom", messages })

const TOP = { atTop: true, loading: false, firstMessagePresent: true }

const contents = (r) => r.messages.map(m => m.content)

/* ---------- classification ---------- */

test("classify: structured source (or absent source) is complete", () => {

  assert.equal(classify({ source: "structured", messages: [u("q")] }, {}).class, "complete")
  assert.equal(classify({ messages: [u("q")] }).class, "complete")

})

test("classify: region at top, no loader, first message present -> complete", () => {

  assert.equal(classify(dom([u("q"), a("r")]), TOP).class, "complete")

})

test("classify: middle-of-history window or missing evidence -> partial", () => {

  for (const signals of [
    { ...TOP, atTop: false },
    { ...TOP, loading: true },
    { ...TOP, firstMessagePresent: false },
    { atTop: true },                         // unobserved signals are not evidence
    { atTop: "yes", loading: 0, firstMessagePresent: 1 },
    undefined
  ])
    assert.equal(classify(dom([u("q"), a("r")]), signals).class, "partial", JSON.stringify(signals))

})

test("classify: unexplained count drop -> uncertain, even with completeness evidence", () => {

  assert.equal(classify(dom([u("q")]), { ...TOP, countShrank: true }).class, "uncertain")
  assert.equal(classify(dom([u("q")]), { ...TOP, countShrank: true, scrolled: true }).class, "complete")
  assert.equal(classify(dom([u("q")]), { atTop: false, countShrank: true, scrolled: true }).class, "partial")

})

test("classify: invalid or empty snapshots are uncertain", () => {

  for (const snapshot of [null, {}, { source: "dom" }, { source: "html", messages: [] }, dom([{ role: "bot", content: "x" }]), dom([])])
    assert.equal(classify(snapshot, TOP).class, "uncertain", JSON.stringify(snapshot))

})

/* ---------- merge ---------- */

test("merge: partial windows scrolled up and down never shrink; order preserved", () => {

  const stored = [u("q1"), a("r1"), u("q2"), a("r2"), u("q3"), a("r3")]

  // window of the middle only
  const middle = merge(stored, [u("q2"), a("r2")])
  assert.equal(middle.status, "merged")
  assert.deepEqual(contents(middle), ["q1", "r1", "q2", "r2", "q3", "r3"])

  // scrolled down: newer messages appended after the aligned ones
  const down = merge(stored, [u("q3"), a("r3"), u("q4"), a("r4")])
  assert.deepEqual(contents(down), ["q1", "r1", "q2", "r2", "q3", "r3", "q4", "r4"])

  // scrolled up past what was stored: earlier messages inserted before
  const up = merge([u("q2"), a("r2"), u("q3")], [u("q1"), a("r1"), u("q2"), a("r2"), u("q3")])
  assert.deepEqual(contents(up), ["q1", "r1", "q2", "r2", "q3"])

})

test("merge: inputs are not mutated", () => {

  const stored = [u("q1"), a("r1")]
  const incoming = [u("q1"), a("r1 grown")]
  const before = structuredClone([stored, incoming])

  merge(stored, incoming)

  assert.deepEqual([stored, incoming], before)

})

test("merge: streaming growth updates in place (with and without keys)", () => {

  const grown = merge([u("q1"), a("Hello")], [u("q1"), a("Hello world, more text")])
  assert.equal(grown.status, "merged")
  assert.deepEqual(contents(grown), ["q1", "Hello world, more text"])

  const keyed = merge([u("q1", { key: "k1" }), a("Hel", { key: "k2" })], [u("q1", { key: "k1" }), a("Hello there", { key: "k2" })])
  assert.deepEqual(contents(keyed), ["q1", "Hello there"])

  // growth needs the same role: no cross-role update
  const crossRole = merge([u("q1"), a("Hello")], [u("q1"), u("Hello world")])
  assert.deepEqual(contents(crossRole), ["q1", "Hello", "Hello world"])

})

test("merge: known stored role is never replaced by incoming unknown", () => {

  const r = merge([u("q1"), a("r1")], [x("q1"), x("r1")])

  assert.equal(r.status, "merged")
  assert.deepEqual(r.messages.map(m => m.role), ["user", "assistant"])

})

test("merge: stored unknown upgraded only by T1/T2 evidence", () => {

  const stored = [x("q1"), a("r1")]

  assert.deepEqual(merge(stored, [u("q1", { tier: "T1" }), a("r1")]).messages.map(m => m.role), ["user", "assistant"])
  assert.deepEqual(merge(stored, [u("q1", { tier: "T2" }), a("r1")]).messages.map(m => m.role), ["user", "assistant"])
  assert.deepEqual(merge(stored, [u("q1"), a("r1")]).messages.map(m => m.role), ["unknown", "assistant"])
  assert.deepEqual(merge(stored, [u("q1", { tier: "T3" }), a("r1")]).messages.map(m => m.role), ["unknown", "assistant"])

  assert.ok(merge(stored, [u("q1", { tier: "T1" }), a("r1")]).messages.every(m => !("tier" in m)), "tier is not stored")

})

test("merge: unknown aligns only on exactly equal content", () => {

  // normalized-equal but not exact: not aligned, so inserted, nothing replaced
  const r = merge([u("q1"), a("r1"), u("q2")], [x("q1 "), a("r1"), u("q2")])

  assert.deepEqual(r.messages.map(m => [m.role, m.content]), [["user", "q1"], ["unknown", "q1 "], ["assistant", "r1"], ["user", "q2"]])

})

test("merge: low alignment -> conflict, no messages returned", () => {

  const r = merge([u("q1"), a("r1"), u("q2")], [u("other 1"), a("other 2"), u("q2")])

  assert.equal(r.status, "conflict")
  assert.equal(r.messages, undefined)

})

test("merge: exactly half aligned is not low", () => {

  assert.equal(merge([u("q1"), a("r1")], [u("q1"), a("new")]).status, "merged")

})

test("merge: nothing stored, nothing incoming, or invalid input -> conflict", () => {

  assert.equal(merge([], [u("q1"), a("r1")]).status, "conflict")
  assert.equal(merge([u("q1")], []).status, "conflict")
  assert.equal(merge(null, [u("q1")]).status, "conflict")
  assert.equal(merge([u("q1")], [{ role: "bot", content: "q1" }]).status, "conflict")

})

test("merge: keys out of order or contradicting known roles -> conflict", () => {

  const stored = [u("q1", { key: "k1" }), a("r1", { key: "k2" })]

  assert.equal(merge(stored, [a("r1", { key: "k2" }), u("q1", { key: "k1" })]).status, "conflict")
  assert.equal(merge(stored, [u("q1", { key: "k1" }), u("r1", { key: "k2" })]).status, "conflict")

})

test("merge: keyed snapshot keeps stored messages it doesn't show", () => {

  const stored = [u("q1", { key: "k1" }), a("r1", { key: "k2" }), u("q2", { key: "k3" })]

  const r = merge(stored, [a("r1", { key: "k2" }), u("q2", { key: "k3" }), a("r2", { key: "k4" })])

  assert.equal(r.status, "merged")
  assert.deepEqual(r.messages.map(m => m.key), ["k1", "k2", "k3", "k4"])

})

test("the subsystem is pure: no browser or extension APIs", () => {

  const code = fs.readFileSync(path.join(ROOT, "src/generic/snapshot.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")

  assert.doesNotMatch(code, /\bchrome\.|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendMessage|postMessage|localStorage|sessionStorage|indexedDB|\bdocument\.|\bwindow\.|console\./)

})
