/* =========================================
Export: one chat per file, a separate
backup, safe names, secret warnings.
Through the real popup.

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { createWorld, settle, read } = require("./harness")
const { openPopup } = require("./popup-harness")

const sandbox = vm.createContext({})
vm.runInContext(read("src/memory/exportFile.js"), sandbox)
const Export = vm.runInContext("MindBridgeExport", sandbox)

const WHEN = new Date(2026, 0, 5, 12).getTime()

const chat = (id, title = `Title ${id}`, content = `text ${id}`) => ({
  platform: "chatgpt", conversationId: id, title, timestamp: WHEN,
  messages: [{ role: "user", content }]
})

const exportCard = async (popup, index = 0) => {
  await popup.cards()[index].all("chat-export")[0].click({ stopPropagation() {} })
  await settle()
}

test("a chat's Export button gives one file with only that chat", async () => {

  const popup = await openPopup(createWorld({ mindbridge_chats: [chat("a"), chat("b"), chat("c")] }))

  await exportCard(popup, 1)

  assert.equal(popup.exported.length, 1)

  const file = JSON.parse(popup.exported[0])

  assert.equal(file.kind, "chat")
  assert.equal(file.totalChats, 1)
  assert.deepEqual(file.chats.map(c => c.conversationId), ["b"])
  assert.doesNotMatch(popup.exported[0], /text a|text c|Title a|Title c/)
  assert.deepEqual(popup.fileNames, ["mindbridge-Title-b-2026-01-05.json"])
  assert.equal(popup.cards().length, 3, "the list stays open")

})

test("Backup all is a separate, labelled button after the others", async () => {

  const popup = await openPopup(createWorld({ mindbridge_chats: [chat("a"), chat("b")] }))

  await popup.press("backupAll")

  const file = JSON.parse(popup.exported[0])

  assert.equal(file.kind, "backup")
  assert.equal(file.chats.length, 2)
  assert.match(popup.fileNames[0], /^mindbridge-backup-all-2-chats-\d{4}-\d\d-\d\d\.json$/)

  const html = read("src/ui/popup.html")
  const ids = [...html.matchAll(/<button id="(\w+)"/g)].map(m => m[1])

  assert.equal(ids.at(-1), "backupAll")
  assert.match(html, /Backup all chats/)

})

test("nothing saved: no empty backup file", async () => {

  const popup = await openPopup(createWorld())

  await popup.press("backupAll")

  assert.equal(popup.exported.length, 0)
  assert.equal(popup.status(), "No chats to back up")

})

test("file names are safe whatever the title is", () => {

  const name = (title) => Export.chatFileName({ title, timestamp: WHEN })

  for (const [title, expected] of [
    ["../../etc/passwd", "etc-passwd"],
    ["C:\\Windows\\con.exe", "C-Windows-con-exe"],
    ["a\u202Egnp.exe\u0000\n", "a-gnp-exe"],
    ["???", "chat"], ["", "chat"], ["...", "chat"],
    ["Caf\u00e9 plan", "Caf\u00e9-plan"],
    ["\u0645\u06cc\u0631\u06cc \u0686\u06cc\u0679", "\u0645\u06cc\u0631\u06cc-\u0686\u06cc\u0679"]
  ]) assert.equal(name(title), `mindbridge-${expected}-2026-01-05.json`)

  for (const title of ["x".repeat(5000), "\u{20000}".repeat(500), "\ufdfa".repeat(500)])
    assert.ok(Buffer.byteLength(name(title)) < 255)

})

test("likely secrets: nothing is exported until the user chooses", async () => {

  const world = createWorld({ mindbridge_chats: [chat("a", "password: hunter22", "password: hunter22 hello")] })
  const before = structuredClone(world.store)
  const popup = await openPopup(world)

  await exportCard(popup)

  assert.equal(popup.exported.length, 0)
  assert.match(popup.notice.textContent, /may contain secrets: 2 passwords/)
  assert.doesNotMatch(popup.notice.textContent, /hunter22/)

  await popup.choose("Cancel")
  assert.equal(popup.exported.length, 0)

  await exportCard(popup)
  await popup.choose("Export with secrets hidden")

  const hidden = JSON.parse(popup.exported[0])
  assert.equal(hidden.redacted, true)
  assert.doesNotMatch(popup.exported[0], /hunter22/)
  assert.match(hidden.chats[0].messages[0].content, /hello$/)

  await exportCard(popup)
  await popup.choose("Export everything as it is")

  assert.equal(JSON.parse(popup.exported[1]).redacted, false)
  assert.match(popup.exported[1], /hunter22/)

  // the file name never carries it, and memory is unchanged
  popup.fileNames.forEach(name => assert.doesNotMatch(name, /hunter22/))
  assert.deepEqual(world.store, before)

})

test("Backup all warns too", async () => {

  const popup = await openPopup(createWorld({ mindbridge_chats: [chat("a"), chat("b", "T", "password: hunter22")] }))

  await popup.press("backupAll")

  assert.equal(popup.exported.length, 0)
  assert.match(popup.notice.textContent, /This backup may contain secrets: 1 password/)

})
