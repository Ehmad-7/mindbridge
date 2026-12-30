/* =========================================
Chats read from a page that may show only
part of them: nothing lost, nothing doubled

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { read } = require("./harness")

const sandbox = vm.createContext({})
vm.runInContext(read("src/memory/merge.js"), sandbox)
const { mergeWindow, GAP } = vm.runInContext("MindBridgeMerge", sandbox)

// "q1 a1" -> messages; q = user, a = assistant
const list = (s) => s.split(" ").filter(Boolean).map(w => ({ role: w[0] === "q" ? "user" : "assistant", content: w }))

const merge = (saved, seen, options = {}) => {
  const { messages, complete } = mergeWindow(list(saved), list(seen), { savedComplete: false, fromStart: false, ...options })
  return [messages.map(m => m.content === GAP.content ? "GAP" : m.content).join(" "), complete]
}

const START = { fromStart: true }
const COMPLETE = { savedComplete: true }

test("first save: complete only when the start was seen", () => {
  assert.deepEqual(merge("", "q1 a1"), ["q1 a1", false])
  assert.deepEqual(merge("", "q1 a1", START), ["q1 a1", true])
})

test("new messages are added, and older ones above are filled in", () => {
  assert.deepEqual(merge("q1 a1 q2 a2", "q2 a2 q3 a3", COMPLETE), ["q1 a1 q2 a2 q3 a3", true])
  assert.deepEqual(merge("q2 a2 q3 a3", "q1 a1 q2 a2 q3 a3"), ["q1 a1 q2 a2 q3 a3", false])
  assert.deepEqual(merge("q2 a2 q3 a3", "q1 a1 q2 a2 q3 a3", START), ["q1 a1 q2 a2 q3 a3", true])
})

test("a smaller window never shortens a saved chat", () => {
  for (const seen of ["q1 a1", "q2 a2", "q3 a3", "q2"])
    assert.deepEqual(merge("q1 a1 q2 a2 q3 a3", seen, COMPLETE), ["q1 a1 q2 a2 q3 a3", true], seen)
})

test("finished, regenerated and edited messages replace the old ones", () => {
  assert.deepEqual(merge("q1 a1 q2 a", "q1 a1 q2 a2", COMPLETE), ["q1 a1 q2 a2", true])
  assert.deepEqual(merge("q1 a1 q2 a2", "q2 a2new", COMPLETE), ["q1 a1 q2 a2new", true])
  assert.deepEqual(merge("q1 a1 q2 a2", "q1 a1 q2new a2new", COMPLETE), ["q1 a1 q2new a2new", true])
  assert.deepEqual(merge("q1 a1 q2 a2", "q1new a1new", START), ["q1new a1new", true])
})

test("a repeated short prompt can't erase what came after the first one", () => {
  assert.deepEqual(merge("q a1 q2 a2 q3 a3", "q a9", COMPLETE), ["q a1 q2 a2 q3 a3 GAP q a9", false])
  assert.deepEqual(merge("q a1 q a2", "q a2 q a3", COMPLETE), ["q a1 q a2 q a3", true])
})

test("no overlap keeps both parts, marks the gap, and later windows still fit", () => {
  assert.deepEqual(merge("q1 a1", "q8 a8", COMPLETE), ["q1 a1 GAP q8 a8", false])
  const saved = [...list("q1 a1"), { ...GAP }, ...list("q8 a8")]
  const next = mergeWindow(saved, list("q8 a8 q9 a9"), { savedComplete: false, fromStart: false })
  assert.equal(next.messages.length, 7)
  const filled = mergeWindow(saved, list("q1 a1 q2 a2 q8 a8"), { savedComplete: false, fromStart: true })
  assert.deepEqual([filled.messages.length, filled.complete], [6, true])
})
