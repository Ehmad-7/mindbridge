/* =========================================
Storage + service worker policy tests
(messages sent straight to the worker)

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { createWorld } = require("./harness")

const TAB = { tab: { id: 1 }, url: "https://chatgpt.com/c/a" }

const setup = (initial) => {

  const world = createWorld(initial)

  const generation = () => world.store.mindbridge_generation ?? 0

  const capture = async (id, gen = generation()) => {
    const response = await world.toWorker({
      type: "MINDBRIDGE_STORE_CHAT",
      chat: world.chatFor("chatgpt", id),
      generation: gen
    }, { tab: { id: 1 }, url: `https://chatgpt.com/c/${id}` })
    assert.ok(response.ok, response.error)
    return response.result
  }

  const remove = (id) =>
    world.popup({ type: "MINDBRIDGE_DELETE_CHAT", platform: "chatgpt", conversationId: id })

  const importChats = (ids) =>
    world.popup({ type: "MINDBRIDGE_IMPORT", chats: ids.map(id => world.chatFor("chatgpt", id)) })

  const ids = () => world.keys().map(k => k.split(":")[1])

  return { world, generation, capture, remove, importChats, ids, clear: () => world.popup({ type: "MINDBRIDGE_CLEAR" }) }

}

/* ========== Clear Memory ========== */

test("Clear Memory removes all chats AND all tombstones", async () => {

  const t = setup()

  await t.capture("a")
  await t.capture("b")
  await t.capture("c")
  await t.remove("c")

  assert.deepEqual(t.world.tombstones(), ["chatgpt:c"])

  const result = await t.clear()

  assert.equal(result.removed, 2)
  assert.deepEqual(t.ids(), [])
  assert.deepEqual(t.world.store.mindbridge_deleted, {})

})

test("after Clear, a previously individually deleted chat captures normally", async () => {

  const t = setup()

  await t.capture("a")
  await t.remove("a")
  assert.equal((await t.capture("a")).deleted, true)

  await t.clear()

  const result = await t.capture("a")

  assert.equal(result.saved, true)
  assert.deepEqual(t.ids(), ["a"])

})

test("after Clear, reopening and switching conversations capture normally", async () => {

  const t = setup()

  await t.capture("a")
  await t.capture("b")
  await t.clear()

  for (const id of ["a", "c", "b"])
    assert.equal((await t.capture(id)).saved, true)

  assert.deepEqual(t.ids(), ["a", "b", "c"])

})

test("Clear rejects a capture that started before it", async () => {

  const t = setup()

  await t.capture("a")

  const startedIn = t.generation()

  await t.clear()

  const result = await t.capture("a", startedIn)

  assert.equal(result.saved, false)
  assert.equal(result.stale, true)
  assert.deepEqual(t.ids(), [])

})

test("Clear rejects a pre-Clear capture queued right behind it", async () => {

  const t = setup()

  const startedIn = t.generation()

  const [, late] = await Promise.all([t.clear(), t.capture("x", startedIn)])

  assert.equal(late.saved, false)
  assert.deepEqual(t.ids(), [])

})

test("a capture with an unknown generation is rejected", async () => {

  const t = setup()

  assert.equal((await t.capture("a", null)).saved, false)
  assert.equal((await t.capture("a", "0")).saved, false)
  assert.deepEqual(t.ids(), [])

})

test("old timestamp-sharing tombstones are NOT lifted automatically", async () => {

  // left by a pre-fix Clear Memory (one shared timestamp)
  const t = setup({
    mindbridge_chats: [],
    mindbridge_deleted: { "chatgpt:a": 500, "chatgpt:b": 500, "chatgpt:d": 420 }
  })

  assert.equal((await t.capture("a")).deleted, true)
  assert.equal((await t.capture("d")).deleted, true)

  // ...but a Clear Memory lifts all of them
  await t.clear()
  assert.equal((await t.capture("a")).saved, true)

})

/* ========== Individual Delete ========== */

test("individual Delete blocks automatic capture", async () => {

  const t = setup()

  await t.capture("a")
  await t.capture("b")

  assert.equal((await t.remove("a")).removed, 1)

  const result = await t.capture("a")

  assert.equal(result.saved, false)
  assert.equal(result.deleted, true)
  assert.deepEqual(t.ids(), ["b"])

})

/* ========== Restore ========== */

test("restore lifts only that tombstone, only from a tab that has it open", async () => {

  const t = setup()

  await t.capture("a")
  await t.capture("b")
  await t.remove("a")
  await t.remove("b")

  const restore = (sender, conversationId = "a", platform = "chatgpt") =>
    t.world.toWorker({ type: "MINDBRIDGE_RESTORE_CHAT", platform, conversationId }, sender)

  // popup (no tab), wrong tab, wrong site, substring-only match: refused
  assert.equal((await restore({ url: "chrome-extension://x/src/ui/popup.html" })).ok, false)
  assert.equal((await restore({ tab: { id: 1 }, url: "https://chatgpt.com/c/b" })).ok, false)
  assert.equal((await restore({ tab: { id: 1 }, url: "https://claude.ai/chat/a" })).ok, false)
  assert.equal((await restore({ tab: { id: 1 }, url: "https://chatgpt.com/c/aa" })).ok, false)
  assert.deepEqual(t.world.tombstones(), ["chatgpt:a", "chatgpt:b"])

  const ok = await restore(TAB)

  assert.equal(ok.ok, true)
  assert.equal(ok.result.restored, true)
  assert.deepEqual(t.world.tombstones(), ["chatgpt:b"])
  assert.equal((await t.capture("a")).saved, true)

})

/* ========== Import ========== */

test("import explicitly restores a deleted conversation", async () => {

  const t = setup()

  await t.capture("a")
  await t.remove("a")

  const result = await t.importChats(["a", "b"])

  assert.equal(result.imported, 2)
  assert.deepEqual(t.ids(), ["a", "b"])
  assert.deepEqual(t.world.tombstones(), [])
  assert.equal((await t.capture("a")).saved, true)

})

test("import keeps unrelated tombstones and drops in-flight captures", async () => {

  const t = setup()

  await t.capture("x")
  await t.remove("x")

  const startedIn = t.generation()

  await t.importChats(["a"])

  assert.deepEqual(t.world.tombstones(), ["chatgpt:x"])
  assert.equal((await t.capture("z", startedIn)).saved, false)
  assert.equal((await t.capture("z")).saved, true)

})

test("invalid import leaves memory and tombstones untouched", async () => {

  const t = setup()

  await t.capture("a")
  await t.remove("a")

  const before = structuredClone(t.world.store)

  await assert.rejects(t.importChats([]))
  await assert.rejects(t.world.popup({ type: "MINDBRIDGE_IMPORT", chats: [{ platform: "chatgpt" }] }))

  assert.deepEqual(t.world.store, before)

})

test("content scripts cannot clear, delete or import", async () => {

  const t = setup()

  await t.capture("a")

  for (const type of ["MINDBRIDGE_CLEAR", "MINDBRIDGE_DELETE_CHAT", "MINDBRIDGE_IMPORT"])
    assert.equal(await t.world.toWorker({ type, platform: "chatgpt", conversationId: "a", chats: [] }, TAB), undefined)

  assert.deepEqual(t.ids(), ["a"])

})
