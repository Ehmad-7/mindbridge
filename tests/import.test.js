/* =========================================
The import page: preview first, merge by
default, confirmed replace, deleted chats
only when ticked

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { createWorld, settle, read } = require("./harness")
const { openPopup, openImport } = require("./popup-harness")

const MERGE = "Import: add to my saved chats"
const REPLACE = "Replace all my saved chats…"
const CONFIRM = "Yes, replace everything"

const chat = (id, timestamp = 5, texts = ["x"], title = `Chat ${id}`) => ({
  schemaVersion: "1.0", platform: "chatgpt", conversationId: id, title, timestamp,
  messages: texts.map(content => ({ role: "user", content }))
})

const file = (...chats) => JSON.stringify({ app: "MindBridge", chats })

test("import opens inside the panel, with a way back, and no new tab", async () => {

  const popup = await openPopup(createWorld())

  await popup.press("importMemory")

  assert.equal(popup.location.href, "import.html")
  assert.match(read("src/ui/import.html"), /<a href="popup.html"/)
  assert.doesNotMatch(read("src/ui/popup.html"), /type="file"/)

})

test("a preview is shown before anything is saved", async () => {

  const world = createWorld({
    mindbridge_chats: [chat("same"), chat("newer", 5), chat("older", 50)],
    mindbridge_deleted: { "chatgpt:gone": 1 }
  })
  const before = structuredClone(world.store)
  const page = await openImport(world)

  await page.pick(file(chat("same"), chat("newer", 9, ["x", "y"]), chat("older", 5, ["z"]), chat("fresh"), chat("gone")))

  assert.match(page.preview.textContent, /5 chats in this file · 1 new · 1 to update · 2 already saved · 1 you deleted/)
  for (const status of ["new", "update", "same", "keep", "deleted"])
    assert.equal(page.rows(status).length, 1, status)

  assert.deepEqual(world.store, before)

  await page.choose(MERGE)

  assert.match(page.status(), /1 added, 1 updated, 2 already saved · 1 left deleted/)
  assert.deepEqual(world.keys(), ["chatgpt:fresh", "chatgpt:newer", "chatgpt:older", "chatgpt:same"])

})

test("a single-chat file and a backup from the popup both import; twice makes no duplicates", async () => {

  const popup = await openPopup(createWorld({ mindbridge_chats: [chat("a"), chat("b")] }))
  await popup.cards()[0].all("chat-export")[0].click({ stopPropagation() {} })
  await popup.press("backupAll")

  const [single, backup] = popup.exported
  const world = createWorld()
  const page = await openImport(world)

  await page.pick(single)
  await page.choose(MERGE)
  assert.deepEqual(world.keys(), ["chatgpt:a"])

  for (let i = 0; i < 2; i++) {
    await page.pick(backup)
    await page.choose(MERGE)
    assert.deepEqual(world.keys(), ["chatgpt:a", "chatgpt:b"])
  }

  assert.match(page.status(), /0 added, 0 updated, 2 already saved/)

})

test("deleted chats: unticked by default, restored only when ticked", async () => {

  const world = createWorld({ mindbridge_deleted: { "chatgpt:a": 1, "chatgpt:b": 1 } })
  const page = await openImport(world)

  await page.pick(file(chat("a"), chat("b")))

  assert.equal(page.boxes().length, 2)
  assert.ok(page.boxes().every(box => !box.checked))

  await page.choose(MERGE)
  assert.deepEqual(world.keys(), [])
  assert.deepEqual(world.tombstones(), ["chatgpt:a", "chatgpt:b"])

  await page.pick(file(chat("a"), chat("b")))
  const [a, b] = page.boxes()
  a.checked = true; a.listeners.change()
  // ticked, then unticked again
  b.checked = true; b.listeners.change()
  b.checked = false; b.listeners.change()
  await page.choose(MERGE)

  assert.deepEqual(world.keys(), ["chatgpt:a"])
  assert.deepEqual(world.tombstones(), ["chatgpt:b"])
  assert.match(page.status(), /1 deleted restored · 1 left deleted/)

})

test("replace needs a second, explicit confirmation, and can be cancelled", async () => {

  const world = createWorld({ mindbridge_chats: [chat("old1"), chat("old2")] })
  const page = await openImport(world)

  await page.pick(file(chat("new")))
  await page.choose(REPLACE)

  assert.deepEqual(world.keys(), ["chatgpt:old1", "chatgpt:old2"])
  assert.match(page.preview.textContent, /removes all 2 saved chats and keeps only 1 chat from this file/)
  assert.equal(page.has(MERGE), false)

  await page.choose("Cancel")
  assert.equal(page.has(MERGE), true)
  assert.deepEqual(world.keys(), ["chatgpt:old1", "chatgpt:old2"])

  await page.choose(REPLACE)
  await page.choose(CONFIRM)

  assert.deepEqual(world.keys(), ["chatgpt:new"])
  assert.match(page.status(), /Memory replaced: 2 chats removed, 1 chat saved/)

})

test("replace with only deleted, unticked chats is not offered", async () => {

  const world = createWorld({ mindbridge_chats: [chat("keep")], mindbridge_deleted: { "chatgpt:a": 1 } })
  const page = await openImport(world)

  await page.pick(file(chat("a")))
  await page.choose(REPLACE)

  assert.equal(page.has(CONFIRM), false)
  assert.deepEqual(world.keys(), ["chatgpt:keep"])

})

test("a file over the size limit is refused without being read", async () => {

  const page = await openImport(createWorld())

  page.input.files = [{ size: 25000001, text: async () => { throw new Error("was read") } }]
  await page.input.listeners.change()
  await settle()

  assert.match(page.status(), /the file is too large/)

})

test("the same file can be chosen again", async () => {

  const page = await openImport(createWorld())

  await page.pick(file(chat("a")))
  assert.equal(page.input.value, "")

  await page.pick("{broken")
  assert.equal(page.input.value, "")

})

test("titles containing HTML stay text; long lists are cut but counted", async () => {

  const world = createWorld()
  const page = await openImport(world)
  const chats = Array.from({ length: 350 }, (_, i) => chat(`c${i}`, 5, ["x"], "<img src=x onerror=alert(1)>"))

  await page.pick(file(...chats))

  assert.equal(page.rows("new").length, 300)
  assert.equal(page.rows("new")[0].all("chat-title")[0].textContent, "<img src=x onerror=alert(1)>")
  assert.match(page.preview.textContent, /350 new.*and 50 more/)

  await page.choose(MERGE)
  assert.equal(world.keys().length, 350)

})

test("not enough storage space: reported, memory unchanged", async () => {

  const world = createWorld({ mindbridge_chats: [chat("a")] })
  world.failNextWrite("Resource::kQuotaBytes quota exceeded")
  const page = await openImport(world)

  await page.pick(file(chat("b")))
  await page.choose(MERGE)

  assert.match(page.status(), /not enough storage space\. Memory was not changed/)
  assert.deepEqual(world.keys(), ["chatgpt:a"])

})
