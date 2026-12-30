/* =========================================
Popup: untrusted text is only ever text

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { createWorld, settle, read } = require("./harness")
const { openPopup } = require("./popup-harness")
const { LIVE_FILES, code } = require("./live-files")

const HTML = `<img src=x onerror="alert(1)"><b>bold</b>`

const htmlChat = (id = "a") => ({
  platform: "chatgpt", conversationId: id, title: HTML, timestamp: 1,
  messages: [{ role: "user", content: HTML }]
})

test("no loaded script can turn text into HTML", () => {

  for (const file of LIVE_FILES)
    assert.doesNotMatch(code(file), /innerHTML|outerHTML|innerText|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|setHTML/, file)

})

test("titles and messages containing HTML are shown as text", async () => {

  const popup = await openPopup(createWorld({ mindbridge_chats: [htmlChat()] }))

  const [card] = popup.cards()

  assert.equal(card.all("chat-title")[0].textContent, HTML)

  card.click()
  await settle()

  const [message] = popup.output.all("message-content")

  assert.equal(message.textContent, HTML)
  assert.equal(message.children.length, 0)

})

test("list, delete and Clear Memory work through the popup", async () => {

  const world = createWorld({ mindbridge_chats: [htmlChat("a"), htmlChat("b")] })

  const popup = await openPopup(world)

  assert.equal(popup.cards().length, 2)

  popup.cards()[0].all("chat-delete")[0].click()
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:b"])
  assert.equal(popup.cards().length, 1)

  await popup.press("clearMemory")

  assert.deepEqual(world.keys(), [])
  assert.match(popup.output.textContent, /No chats found/)

})

test("the toolbar icon opens a side panel, never a popup", () => {

  const manifest = JSON.parse(read("manifest.json"))

  // Chrome closes a popup when a file dialog is used
  assert.equal(manifest.action.default_popup, undefined)
  assert.equal(manifest.side_panel.default_path, "src/ui/popup.html")
  assert.ok(Number(manifest.minimum_chrome_version) >= 114)
  assert.deepEqual(createWorld().panelBehavior, [{ openPanelOnActionClick: true }])

})

test("the open panel follows new chats, but never leaves an open conversation", async () => {

  const world = createWorld({ mindbridge_chats: [htmlChat("a")] })

  const popup = await openPopup(world)

  const save = (id) => world.toWorker(
    { type: "MINDBRIDGE_STORE_CHAT", chat: world.chatFor("chatgpt", id), generation: 0 },
    world.captureSender(`https://chatgpt.com/c/${id}`)
  )

  await save("b")
  await settle()
  assert.equal(popup.cards().length, 2)

  popup.cards()[0].click()
  await save("c")
  await settle()

  assert.equal(popup.cards().length, 0)
  assert.equal(popup.output.all("message-content").length, 1)

})
