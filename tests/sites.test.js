/* =========================================
Optional sites: only with Chrome's
permission, and easy to turn off

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { createWorld, settle, read, ROOT } = require("./harness")
const { openPopup } = require("./popup-harness")

const ORIGIN = "https://gemini.google.com/*"

const manifest = JSON.parse(read("manifest.json"))

const row = (panel) => panel.sites().find(r => r.textContent.startsWith("Gemini"))

const press = async (panel) => { await row(panel).all("site-button")[0].click(); await settle() }

test("Gemini is optional: no access is asked for at install", () => {

  assert.deepEqual(manifest.optional_host_permissions, [ORIGIN])
  assert.doesNotMatch(JSON.stringify([manifest.host_permissions, manifest.content_scripts, manifest.permissions]), /google/)

})

test("turning a site on asks Chrome, then registers its scripts; off removes them", async () => {

  const world = createWorld()

  await settle()
  assert.deepEqual(world.registered, [])

  const panel = await openPopup(world)

  assert.match(row(panel).textContent, /Gemini: off/)

  world.answers.allow = false
  await press(panel)
  assert.deepEqual(world.registered, [])
  assert.match(panel.status(), /Gemini stays off/)

  world.answers.allow = true
  await press(panel)

  assert.equal(world.registered.length, 1)

  const [{ id, matches, js, world: jsWorld }] = world.registered

  assert.equal(id, "gemini")
  assert.deepEqual([...matches], [ORIGIN])
  assert.equal(jsWorld, undefined, "never in the page's own world")
  js.forEach(file => assert.ok(fs.existsSync(path.join(ROOT, file)), file))
  assert.ok(!js.includes("src/content/capture.js"), "no network code on this site")
  assert.match(row(panel).textContent, /Gemini: on/)

  await press(panel)

  assert.deepEqual(world.registered, [])
  assert.match(row(panel).textContent, /Gemini: off/)
  assert.match(panel.status(), /saved chats stay here/)

})

test("scripts are registered again when the worker starts, e.g. after an update", async () => {

  const world = createWorld({}, { granted: [ORIGIN] })

  await settle()

  assert.equal(world.registered.length, 1)

})

test("turning a site off tells open tabs to stop; other sites keep running", async () => {

  const world = createWorld({}, { granted: [ORIGIN] })

  const tab = world.openTab({ path: "/c/a" })

  await world.permissions.remove({ origins: [ORIGIN] })
  await settle()

  assert.deepEqual(JSON.parse(JSON.stringify(world.sentToTabs)), [{ type: "MINDBRIDGE_SITE_OFF", platform: "gemini" }])

  tab.load()
  await settle()
  assert.deepEqual(world.keys(), ["chatgpt:a"])

})

test("a partial chat is marked in the list, when read, and when continued", async () => {

  const chat = (id, extra) => ({ platform: "gemini", conversationId: id, title: id, timestamp: 1, messages: [{ role: "user", content: "x" }], ...extra })

  const panel = await openPopup(createWorld({ mindbridge_chats: [chat("part", { partial: true }), chat("full")] }))

  assert.deepEqual(panel.cards().map(card => card.all("badge-partial").length), [1, 0])

  const [card] = panel.cards()

  await card.all("chat-export")[0].click()
  assert.equal(JSON.parse(panel.exported[0]).chats[0].partial, true)

  await card.all("chat-continue")[0].click()
  await settle()
  assert.match(panel.output.textContent, /some messages may be missing.*scroll to the very top/)
  assert.match(panel.output.all("continue-preview")[0].textContent, /saved Gemini chat[\s\S]*The saved chat is incomplete/)

})
