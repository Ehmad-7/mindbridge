/* =========================================
Content script: restore consent + race
safety, end to end through the real
content-script.js, consent.js,
capture.js, service worker and storage
(mocked chrome; see harness.js)

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { createWorld, settle } = require("./harness")

// a world where chatgpt:a was captured, then individually deleted
const deletedA = async () => {

  const world = createWorld()

  const tab = world.openTab({ path: "/c/a" })

  await settle()

  tab.fetched("a")
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:a"])

  await world.popup({ type: "MINDBRIDGE_DELETE_CHAT", platform: "chatgpt", conversationId: "a" })
  await settle()

  return { world, tab }

}

const MESSAGE =
  "You previously deleted this conversation from MindBridge. Would you like to sync it again?"

/* ========== capture basics ========== */

test("a normal conversation is captured from the site's fetch", async () => {

  const world = createWorld()
  const tab = world.openTab({ path: "/c/a" })
  await settle()

  tab.fetched("a")
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:a"])
  assert.equal(tab.shown.length, 0)

})

test("a fetch for a conversation that isn't open is ignored", async () => {

  const world = createWorld()
  const tab = world.openTab({ path: "/c/a" })
  await settle()

  tab.fetched("other")
  await settle()

  assert.deepEqual(world.keys(), [])
  assert.equal(tab.page.reads, 0)

})

/* ========== Individual Delete + consent ========== */

test("revisiting a deleted chat blocks capture and prompts once per visit", async () => {

  const { world, tab } = await deletedA()

  tab.fetched("a", { text: "new reply" })
  await settle()

  assert.deepEqual(world.keys(), [])
  assert.equal(tab.shown.length, 1)
  assert.equal(tab.shown[0].message, MESSAGE)
  assert.deepEqual(world.tombstones(), ["chatgpt:a"])

})

test("repeated fetches and syncs do not duplicate the prompt", async () => {

  const { world, tab } = await deletedA()

  for (let i = 0; i < 5; i++) tab.fetched("a")
  await settle()

  tab.fetched("a")
  await settle()

  assert.equal(tab.shown.length, 1)
  assert.deepEqual(world.keys(), [])

})

test("Keep Deleted leaves the tombstone and blocks capture; no nag this visit", async () => {

  const { world, tab } = await deletedA()

  tab.fetched("a")
  await settle()

  await tab.clickKeep()
  await settle()

  assert.equal(tab.view.visible, null)
  assert.deepEqual(world.tombstones(), ["chatgpt:a"])

  tab.fetched("a")
  tab.fetched("a")
  await settle()

  assert.equal(tab.shown.length, 1, "not shown again this visit")
  assert.deepEqual(world.keys(), [])

})

test("after Keep Deleted, a real revisit (navigate away and back) prompts again", async () => {

  const { tab } = await deletedA()

  tab.fetched("a")
  await settle()
  await tab.clickKeep()

  tab.navigate("/c/b")
  tab.navigate("/c/a")

  tab.fetched("a")
  await settle()

  assert.equal(tab.shown.length, 2)

})

test("Restore & Sync needs a trusted click; untrusted clicks do nothing", async () => {

  const { world, tab } = await deletedA()

  tab.fetched("a")
  await settle()

  const { reads } = tab.page

  await tab.clickRestore(false)
  await tab.clickKeep(false)
  await settle()

  assert.deepEqual(world.tombstones(), ["chatgpt:a"])
  assert.notEqual(tab.view.visible, null)
  assert.equal(tab.page.reads, reads)

})

test("Restore & Sync lifts the tombstone and syncs the open chat", async () => {

  const { world, tab } = await deletedA()

  tab.page.text.a = "synced after restore"

  tab.fetched("a")
  await settle()

  assert.deepEqual(world.tombstones(), ["chatgpt:a"])

  const { reads } = tab.page

  await tab.clickRestore()
  await settle()

  assert.deepEqual(world.tombstones(), [])
  assert.equal(tab.page.reads, reads + 1)
  assert.deepEqual(world.keys(), ["chatgpt:a"])
  assert.equal(world.store.mindbridge_chats[0].messages[0].content, "synced after restore")
  assert.ok(tab.view.log.some(entry => entry.startsWith("done:")))

  // later updates capture normally, with no prompt
  tab.fetched("a", { text: "later update" })
  await settle()

  assert.equal(world.store.mindbridge_chats[0].messages[0].content, "later update")
  assert.equal(tab.shown.length, 1)

})

test("navigating away while the prompt is open withdraws it; old chat can't be restored", async () => {

  const { world, tab } = await deletedA()

  tab.fetched("a")
  await settle()

  const stale = tab.view.visible

  tab.navigate("/c/b")

  assert.equal(tab.view.visible, null, "prompt withdrawn on navigation")

  // a click that still reaches the old prompt's handler
  await stale.onRestore(true)
  await settle()

  // the chat navigated to is captured; the deleted one isn't
  assert.deepEqual(world.tombstones(), ["chatgpt:a"])
  assert.deepEqual(world.keys(), ["chatgpt:b"])

})

test("navigation without an event (no Navigation API) still can't restore the old chat", async () => {

  const { world, tab } = await deletedA()

  tab.fetched("a")
  await settle()

  const stale = tab.view.visible

  const { reads } = tab.page

  // path changes but no currententrychange fires
  tab.setPathSilently("/c/b")

  await stale.onRestore(true)
  await settle()

  assert.deepEqual(world.tombstones(), ["chatgpt:a"])
  assert.equal(tab.view.visible, null)
  assert.equal(tab.page.reads, reads)

})

test("switching to another deleted chat re-targets the prompt", async () => {

  const { world, tab } = await deletedA()

  // also capture and delete b
  tab.navigate("/c/b")
  tab.fetched("b")
  await settle()
  await world.popup({ type: "MINDBRIDGE_DELETE_CHAT", platform: "chatgpt", conversationId: "b" })

  tab.navigate("/c/a")
  tab.fetched("a")
  await settle()

  tab.navigate("/c/b")
  tab.fetched("b")
  await settle()

  assert.equal(tab.shown.length, 2)
  assert.deepEqual(tab.shown.map(s => s.path), ["/c/a", "/c/b"])

  await tab.clickRestore()
  await settle()

  // only b restored
  assert.deepEqual(world.tombstones(), ["chatgpt:a"])
  assert.deepEqual(world.keys(), ["chatgpt:b"])

})

test("a restore the worker refuses keeps the tombstone and shows an error", async () => {

  const { world, tab } = await deletedA()

  tab.fetched("a")
  await settle()

  const { reads } = tab.page

  // the worker sees a different conversation open in the tab
  tab.setSenderUrl("https://chatgpt.com/c/b")

  await tab.clickRestore()
  await settle()

  assert.deepEqual(world.tombstones(), ["chatgpt:a"])
  assert.equal(tab.page.reads, reads)
  assert.ok(tab.view.log.includes("error:Couldn't restore. Try again."))
  assert.notEqual(tab.view.visible, null, "prompt stays so the user can retry")

})

/* ========== Clear Memory ========== */

test("Clear withdraws an open prompt and the chat then captures normally", async () => {

  const { world, tab } = await deletedA()

  tab.fetched("a")
  await settle()
  assert.notEqual(tab.view.visible, null)

  await world.popup({ type: "MINDBRIDGE_CLEAR" })
  await settle()

  assert.equal(tab.view.visible, null)
  assert.deepEqual(world.tombstones(), [])

  tab.fetched("a")
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:a"])
  assert.equal(tab.shown.length, 1, "Clear never triggers a consent prompt")

})

test("a site fetch in flight across Clear does not repopulate memory", async () => {

  const world = createWorld()
  const tab = world.openTab({ path: "/c/a" })
  await settle()

  tab.fetched("a")
  await settle()

  // request starts...
  tab.tick(5)
  const release = tab.hold()
  tab.fetched("a", { text: "late" })
  await settle()

  // ...user clears while it is in flight...
  tab.tick(5)
  await world.popup({ type: "MINDBRIDGE_CLEAR" })
  await settle()
  tab.tick(5)

  // ...and the response lands afterwards
  release()
  await settle()

  assert.equal(tab.page.reads, 2)
  assert.deepEqual(world.keys(), [])

  // the next capture (started after Clear) is saved
  tab.tick(5)
  tab.fetched("a")
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:a"])

})

test("a capture from a tab that hasn't heard of the Clear yet is dropped (safe side)", async () => {

  const world = createWorld()
  const tab = world.openTab({ path: "/c/a" })
  await settle()

  tab.tick(5)
  const release = tab.hold()
  tab.fetched("a")
  await settle()

  // Clear completes in the worker; the response lands before the
  // tab can hear of it
  await world.popup({ type: "MINDBRIDGE_CLEAR" })
  release()
  await settle()

  assert.equal(tab.page.reads, 1)
  assert.deepEqual(world.keys(), [])

})

test("other tabs: Clear in one place lets a deleted chat capture in another tab", async () => {

  const world = createWorld()

  const one = world.openTab({ path: "/c/a" })
  const two = world.openTab({ path: "/c/b" })
  await settle()

  one.fetched("a")
  two.fetched("b")
  await settle()

  await world.popup({ type: "MINDBRIDGE_DELETE_CHAT", platform: "chatgpt", conversationId: "b" })
  await world.popup({ type: "MINDBRIDGE_CLEAR" })
  await settle()

  one.tick(); two.tick()
  one.fetched("a")
  two.fetched("b")
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:a", "chatgpt:b"])
  assert.equal(two.shown.length, 0)

})

/* ========== Import ========== */

test("a confirmed import of a deleted chat withdraws its prompt and capture resumes", async () => {

  const { world, tab } = await deletedA()

  tab.fetched("a")
  await settle()

  await world.popup({ type: "MINDBRIDGE_IMPORT", chats: [world.chatFor("chatgpt", "a", "imported")], restore: ["chatgpt:a"] })
  await settle()

  assert.equal(tab.view.visible, null)
  assert.deepEqual(world.tombstones(), [])

  tab.tick()
  tab.fetched("a", { text: "live" })
  await settle()

  assert.equal(world.store.mindbridge_chats[0].messages[0].content, "live")

})

/* ========== Claude ========== */

test("Claude: capture, delete, consent and restore use the claude key", async () => {

  const world = createWorld()
  const tab = world.openTab({ platform: "claude", path: "/chat/123e4567-e89b-12d3-a456-426614174000" })
  await settle()

  const id = "123e4567-e89b-12d3-a456-426614174000"

  tab.fetched(id)
  await settle()
  assert.deepEqual(world.keys(), [`claude:${id}`])

  await world.popup({ type: "MINDBRIDGE_DELETE_CHAT", platform: "claude", conversationId: id })

  tab.fetched(id)
  await settle()
  assert.equal(tab.shown.length, 1)

  await tab.clickRestore()
  await settle()

  assert.deepEqual(world.tombstones(), [])
  assert.deepEqual(world.keys(), [`claude:${id}`])

})
