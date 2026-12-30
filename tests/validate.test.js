/* =========================================
Untrusted data: schema, size, prototype
pollution. Through the real worker and
popup.

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { createWorld, read } = require("./harness")
const { openPopup, openImport } = require("./popup-harness")

const sandbox = vm.createContext({})
vm.runInContext(read("src/memory/validate.js"), sandbox)
const Validate = vm.runInContext("MindBridgeValidate", sandbox)

const plain = (value) => JSON.parse(JSON.stringify(value))

const chat = (overrides = {}) => ({
  platform: "chatgpt", conversationId: "a", title: "T", timestamp: 5,
  messages: [{ role: "user", content: "x" }],
  ...overrides
})

const BAD = {
  "not an object": "text",
  "null": null,
  "array": [],
  "no platform": chat({ platform: undefined }),
  "platform with a separator": chat({ platform: "chat:gpt" }),
  "no id": chat({ conversationId: "" }),
  "id with markup": chat({ conversationId: "<b>" }),
  "numeric id": chat({ conversationId: 5 }),
  "title object": chat({ title: { x: 1 } }),
  "messages not a list": chat({ messages: { length: 1 } }),
  "null message": chat({ messages: [null] }),
  "unknown role": chat({ messages: [{ role: "root", content: "x" }] }),
  "inherited role name": chat({ messages: [{ role: "toString", content: "x" }] }),
  "content object": chat({ messages: [{ role: "user", content: {} }] }),
  "__proto__ in chat": JSON.parse('{"platform":"chatgpt","conversationId":"a","messages":[],"__proto__":{"x":1}}'),
  "__proto__ deep in an unknown field": chat({ extra: { deep: [JSON.parse('{"__proto__":{"x":1}}')] } }),
  "constructor in a message": chat({ messages: [{ role: "user", content: "x", constructor: { prototype: {} } }] })
}

test("a valid chat is copied: known fields only, old role names mapped", () => {

  const input = chat({ extra: "dropped", messages: [{ role: "human", content: " a\n", extra: 1 }, { role: "unknown", content: "b" }] })

  assert.deepEqual(plain(Validate.chat(input)), {
    schemaVersion: "1.0", platform: "chatgpt", conversationId: "a", title: "T", timestamp: 5,
    messages: [{ role: "user", content: " a\n" }, { role: "unknown", content: "b" }]
  })

})

test("malformed chats are rejected, and errors contain no values", () => {

  for (const [name, bad] of Object.entries(BAD))
    assert.throws(() => Validate.chat(bad), error => !/root|toString|<b>|chat:gpt/.test(error.message), name)

})

test("inherited fields are not accepted as data", () => {

  assert.throws(() => Validate.chat(Object.create(chat())))

})

test("size limits: characters, messages, chats", () => {

  const { LIMITS } = Validate

  assert.throws(() => Validate.chat(chat({ messages: [{ role: "user", content: "x".repeat(LIMITS.chatCharacters + 1) }] })), /too large/)
  assert.throws(() => Validate.chat(chat({ messages: new Array(LIMITS.messages + 1).fill({ role: "user", content: "x" }) })), /too many messages/)
  assert.throws(() => Validate.chats(new Array(LIMITS.chats + 1).fill(chat())), /too many conversations/)

  const big = chat({ messages: [{ role: "user", content: "x".repeat(LIMITS.chatCharacters) }] })
  assert.throws(() => Validate.chats(new Array(7).fill(big)), /file is too large/)

  assert.ok(Validate.chat(chat({ timestamp: 8e15 })).timestamp <= Date.now())

  assert.equal(Validate.chat(chat({ title: "t".repeat(5000) })).title.length, LIMITS.title)

})

test("the worker refuses every malformed capture and import; memory unchanged", async () => {

  const world = createWorld({ mindbridge_chats: [chat({ conversationId: "keep" })], mindbridge_deleted: { "chatgpt:z": 1 } })

  const before = structuredClone(world.store)

  for (const [name, bad] of Object.entries(BAD)) {

    const saved = await world.toWorker({ type: "MINDBRIDGE_STORE_CHAT", chat: bad, generation: 0 }, world.captureSender("https://chatgpt.com/c/a"))
    assert.equal(saved.ok, false, name)

    // one bad chat rejects the whole import
    const imported = await world.toWorker({ type: "MINDBRIDGE_IMPORT", chats: [chat(), bad] })
    assert.equal(imported.ok, false, name)

  }

  assert.deepEqual(world.store, before)
  assert.equal({}.x, undefined)

})

test("import page: polluted or malformed files are rejected with a reason", async () => {

  const world = createWorld({ mindbridge_chats: [chat({ conversationId: "keep" })] })
  const page = await openImport(world)

  for (const text of [
    "{not json", "null", "[]", '{"chats":[]}', '{"chats":[null]}',
    `{"__proto__":{"x":1},"chats":[${JSON.stringify(chat())}]}`,
    `{"chats":[{"__proto__":{"x":1},"platform":"chatgpt","conversationId":"a","messages":[]}]}`
  ]) {
    await page.pick(text)
    assert.equal(page.preview.children.length, 0)
    assert.match(page.status(), /^Import rejected: .*Memory was not changed\.$/, text)
    assert.deepEqual(world.keys(), ["chatgpt:keep"])
  }

})

test("an export can be imported again unchanged", async () => {

  const chats = [
    chat({ messages: [{ role: "user", content: "<b>q</b>" }, { role: "assistant", content: "```js\n  code\n```" }] }),
    chat({ platform: "claude", conversationId: "b" })
  ]

  const from = await openPopup(createWorld({ mindbridge_chats: chats }))
  await from.press("backupAll")

  const world = createWorld()
  const to = await openImport(world)
  await to.pick(from.exported[0])
  await to.choose("Import: add to my saved chats")

  assert.match(to.status(), /2 added/)
  assert.deepEqual(world.store.mindbridge_chats.map(({ schemaVersion, ...rest }) => rest), chats)

})

test("a damaged saved record doesn't break the popup or later captures", async () => {

  const world = createWorld({ mindbridge_chats: [null, chat(), chat({ conversationId: "bad", messages: [null] })] })

  const popup = await openPopup(world)

  assert.equal(popup.cards().length, 1)
  assert.match(popup.output.textContent, /2 damaged saved records/)

  await popup.press("backupAll")
  assert.match(popup.status(), /1 chats backed up · 2 damaged not exported/)

  const saved = await world.toWorker({ type: "MINDBRIDGE_STORE_CHAT", chat: chat({ conversationId: "new" }), generation: 0 }, world.captureSender("https://chatgpt.com/c/new"))
  assert.equal(saved.ok, true)

  await popup.press("clearMemory")
  assert.deepEqual(world.store.mindbridge_chats, [])

})

test("old saved chats without an ID still get one and are shown", async () => {

  const old = chat()
  delete old.conversationId

  const world = createWorld({ mindbridge_chats: [old] })
  const popup = await openPopup(world)

  assert.equal(popup.cards().length, 1)
  assert.match(world.store.mindbridge_chats[0].conversationId, /^legacy-/)

})
