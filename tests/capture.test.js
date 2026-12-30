/* =========================================
Capture boundary: MindBridge reads the open
conversation itself, from the isolated
world. Page scripts can't hand it data, and
it can only make the listed read-only
requests.

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { createWorld, settle, read } = require("./harness")

const ORG = "00000000-0000-4000-8000-000000000000"

const openTab = async (options = {}) => {
  const world = createWorld()
  const tab = world.openTab({ path: "/c/a", ...options })
  await settle()
  return { world, tab }
}

test("manifest: no script runs in the page's own world", () => {

  for (const script of JSON.parse(read("manifest.json")).content_scripts)
    assert.equal(script.world, undefined)

  // nor injected there by the worker
  assert.doesNotMatch(read("src/background/service-worker.js").replace(/\/\*[\s\S]*?\*\//g, ""), /\bworld\b/)

})

test("forged window messages save nothing and trigger nothing", async () => {

  const { world, tab } = await openTab()

  const forged = world.chatFor("chatgpt", "a", "forged")

  for (const type of ["MINDBRIDGE_SAVE_CHAT", "MINDBRIDGE_SYNC_RESULT", "MINDBRIDGE_STORE_CHAT", "MINDBRIDGE_SYNC_REQUEST", "MINDBRIDGE_CLEAR"])
    tab.pageMessage({ type, payload: forged, chat: forged, startedAt: 1 })

  await settle()

  assert.deepEqual(world.keys(), [])
  assert.equal(tab.page.requests.length, 0)

})

test("no capture script listens to or sends window messages", () => {

  for (const file of JSON.parse(read("manifest.json")).content_scripts.flatMap(s => s.js))
    assert.doesNotMatch(read(file), /postMessage|addEventListener\(\s*["']message["']/, file)

})

test("reads the open chat after page load", async () => {

  const { world, tab } = await openTab()

  tab.load()
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:a"])

})

test("reads the new chat after an SPA switch", async () => {

  const { world, tab } = await openTab({ path: "/" })

  tab.load()
  await settle()
  assert.equal(tab.page.requests.length, 0, "no conversation open: no request")

  tab.navigate("/c/b")
  await settle()

  assert.deepEqual(world.keys(), ["chatgpt:b"])

})

test("ChatGPT: only the session and the open chat are requested, GET, same origin", async () => {

  const { tab } = await openTab()

  tab.load()
  await settle()

  assert.deepEqual(tab.page.requests.map(r => r.url), [
    "https://chatgpt.com/api/auth/session",
    "https://chatgpt.com/backend-api/conversation/a"
  ])

  for (const { init } of tab.page.requests) {
    assert.equal(init.method, "GET")
    assert.equal(init.redirect, "error")
    assert.equal(init.credentials, "same-origin")
    assert.equal(init.body, undefined)
  }

})

test("Claude: only the open chat is requested", async () => {

  const { world, tab } = await openTab({ platform: "claude", path: "/chat/x-1" })

  tab.load()
  await settle()

  assert.deepEqual(tab.page.requests.map(r => r.url), [
    `https://claude.ai/api/organizations/${ORG}/chat_conversations/x-1?tree=True&rendering_mode=messages&render_all_tools=true`
  ])
  assert.deepEqual(world.keys(), ["claude:x-1"])

})

test("a request outside the adapter's list is refused before it is sent", async () => {

  for (const path of ["/backend-api/me", "/backend-api/conversation/a/share", "/backend-api/conversation/../me", "//evil.example/api/auth/session", "/api/auth/session?x=1"]) {

    const sent = []
    let saved = 0

    const window = {}

    vm.runInNewContext(read("src/content/capture.js"), {
      window, console: { log() {} }, performance, location: { origin: "https://chatgpt.com", pathname: "/c/a" },
      fetch: async (url) => { sent.push(url); return { ok: true, json: async () => ({}) } }
    })

    const adapters = { console: { log() {} }, location: { hostname: "chatgpt.com", pathname: "/c/a" } }
    adapters.window = adapters
    vm.createContext(adapters)
    vm.runInContext(read("src/adapters/registry.js") + read("src/adapters/chatgptAdapter.js"), adapters)

    const adapter = { ...adapters.MindBridgeAdapters.getActive(), currentRequest: async () => ({ path, headers: {} }) }
    const capture = window.MindBridgeCapture.create({ adapter, isAlive: () => true, begin: () => 0, save: () => { saved++ } })

    await capture.sync()

    assert.deepEqual(sent, [], path)
    assert.equal(saved, 0)

  }

})

test("Claude: an organization cookie that isn't a UUID never reaches a URL", () => {

  for (const org of ["../../evil", "..%2F..%2Fx", "a".repeat(36), ""]) {

    const sandbox = {
      console: { log() {} },
      location: { hostname: "claude.ai", pathname: "/chat/x-1" },
      document: { cookie: `lastActiveOrg=${org}`, documentElement: { textContent: "" } }
    }
    sandbox.window = sandbox
    vm.createContext(sandbox)
    vm.runInContext(read("src/adapters/registry.js") + read("src/adapters/claudeAdapter.js"), sandbox)

    const adapter = sandbox.MindBridgeAdapters.getActive()
    const request = adapter.currentRequest()

    // refused by the adapter, or by the request list
    assert.ok(!request || !adapter.allowedRequests.some(p => p.test(request.path)), org)

  }

})

test("the access token never reaches the worker or storage", async () => {

  const { world, tab } = await openTab()

  tab.load()
  await settle()

  assert.equal(tab.page.requests[1].init.headers.Authorization, "Bearer synthetic-token")
  assert.doesNotMatch(JSON.stringify(world.store), /synthetic-token/)

})

test("live files make network requests in one place only", () => {

  const manifest = JSON.parse(read("manifest.json"))

  const files = [
    manifest.background.service_worker,
    "src/memory/storage.js",
    "src/ui/popup.js",
    ...manifest.content_scripts.flatMap(s => s.js)
  ]

  for (const file of files) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
    const count = (code.match(/\bfetch\s*\(/g) || []).length
    assert.equal(count, file === "src/content/capture.js" ? 1 : 0, file)
    assert.doesNotMatch(code, /XMLHttpRequest|WebSocket|EventSource|sendBeacon|\beval\s*\(|new Function|\bimport\s*\(/, file)
  }

})

test("content scripts never touch extension storage", () => {

  for (const file of JSON.parse(read("manifest.json")).content_scripts.flatMap(s => s.js))
    assert.doesNotMatch(read(file).replace(/\/\*[\s\S]*?\*\//g, ""), /chrome\s*\.\s*storage/, file)

})

test("the worker locks storage to trusted contexts as it starts", () => {

  assert.deepEqual(createWorld().accessLevels, ["TRUSTED_CONTEXTS"])

  // the lock needs this Chrome version
  assert.ok(Number(JSON.parse(read("manifest.json")).minimum_chrome_version) >= 102)

})

test("extension pages: own scripts only, no network", () => {

  const policy = JSON.parse(read("manifest.json")).content_security_policy.extension_pages

  assert.match(policy, /default-src 'none'/)
  assert.match(policy, /script-src 'self'(;|$)/)
  assert.match(policy, /connect-src 'none'/)
  assert.doesNotMatch(policy, /unsafe|https?:|\*/)

})
