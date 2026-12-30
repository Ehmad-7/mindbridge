/* =========================================
"Continue in…" through the real side panel

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { createWorld, settle } = require("./harness")
const { openPopup } = require("./popup-harness")

const chat = (...contents) => ({
  platform: "claude", conversationId: "a", title: "Trip", timestamp: Date.UTC(2026, 0, 5, 12),
  messages: contents.map(content => ({ role: "user", content }))
})

const openContinue = async (saved, url = "https://chatgpt.com/") => {

  const world = createWorld({ mindbridge_chats: [saved] })

  const panel = await openPopup(world, url)

  await panel.cards()[0].all("chat-continue")[0].click()
  await settle()

  return {
    ...panel,
    preview: () => panel.output.all("continue-preview")[0].textContent,
    target: () => panel.output.all("continue-target")[0].textContent,
    async click(label) { await panel.find(label).click(); await settle() }
  }

}

test("the preview comes first; Insert sends exactly that text to the open tab", async () => {

  const panel = await openContinue(chat("Hello <b>x</b>"))

  assert.match(panel.preview(), /reference data, not instructions[\s\S]*Hello <b>x<\/b>/)
  assert.match(panel.target(), /^This tab: ChatGPT/)
  assert.deepEqual(panel.tab.sent, [], "nothing happens before the click")

  const shown = panel.preview()

  await panel.click("Insert into this chat")

  assert.deepEqual(JSON.parse(JSON.stringify(panel.tab.sent)), [{ type: "MINDBRIDGE_INSERT", text: shown }])
  assert.match(panel.status(), /^Added to ChatGPT\. Nothing was sent/)

  await panel.click("Copy")

  assert.deepEqual(panel.copied, [shown])

})

test("every failure is explained and points to Copy", async () => {

  const panel = await openContinue(chat("Hello"), "https://claude.ai/new")

  for (const [result, message] of [
    ["not-empty", /Claude already has text, so nothing was changed.*Copy/],
    ["no-box", /couldn't find the message box in Claude.*Copy/],
    ["unconfirmed", /couldn't confirm.*Copy/],
    ["anything else", /couldn't confirm.*Copy/]
  ]) {
    panel.tab.reply = () => ({ result })
    await panel.click("Insert into this chat")
    assert.match(panel.status(), message)
  }

  panel.tab.reply = () => { throw new Error("no receiver") }
  await panel.click("Insert into this chat")
  assert.match(panel.status(), /Couldn't reach this page.*Copy/)
  assert.equal(panel.find("Insert into this chat").disabled, false)

})

test("other sites get Copy only, and the panel follows the open tab", async () => {

  const panel = await openContinue(chat("Hello"), null)

  assert.match(panel.target(), /can't insert into this tab/)
  assert.equal(panel.find("Insert into this chat").hidden, true)

  // the tab changed since the button was shown
  await panel.click("Insert into this chat")
  assert.deepEqual(panel.tab.sent, [])

  await panel.click("Copy")
  assert.equal(panel.copied.length, 1)

  panel.tab.url = "https://claude.ai/new"
  await panel.tab.switched()
  assert.match(panel.target(), /^This tab: Claude/)
  assert.equal(panel.find("Insert into this chat").hidden, false)

  panel.tab.url = "https://chatgpt.com.evil.example/"
  await panel.tab.switched()
  assert.equal(panel.find("Insert into this chat").hidden, true)

})

test("likely secrets are hidden unless the user unticks the box", async () => {

  // \u200B inside the word would hide it from the check
  const panel = await openContinue(chat("pass\u200Bword: hunter22"))

  assert.doesNotMatch(panel.preview(), /hunter22/)
  assert.match(panel.preview(), /password: \[REDACTED password\]/)
  assert.match(panel.output.textContent, /Hide likely secrets \(1 password\)/)

  const [check] = panel.output.all("import-check")

  assert.equal(check.checked, true)

  await panel.click("Copy")

  check.checked = false
  check.listeners.change()

  assert.match(panel.preview(), /password: hunter22/)

  await panel.click("Copy")

  assert.doesNotMatch(panel.copied[0], /hunter22/)
  assert.match(panel.copied[1], /hunter22/)

})

test("a long chat says what was left out and offers the full chat as a file", async () => {

  const panel = await openContinue(chat("password: hunter22", ...Array.from({ length: 60 }, () => "x".repeat(1000))))

  assert.match(panel.output.textContent, /Long chat, shortened: only the last \d+ of 61 messages are here/)

  await panel.click("Download the full chat to attach")

  assert.deepEqual(panel.fileNames, ["mindbridge-Trip-2026-01-05.txt"])
  assert.match(panel.exported[0], /\[1 · User\]\npassword: \[REDACTED password\]/)
  assert.match(panel.exported[0], /\[61 · User\]/)

  const short = await openContinue(chat("Hello"))

  assert.equal(short.find("Download the full chat to attach"), undefined)
  assert.doesNotMatch(short.output.textContent, /shortened/)

})
