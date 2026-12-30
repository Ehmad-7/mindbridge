/* =========================================
Insert: only an empty, clearly identified
message box, and never a send

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { createWorld, read } = require("./harness")
const { code } = require("./live-files")

const box = (textContent = "", visible = true) => ({
  textContent,
  getClientRects: () => visible ? [{}] : [],
  checkVisibility: () => visible
})

// boxes: selector -> elements. type: what the site's editor does
const load = (boxes, type = (target, text) => { target.textContent += text }) => {

  const calls = []

  const document = {
    activeElement: null,
    querySelectorAll: (selector) => boxes[selector] || [],
    execCommand(command, _, text) {
      calls.push(command)
      type(document.activeElement, text)
    }
  }

  for (const element of Object.values(boxes).flat())
    element.focus = () => { document.activeElement = element }

  const sandbox = { document, setTimeout: (fn) => setTimeout(fn, 0) }
  sandbox.window = sandbox
  vm.createContext(sandbox)
  vm.runInContext(read("src/content/insert.js"), sandbox)

  return { insert: (text) => sandbox.MindBridgeInsert.insert(["new", "old"], text), calls }

}

test("text goes into the one visible, empty box", async () => {

  const target = box("\u200B\n")

  const { insert, calls } = load({ new: [box("hidden copy", false), target] })

  assert.equal(await insert("Hello\nworld"), "inserted")
  assert.match(target.textContent, /Hello\nworld$/)
  assert.deepEqual(calls, ["insertText"])

})

test("text already in the box is never touched", async () => {

  const target = box("my draft")

  const { insert, calls } = load({ new: [target] })

  assert.equal(await insert("Hello"), "not-empty")
  assert.equal(target.textContent, "my draft")
  assert.deepEqual(calls, [])

})

test("no box, or several: nothing is changed", async () => {

  for (const boxes of [{}, { new: [box(), box()], old: [box()] }, { new: [box("", false)] }]) {

    const { insert, calls } = load(boxes)

    assert.equal(await insert("Hello"), "no-box")
    assert.deepEqual(calls, [])

  }

})

test("the second selector is used when the first finds nothing", async () => {

  const { insert } = load({ old: [box()] })

  assert.equal(await insert("Hello"), "inserted")

})

test("text that went in only partly is reported, not called a success", async () => {

  const { insert } = load({ new: [box()] }, (target, text) => { target.textContent += text.slice(0, 5) })

  assert.equal(await insert("Hello world, all of it"), "unconfirmed")

})

test("the script can't send: no click, submit or key events", () => {

  assert.doesNotMatch(code("src/content/insert.js"), /click|submit|KeyboardEvent|dispatchEvent|Enter/)

})

test("only MindBridge's own pages can ask a tab to insert", async () => {

  const world = createWorld()

  for (const platform of ["chatgpt", "claude"]) {

    const tab = world.openTab({ platform, path: "/" })

    const asked = []

    tab.replaceInsert((selectors, text) => { asked.push([selectors.length > 0, text]); return Promise.resolve("inserted") })

    const message = { type: "MINDBRIDGE_INSERT", text: "Hello" }

    assert.equal((await tab.message(message)).result, "inserted")
    assert.equal(await tab.message(message, { id: "mindbridge-test", url: "https://chatgpt.com/" }), undefined)
    assert.equal(await tab.message(message, { id: "other", url: "chrome-extension://other/x.html" }), undefined)
    assert.equal(await tab.message({ ...message, text: {} }), undefined)
    tab.pageMessage(message)

    assert.deepEqual(asked, [[true, "Hello"]])

  }

})
