/* =========================================
Every message's sender is checked, by the
worker and by the content script

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { createWorld, settle } = require("./harness")

const store = (world, sender, { platform = "chatgpt", id = "a" } = {}) =>
  world.toWorker({
    type: "MINDBRIDGE_STORE_CHAT",
    chat: world.chatFor(platform, id),
    generation: 0
  }, sender)

test("a capture is saved only for the conversation open in the sender's tab", async () => {

  const world = createWorld()
  const from = world.captureSender

  // another chat, another site's chat, an ID that only looks similar
  for (const [sender, chat] of [
    [from("https://chatgpt.com/c/b"), {}],
    [from("https://claude.ai/chat/a"), { platform: "chatgpt" }],
    [from("https://chatgpt.com/c/a"), { platform: "claude" }],
    [from("https://chatgpt.com/c/aa"), {}],
    [from("https://chatgpt.com/?q=/c/a"), {}],
    [from("https://chatgpt.com/c/a"), { platform: "constructor" }]
  ]) assert.equal((await store(world, sender, chat)).ok, false)

  assert.deepEqual(world.keys(), [])

  assert.equal((await store(world, from("https://chatgpt.com/c/a"))).ok, true)
  assert.deepEqual(world.keys(), ["chatgpt:a"])

})

test("unknown sites, frames, other extensions and http are ignored", async () => {

  const world = createWorld()
  const good = world.captureSender("https://chatgpt.com/c/a")

  for (const sender of [
    world.captureSender("https://evil.example/c/a"),
    world.captureSender("https://chatgpt.com.evil.example/c/a"),
    world.captureSender("https://sub.chatgpt.com/c/a"),
    world.captureSender("https://chatgpt.com:8443/c/a"),
    world.captureSender("http://chatgpt.com/c/a"),
    { ...good, frameId: 3 },
    { ...good, id: "another-extension" },
    { ...good, tab: undefined },
    { ...good, url: undefined },
    {}
  ]) assert.equal(await store(world, sender), undefined)

  assert.deepEqual(world.keys(), [])

})

test("an in-page switch: the tab's current URL counts, not the loaded one", async () => {

  const world = createWorld()

  const sender = world.captureSender("https://chatgpt.com/c/new", "https://chatgpt.com/c/old")

  assert.equal((await store(world, sender, { id: "new" })).ok, true)
  assert.equal((await store(world, sender, { id: "old" })).ok, false)
  assert.deepEqual(world.keys(), ["chatgpt:new"])

})

test("popup actions are refused from sites, other extensions and look-alike URLs", async () => {

  const world = createWorld()

  await store(world, world.captureSender("https://chatgpt.com/c/a"))

  const senders = [
    world.captureSender("https://chatgpt.com/c/a"),
    { id: "another-extension", url: "chrome-extension://mindbridge-test/src/ui/popup.html" },
    { id: "mindbridge-test", url: "https://evil.example/chrome-extension://mindbridge-test/src/ui/popup.html" },
    { id: "mindbridge-test", url: "chrome-extension://mindbridge-test.evil/src/ui/popup.html" },
    { id: "mindbridge-test" },
    {}
  ]

  for (const sender of senders)
    for (const type of ["MINDBRIDGE_CLEAR", "MINDBRIDGE_DELETE_CHAT", "MINDBRIDGE_IMPORT", "MINDBRIDGE_MIGRATE", "MINDBRIDGE_INJECT_TAB"])
      assert.equal(await world.toWorker({
        type, platform: "chatgpt", conversationId: "a", tabId: 1, chats: [world.chatFor("chatgpt", "x")]
      }, sender), undefined, type)

  assert.deepEqual(world.keys(), ["chatgpt:a"])

})

test("the popup can't use capture messages; inherited names aren't handlers", async () => {

  const world = createWorld()

  for (const type of ["MINDBRIDGE_STORE_CHAT", "MINDBRIDGE_RESTORE_CHAT", "constructor", "toString", "__proto__", undefined, null, 5])
    assert.equal(await world.toWorker({ type, chat: world.chatFor("chatgpt", "a"), generation: 0 }), undefined)

  assert.equal(await world.toWorker(null), undefined)

})

test("content script: only MindBridge's own pages can ask for a sync", async () => {

  const world = createWorld()
  const tab = world.openTab({ path: "/c/a" })
  await settle()

  for (const sender of [
    { id: "another-extension", url: "chrome-extension://another-extension/x.html" },
    { id: "mindbridge-test", url: "https://chatgpt.com/c/a" },
    { id: "mindbridge-test" },
    {}
  ]) assert.equal(await tab.message({ type: "MINDBRIDGE_SYNC" }, sender), undefined)

  assert.equal(tab.page.requests.length, 0)

  assert.deepEqual(
    JSON.parse(JSON.stringify(await tab.message({ type: "MINDBRIDGE_SYNC" }))),
    { synced: true, deleted: false, partial: false, title: "Chat a", messages: 1 }
  )

})

/* ---------- what a site's tab can learn ---------- */

test("a tab can ask about its own conversation only", async () => {

  const world = createWorld({ mindbridge_deleted: { "chatgpt:a": 1, "chatgpt:b": 1 } })

  const ask = (id, url) =>
    world.toWorker({ type: "MINDBRIDGE_IS_DELETED", platform: "chatgpt", conversationId: id }, world.captureSender(url))

  assert.equal((await ask("a", "https://chatgpt.com/c/a")).result, true)
  assert.equal((await ask("c", "https://chatgpt.com/c/c")).result, false)
  assert.equal((await ask("b", "https://chatgpt.com/c/a")).ok, false)

})

test("messages to tabs carry no chats, titles or IDs", async () => {

  const world = createWorld()
  world.openTab({ path: "/c/a" })

  await store(world, world.captureSender("https://chatgpt.com/c/a"))
  await world.popup({ type: "MINDBRIDGE_DELETE_CHAT", platform: "chatgpt", conversationId: "a" })
  await world.popup({ type: "MINDBRIDGE_IMPORT", chats: [world.chatFor("chatgpt", "b")] })
  await world.popup({ type: "MINDBRIDGE_CLEAR" })
  await settle()

  assert.ok(world.sentToTabs.length)
  world.sentToTabs.forEach(message =>
    assert.deepEqual(JSON.parse(JSON.stringify(message)), { type: "MINDBRIDGE_MEMORY_CHANGED" }))

})
