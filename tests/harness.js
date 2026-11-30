/* =========================================
Test harness (Node, no dependencies)

Loads the REAL extension scripts into vm
sandboxes with a mocked chrome API:
- one service worker (+ storage.js)
- tabs running schema.js, generation.js,
  consent.js and content-script.js, with a
  fake page script answering sync requests

One shared chrome.storage.local fires
onChanged to every tab, like Chrome does.
This is a model of Chrome, not Chrome:
it proves the logic, not browser behavior.
========================================= */

const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const ROOT = path.join(__dirname, "..")

const read = (rel) =>
  fs.readFileSync(path.join(ROOT, rel), "utf8")

const run = (rel, sandbox) =>
  vm.runInContext(read(rel), sandbox, { filename: rel })

// let promise chains, timers and storage events run
const settle = async (rounds = 6) => {
  for (let i = 0; i < rounds; i++)
    await new Promise(resolve => setTimeout(resolve, 0))
}

const quiet = process.env.DEBUG ? console : { log() {}, warn() {}, error() {} }

const timers = { setTimeout, clearTimeout }

const createWorld = (initialStore = {}) => {

  const store = structuredClone(initialStore)

  const changeListeners = []

  const local = {

    async get(keys) {
      const list =
        keys == null ? Object.keys(store)
        : Array.isArray(keys) ? keys
        : [keys]
      const out = {}
      list.forEach(k => {
        if (k in store) out[k] = structuredClone(store[k])
      })
      return out
    },

    async set(values) {
      const changes = {}
      Object.entries(values).forEach(([k, v]) => {
        changes[k] = { oldValue: store[k], newValue: structuredClone(v) }
        store[k] = structuredClone(v)
      })
      // Chrome delivers onChanged asynchronously
      setTimeout(() =>
        changeListeners.forEach(fn => fn(structuredClone(changes), "local"))
      )
    }

  }

  /* ---------- service worker ---------- */

  let swOnMessage = null

  const sw = {
    ...timers,
    console: quiet,
    crypto: globalThis.crypto,
    structuredClone,
    URL,
    chrome: {
      storage: { local },
      runtime: {
        onInstalled: { addListener() {} },
        onMessage: { addListener(fn) { swOnMessage = fn } },
        getManifest: () => ({ content_scripts: [] })
      },
      tabs: { query: async () => [] },
      scripting: { executeScript: async () => [] }
    }
  }

  sw.globalThis = sw
  sw.window = sw
  vm.createContext(sw)
  sw.importScripts = () => run("src/memory/storage.js", sw)
  run("src/background/service-worker.js", sw)

  // sender: {} = popup; { tab, url } = content script
  const toWorker = (message, sender = {}) =>
    new Promise(resolve => {
      const handled = swOnMessage(structuredClone(message), sender, resolve)
      if (!handled) resolve(undefined)
    })

  const popup = async (message) => {
    const response = await toWorker(message)
    if (!response?.ok) throw new Error(response?.error || "no response")
    return response.result
  }

  /* ---------- tabs ---------- */

  const chatFor = (platform, conversationId, text = "hi") => ({
    platform,
    conversationId,
    title: `Chat ${conversationId}`,
    messages: [{ role: "user", content: text }]
  })

  // shadow: optional stand-in for window.MindBridgeShadow (P3 tap)
  const openTab = ({ platform = "chatgpt", path: pathname, shadow }) => {

    const origin =
      platform === "claude" ? "https://claude.ai" : "https://chatgpt.com"

    const clock = { perf: 1000 }

    const location = { pathname, origin, href: origin + pathname }

    const windowListeners = []

    const navListeners = []

    const shown = []        // consent prompts shown
    const view = {
      visible: null,        // the visible prompt's handlers
      log: [],
      show(prompt) {
        view.visible = prompt
        shown.push({ path: location.pathname, message: prompt.message })
        view.log.push("show")
      },
      hide() { view.visible = null; view.log.push("hide") },
      busy(text) { view.log.push(`busy:${text}`) },
      error(text) { view.log.push(`error:${text}`) },
      done(text) { view.visible = null; view.log.push(`done:${text}`) }
    }

    // fake page script: answers sync requests with the open chat
    // what the worker sees as sender.url (null = the real URL)
    let senderUrl = null

    const page = {
      syncRequests: 0,
      autoReply: true,
      // ids of conversations the "site" can load
      text: {}
    }

    const tab = {
      ...timers,
      console: quiet,
      crypto: globalThis.crypto,
      structuredClone,
      URL,
      location,
      performance: { now: () => clock.perf },
      navigation: {
        addEventListener(type, fn) {
          if (type === "currententrychange") navListeners.push(fn)
        }
      },
      addEventListener(type, fn) {
        if (type === "message") windowListeners.push(fn)
      },
      removeEventListener() {},
      postMessage(data) {
        // the page script hears the content script's requests
        if (data?.type === "MINDBRIDGE_SYNC_REQUEST") {
          page.syncRequests++
          if (page.autoReply) {
            const startedAt = clock.perf
            const id = currentId()
            setTimeout(() =>
              deliver({
                type: "MINDBRIDGE_SYNC_RESULT",
                payload: id ? chatFor(platform, id, page.text[id]) : null,
                startedAt
              })
            )
          }
        }
      },
      chrome: {
        storage: {
          local,
          onChanged: { addListener(fn) { changeListeners.push(fn) } }
        },
        runtime: {
          id: "mindbridge-test",
          sendMessage: (message) =>
            toWorker(message, { tab: { id: 1 }, url: senderUrl || location.href }),
          onMessage: { addListener() {} }
        }
      }
    }

    tab.window = tab
    tab.globalThis = tab
    vm.createContext(tab)

    // inside the sandbox, `window` is the context's global proxy
    const self = vm.runInContext("globalThis", tab)

    const deliver = (data) =>
      windowListeners.forEach(fn => fn({ source: self, data }))

    const currentId = () =>
      location.pathname.match(platform === "claude" ? /\/chat\/([^/]+)/ : /\/c\/([\w-]+)/)?.[1] || null

    run("src/memory/schema.js", tab)
    run("src/content/generation.js", tab)
    run("src/content/consent.js", tab)
    tab.MindBridgeConsent.createOverlay = () => view
    if (shadow) tab.MindBridgeShadow = shadow
    run("src/content/content-script.js", tab)

    return {

      clock,
      view,
      shown,
      page,

      tick(ms = 1) { clock.perf += ms },

      // SPA navigation to another path
      navigate(to) {
        location.pathname = to
        location.href = origin + to
        navListeners.forEach(fn => fn())
      },

      // path change WITHOUT a navigation event (no Navigation API)
      setPathSilently(to) {
        location.pathname = to
        location.href = origin + to
      },

      setSenderUrl(url) { senderUrl = url },

      // the site's own fetch of a conversation, intercepted by the
      // page script; startedAt = when the request began
      fetched(conversationId, { startedAt = clock.perf, text } = {}) {
        deliver({
          type: "MINDBRIDGE_SAVE_CHAT",
          payload: chatFor(platform, conversationId, text),
          startedAt
        })
      },

      async clickRestore(trusted = true) {
        await view.visible.onRestore(trusted)
      },

      async clickKeep(trusted = true) {
        await view.visible.onKeep(trusted)
      }

    }

  }

  const keys = () =>
    (store.mindbridge_chats || [])
      .map(c => `${c.platform}:${c.conversationId}`)
      .sort()

  return {
    store,
    toWorker,
    popup,
    openTab,
    keys,
    chatFor,
    tombstones: () => Object.keys(store.mindbridge_deleted || {}).sort()
  }

}

module.exports = { createWorld, settle, read, ROOT }
