/* =========================================
Popup: untrusted text is only ever text

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { createWorld, settle } = require("./harness")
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
