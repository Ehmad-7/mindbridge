/* =========================================
Test harness (Node, no dependencies)

Loads the REAL extension scripts into vm
sandboxes with a mocked chrome API:
- one service worker (+ storage.js)
- tabs running every script of the
  manifest's capture entry, against a fake
  site API (fetch) with synthetic chats

chrome.storage.local exists in the worker
only, as in Chrome once content scripts are
locked out of it.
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
const settle = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++)
    await new Promise(resolve => setTimeout(resolve, 0))
}

const quiet = process.env.DEBUG ? console : { log() {}, warn() {}, error() {} }

const timers = { setTimeout, clearTimeout }

const EXTENSION_ID = "mindbridge-test"

const extensionUrl = (path) => `chrome-extension://${EXTENSION_ID}/${path}`

const createWorld = (initialStore = {}, { granted: grantedOrigins = [] } = {}) => {

  const store = structuredClone(initialStore)

  const accessLevels = []

  const panelBehavior = []

  // Chrome's grants for optional sites, and what is registered
  const granted = new Set(grantedOrigins)

  const registered = []

  const permissionListeners = { added: [], removed: [] }

  const permissions = {
    contains: async ({ origins }) => origins.every(o => granted.has(o)),
    // world.answer: what the user picks in Chrome's prompt
    request: async ({ origins }) => {
      if (!answers.allow) return false
      origins.forEach(o => granted.add(o))
      permissionListeners.added.forEach(fn => fn({ origins }))
      return true
    },
    remove: async ({ origins }) => {
      origins.forEach(o => granted.delete(o))
      permissionListeners.removed.forEach(fn => fn({ origins }))
      return true
    },
    onAdded: { addListener(fn) { permissionListeners.added.push(fn) } },
    onRemoved: { addListener(fn) { permissionListeners.removed.push(fn) } }
  }

  const answers = { allow: true }

  let writeError = null

  const storageListeners = []

  const local = {

    async setAccessLevel({ accessLevel }) { accessLevels.push(accessLevel) },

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
      if (writeError) {
        const error = new Error(writeError)
        writeError = null
        throw error
      }
      Object.entries(values).forEach(([k, v]) => {
        store[k] = structuredClone(v)
      })
      const changes = Object.fromEntries(Object.keys(values).map(k => [k, {}]))
      storageListeners.forEach(fn => fn(changes, "local"))
    }

  }

  /* ---------- service worker ---------- */

  let swOnMessage = null

  const WORKER = { id: EXTENSION_ID, url: extensionUrl("src/background/service-worker.js") }

  const tabs = []         // open tabs, by id

  const sentToTabs = []   // every message the worker sent to a tab

  const sw = {
    ...timers,
    console: quiet,
    crypto: globalThis.crypto,
    structuredClone,
    URL,
    chrome: {
      storage: { local },
      runtime: {
        id: EXTENSION_ID,
        getURL: extensionUrl,
        onInstalled: { addListener() {} },
        onMessage: { addListener(fn) { swOnMessage = fn } },
        getManifest: () => ({ content_scripts: [] })
      },
      tabs: {
        query: async () => tabs.map((_, id) => ({ id })),
        sendMessage: async (id, message) => {
          sentToTabs.push(message)
          return tabs[id].message(message, WORKER)
        }
      },
      scripting: {
        executeScript: async () => [],
        getRegisteredContentScripts: async ({ ids }) => registered.filter(s => ids.includes(s.id)),
        registerContentScripts: async (scripts) => { registered.push(...structuredClone(scripts)) },
        unregisterContentScripts: async ({ ids }) => {
          ids.forEach(id => registered.splice(registered.findIndex(s => s.id === id), 1))
        }
      },
      permissions,
      sidePanel: { setPanelBehavior: async (behavior) => { panelBehavior.push({ ...behavior }) } }
    }
  }

  sw.globalThis = sw
  sw.window = sw
  vm.createContext(sw)
  sw.importScripts = (...files) =>
    files.forEach(file => run(file.replace("../", "src/"), sw))
  run("src/background/service-worker.js", sw)

  // what Chrome reports about each kind of sender
  const POPUP = { id: EXTENSION_ID, url: extensionUrl("src/ui/popup.html"), origin: extensionUrl("").slice(0, -1) }

  // loadedUrl: the page's URL when it was loaded. Chrome keeps
  // reporting it as sender.url after an in-page switch.
  const captureSender = (tabUrl, loadedUrl = tabUrl) => ({
    id: EXTENSION_ID, frameId: 0, tab: { id: 1, url: tabUrl }, url: loadedUrl, origin: new URL(loadedUrl).origin
  })

  const toWorker = (message, sender = POPUP) =>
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

    const location = { pathname, origin, hostname: new URL(origin).hostname, href: origin + pathname }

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

    const loadedUrl = location.href

    let onMessage = null

    // what the worker sees as the tab's URL (null = the real URL)
    let senderUrl = null

    // the fake site
    const page = {
      requests: [],         // every request MindBridge made
      reads: 0,             // ... of a conversation
      text: {},             // id -> text of its one message
      respond: null,        // (path) -> body, to override a response
      gate: null            // promise: responses wait for it
    }

    // hold() keeps responses in flight; returns release()
    const hold = () => {
      let release
      page.gate = new Promise(resolve => { release = resolve })
      return () => { page.gate = null; release() }
    }

    const siteResponse = (path) => {
      if (page.respond) return page.respond(path)
      if (path === "/api/auth/session") return { accessToken: "synthetic-token" }
      const id = path.split("?")[0].split("/").pop()
      const content = page.text[id] ?? "hi"
      return platform === "claude"
        ? { uuid: id, name: `Chat ${id}`, current_leaf_message_uuid: "m1",
            chat_messages: [{ uuid: "m1", sender: "human", content: [{ text: content }] }] }
        : { conversation_id: id, title: `Chat ${id}`, current_node: "n1",
            mapping: { n1: { parent: null, message: { author: { role: "user" }, content: { parts: [content] } } } } }
    }

    const siteFetch = async (url, init) => {
      page.requests.push({ url, init })
      const path = url.slice(origin.length)
      if (path !== "/api/auth/session") page.reads++
      const body = structuredClone(siteResponse(path))
      if (page.gate) await page.gate
      return { ok: true, status: 200, json: async () => body }
    }

    let onLoad = null

    let onResources = null

    const tab = {
      // short delays (debounces) run at once; long ones are timeouts
      setTimeout: (fn, ms = 0) => setTimeout(fn, ms > 5000 ? ms : 0),
      clearTimeout,
      console: quiet,
      crypto: globalThis.crypto,
      structuredClone,
      URL,
      location,
      fetch: siteFetch,
      document: {
        readyState: "loading",
        cookie: "lastActiveOrg=00000000-0000-4000-8000-000000000000",
        documentElement: { textContent: "" }
      },
      PerformanceObserver: class {
        constructor(fn) { onResources = fn }
        observe() {}
        disconnect() { onResources = null }
      },
      performance: { now: () => clock.perf },
      navigation: {
        addEventListener(type, fn) {
          if (type === "currententrychange") navListeners.push(fn)
        },
        removeEventListener() {}
      },
      addEventListener(type, fn) {
        if (type === "message") windowListeners.push(fn)
        if (type === "load") onLoad = fn
      },
      removeEventListener() {},
      chrome: {
        // no storage: content scripts must not need it
        runtime: {
          id: EXTENSION_ID,
          getURL: extensionUrl,
          sendMessage: (message) =>
            toWorker(message, captureSender(senderUrl || location.href, loadedUrl)),
          onMessage: { addListener(fn) { onMessage = fn } }
        }
      }
    }

    tab.window = tab
    tab.globalThis = tab
    vm.createContext(tab)

    // inside the sandbox, `window` is the context's global proxy
    const self = vm.runInContext("globalThis", tab)

    const [entry] =
      JSON.parse(read("manifest.json")).content_scripts

    // the manifest's own list, in its order
    for (const file of entry.js) {
      if (file.endsWith("content-script.js")) {
        tab.MindBridgeConsent.createOverlay = () => view
        if (shadow) tab.MindBridgeShadow = shadow
      }
      run(file, tab)
    }

    const api = {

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

      hold,

      replaceInsert(fn) { tab.MindBridgeInsert.insert = fn },

      // a message sent to the tab; undefined = ignored
      message: (message, sender = POPUP) =>
        new Promise(resolve => {
          if (!onMessage(structuredClone(message), sender, resolve)) resolve(undefined)
        }),

      // page load finished
      load() { onLoad?.() },

      // a window message, as any page script could send
      pageMessage(data) {
        windowListeners.forEach(fn => fn({ source: self, origin, data }))
      },

      // the site itself loaded a conversation: MindBridge sees a
      // resource timing entry and reads the open chat
      fetched(conversationId, { text } = {}) {
        if (text !== undefined) page.text[conversationId] = text
        const name = platform === "claude"
          ? `${origin}/api/organizations/o/chat_conversations/${conversationId}?tree=True`
          : `${origin}/backend-api/conversation/${conversationId}`
        onResources?.({ getEntries: () => [{ name, initiatorType: "fetch" }] })
      },

      async clickRestore(trusted = true) {
        await view.visible.onRestore(trusted)
      },

      async clickKeep(trusted = true) {
        await view.visible.onKeep(trusted)
      }

    }

    tabs.push(api)

    return api

  }

  const keys = () =>
    (store.mindbridge_chats || [])
      .map(c => `${c.platform}:${c.conversationId}`)
      .sort()

  return {
    store,
    toWorker,
    failNextWrite(message) { writeError = message },
    accessLevels,
    panelBehavior,
    permissions,
    registered,
    answers,
    onStorageChange(fn) { storageListeners.push(fn) },
    sentToTabs,
    captureSender,
    popup,
    openTab,
    keys,
    chatFor,
    tombstones: () => Object.keys(store.mindbridge_deleted || {}).sort()
  }

}

module.exports = { createWorld, settle, read, ROOT }
