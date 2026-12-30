/* =========================================
Storage + service worker policy tests
(messages sent straight to the worker)

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { createWorld } = require("./harness")

const setup = (initial) => {

  const world = createWorld(initial)

  const generation = () => world.store.mindbridge_generation ?? 0

  const capture = async (id, gen = generation()) => {
    const response = await world.toWorker({
      type: "MINDBRIDGE_STORE_CHAT",
      chat: world.chatFor("chatgpt", id),
      generation: gen
    }, world.captureSender(`https://chatgpt.com/c/${id}`))
    assert.ok(response.ok, response.error)
    return response.result
  }

  const remove = (id) =>
    world.popup({ type: "MINDBRIDGE_DELETE_CHAT", platform: "chatgpt", conversationId: id })

  const importChats = (ids, options = {}) =>
    world.popup({ type: "MINDBRIDGE_IMPORT", chats: ids.map(id => typeof id === "string" ? world.chatFor("chatgpt", id) : id), ...options })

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
  assert.equal(await restore(undefined), undefined)
  assert.equal((await restore(t.world.captureSender("https://chatgpt.com/c/b"))).ok, false)
  assert.equal((await restore(t.world.captureSender("https://claude.ai/chat/a"))).ok, false)
  assert.equal((await restore(t.world.captureSender("https://chatgpt.com/c/aa"))).ok, false)
  assert.deepEqual(t.world.tombstones(), ["chatgpt:a", "chatgpt:b"])

  const ok = await restore(t.world.captureSender("https://chatgpt.com/c/a"))

  assert.equal(ok.ok, true)
  assert.equal(ok.result.restored, true)
  assert.deepEqual(t.world.tombstones(), ["chatgpt:b"])
  assert.equal((await t.capture("a")).saved, true)

})

/* ========== Import ========== */

// a chat with a set time and length
const version = (id, timestamp, texts, title = `Chat ${id}`) => ({
  schemaVersion: "1.0", platform: "chatgpt", conversationId: id, title, timestamp,
  messages: texts.map(content => ({ role: "user", content }))
})

test("import merges by default: other chats stay", async () => {

  const t = setup()

  await t.capture("a")

  const result = await t.importChats(["b", "c"])

  assert.equal(result.added, 2)
  assert.deepEqual(t.ids(), ["a", "b", "c"])

})

test("importing the same file twice changes nothing and makes no duplicates", async () => {

  const t = setup()
  const file = [version("a", 5, ["x"]), version("b", 5, ["y"]), version("a", 5, ["x"])]

  assert.equal((await t.importChats(file)).added, 2)

  const before = structuredClone(t.world.store)
  const again = await t.importChats(file)

  assert.deepEqual([again.added, again.updated, again.same], [0, 0, 2])
  assert.deepEqual(t.world.store, before)

})

test("merge: a newer copy updates; an older or shorter one never overwrites", async () => {

  const t = setup({ mindbridge_chats: [version("a", 10, ["1", "2"])] })

  const messages = () => t.world.store.mindbridge_chats[0].messages.length

  assert.equal((await t.importChats([version("a", 5, ["1", "2", "3"])])).kept, 1)
  assert.equal((await t.importChats([version("a", 20, ["1"])])).kept, 1)
  assert.equal(messages(), 2)

  assert.equal((await t.importChats([version("a", 20, ["1", "2", "3"])])).updated, 1)
  assert.equal(messages(), 3)
  assert.deepEqual(t.ids(), ["a"])

})

test("a deleted chat is imported only when the user confirmed that chat", async () => {

  for (const mode of ["merge", "replace"]) {

    const t = setup()

    await t.capture("a")
    await t.capture("b")
    await t.remove("a")
    await t.remove("b")

    const first = await t.importChats(["a", "b", "c"], { mode })

    assert.equal(first.stillDeleted, 2)
    assert.deepEqual(t.ids(), ["c"])
    assert.deepEqual(t.world.tombstones(), ["chatgpt:a", "chatgpt:b"])

    const second = await t.importChats(["a", "b", "c"], { mode, restore: ["chatgpt:a"] })

    assert.equal(second.restored, 1)
    assert.deepEqual(t.ids(), ["a", "c"])
    assert.deepEqual(t.world.tombstones(), ["chatgpt:b"])
    assert.equal((await t.capture("a")).saved, true)
    assert.equal((await t.capture("b")).deleted, true)

  }

})

test("replace: memory becomes the file; unrelated tombstones stay; in-flight captures drop", async () => {

  const t = setup()

  await t.capture("x")
  await t.remove("x")
  await t.capture("old")

  const startedIn = t.generation()

  const result = await t.importChats(["a"], { mode: "replace" })

  assert.equal(result.removed, 1)
  assert.deepEqual(t.ids(), ["a"])
  assert.deepEqual(t.world.tombstones(), ["chatgpt:x"])
  assert.equal((await t.capture("z", startedIn)).saved, false)
  assert.equal((await t.capture("old")).saved, true)

})

test("replace never leaves memory empty; bad options change nothing", async () => {

  const t = setup()

  await t.capture("a")
  await t.capture("b")
  await t.remove("b")

  const before = structuredClone(t.world.store)

  await assert.rejects(t.importChats(["b"], { mode: "replace" }))
  await assert.rejects(t.importChats(["c"], { mode: "wipe" }))
  await assert.rejects(t.importChats(["c"], { restore: "chatgpt:b" }))
  await assert.rejects(t.importChats(["c"], { restore: [5] }))

  assert.deepEqual(t.world.store, before)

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
    assert.equal(await t.world.toWorker({ type, platform: "chatgpt", conversationId: "a", chats: [] }, t.world.captureSender("https://chatgpt.com/c/a")), undefined)

  assert.deepEqual(t.ids(), ["a"])

})
