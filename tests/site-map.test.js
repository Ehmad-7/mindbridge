/* =========================================
Site map recorder (dev tool): keeps the
page's structure, never anything private

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { read } = require("./harness")
const { h, text, createDocument, getComputedStyle } = require("./fake-dom")

const page = () => h("body", {},
  h("nav", {}, h("a", { attrs: { "data-testid": "salary-talk", "aria-label": "Private Ahmad" } }, text("Private chat"))),
  h("model-response", { attrs: { class: "turn-x1 u-123456789 bg-[url(https://a.example/ahmad)]", "data-testid": "model-turn", "data-id": "abcDEF1234567", "data-u99": "z" } },
    text("MBREPLY Ahmad's PIN is 1234 سلام")),
  h("user-query", {}, text("MBTEST hello Ahmad")),
  h("div", { attrs: { contenteditable: "true", class: "ql-editor" } }, text("draft by Ahmad"))
)

const run = (step, { body = page(), hostname = "gemini.google.com" } = {}) => {

  const files = []

  const document = createDocument(body, { title: "Ahmad's plans - Google Gemini" })

  document.createElement = () => ({ click() { files.push(this.download) } })

  const saved = []

  const sandbox = {
    document, getComputedStyle, URLSearchParams, setTimeout() {},
    location: { hostname, pathname: "/app/8f14e45fceea467a", search: "?who=ahmad" },
    Blob: class { constructor([t]) { saved.push(t) } },
    URL: { createObjectURL: () => "blob:1", revokeObjectURL() {} }
  }

  vm.createContext(sandbox)
  vm.runInContext(read("src/generic/descriptor.js"), sandbox)
  vm.runInContext(read("tools/site-map/map.js"), sandbox)

  return { result: sandbox.MindBridgeSiteMap.save(step), files, json: saved[0] }

}

const PRIVATE = /ahmad|private|salary|talk|1234|8f14|abcDEF|https|example|draft|hello|سلام|plans|who/i

test("the test chat keeps tags, classes, test IDs and test words only", () => {

  const { result, files, json } = run("1-test-chat")

  assert.equal(result.ok, true)
  assert.deepEqual(files, ["mindbridge-map-gemini-1-test-chat.json"])

  for (const kept of ["model-response", "user-query", "turn-x1", "ql-editor", "model-turn", "data-id", "MBTEST", "MBREPLY", "Google Gemini"])
    assert.ok(json.includes(kept), kept)

  assert.doesNotMatch(json, PRIVATE)
  assert.equal(JSON.parse(json).path, "/app/0x00x00xxxxx000x")

})

test("a real long chat keeps no text and no attribute values at all", () => {

  const { json } = run("2-long-chat-opened")

  assert.doesNotMatch(json, PRIVATE)
  assert.doesNotMatch(json, /MBTEST|MBREPLY|model-turn/)
  assert.ok(json.includes("model-response"))

})

test("other sites, and a page without the test chat, are refused", () => {

  assert.equal(run("1-test-chat", { hostname: "bank.example" }).result.ok, false)

  const other = run("1-test-chat", { body: h("body", {}, text("MBTEST only")) })

  assert.equal(other.result.ok, false)
  assert.equal(other.json, undefined)

})

test("the recorder can't use the network, storage or messages, and isn't in the extension", () => {

  const code = read("tools/site-map/map.js") + read("tools/site-map/popup.js")

  assert.doesNotMatch(code, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon|sendMessage|chrome\.storage|innerHTML/)
  assert.deepEqual(JSON.parse(read("tools/site-map/manifest.json")).permissions, ["activeTab", "scripting"])
  assert.doesNotMatch(read("manifest.json"), /site-map/)

})
