console.log('MindBridge extension running');

// The only place MindBridge storage is written
importScripts("../sites.js", "../memory/validate.js", "../memory/merge.js", "../memory/storage.js");

const sites = globalThis.MindBridgeSites

const parseUrl = (url) => {
  try { return new URL(url) } catch { return null }
}

// By default content scripts can read all of storage.local. Only the
// worker and extension pages may. (Chrome 102+, see manifest)
chrome.storage.local
  .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  .catch(() => console.log("MindBridge: could not lock storage"));

// The toolbar icon opens the side panel. Unlike a popup, it stays
// open while a file dialog is used. (Chrome 114+, see manifest)
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => console.log("MindBridge: could not set up the side panel"));

/* =========================================
Inject capture into already-open tabs.

Chrome only runs manifest content scripts on
page load, so tabs open before install /
update / reload have no (live) capture. We
inject the manifest's own script lists into
the isolated world, unless MindBridge is
already running there. Nothing runs in the
page's own (MAIN) world.
========================================= */

const isRunning = () =>
  typeof window.__mindbridgeContentAlive === "function" &&
  !!window.__mindbridgeContentAlive()

const injectIntoTab = async (tabId) => {

  // (the URL is only visible for sites MindBridge has access to)
  const host = parseUrl((await chrome.tabs.get(tabId)).url)?.host

  const site = sites.find(s => s.host === host)

  if (!site) throw new Error("not a supported site")

  const scripts =
    site.optional ? [{ js: site.scripts }] : chrome.runtime.getManifest().content_scripts

  for (const script of scripts) {

    const [check] =
      await chrome.scripting.executeScript({
        target: { tabId },
        func: isRunning
      })

    if (check?.result) continue

    await chrome.scripting.executeScript({
      target: { tabId },
      files: script.js
    })

  }

}

// open tabs of the sites MindBridge captures
const siteTabs = async () => {

  const matches = []

  for (const site of sites)
    if (await isOn(site)) matches.push(...site.origins)

  return chrome.tabs.query({ url: matches })

}

const injectIntoOpenTabs = async () => {

  for (const tab of await siteTabs()) {

    // discarded / loading / error pages can refuse injection
    await injectIntoTab(tab.id).catch(() => {})

  }

}

/* =========================================
Optional sites

Chrome's permission is the only switch: a
site is on while it is granted. Scripts are
registered to match, also after an extension
update (which clears them).
========================================= */

const isOn = async (site) =>
  !site.optional || chrome.permissions.contains({ origins: site.origins })

const updateSites = async () => {

  for (const site of sites.filter(s => s.optional)) {

    const filter = { ids: [site.platform] }

    const registered =
      (await chrome.scripting.getRegisteredContentScripts(filter)).length > 0

    const on = await isOn(site)

    if (on && !registered)
      await chrome.scripting.registerContentScripts([{
        id: site.platform,
        matches: site.origins,
        js: site.scripts,
        runAt: "document_start"
      }])

    if (!on && registered)
      await chrome.scripting.unregisterContentScripts(filter)

  }

}

// one at a time: two runs together would register twice
let siteUpdates = Promise.resolve()

const queueSiteUpdate = () =>
  siteUpdates = siteUpdates
    .then(updateSites)
    .catch(() => console.log("MindBridge: could not update the site list"))

queueSiteUpdate()

chrome.permissions.onAdded.addListener(() => {

  queueSiteUpdate().then(injectIntoOpenTabs)

})

// Scripts already in open tabs keep running: tell them to stop. The
// worker refuses their messages anyway (see the listener below).
chrome.permissions.onRemoved.addListener(async () => {

  queueSiteUpdate()

  for (const site of sites) {

    if (await isOn(site)) continue

    // (without access, tabs can't be searched by address)
    for (const tab of await chrome.tabs.query({}))
      chrome.tabs.sendMessage(tab.id, { type: "MINDBRIDGE_SITE_OFF", platform: site.platform })
        .catch(() => {})

  }

})

chrome.runtime.onInstalled.addListener(() => {

  injectIntoOpenTabs()

})

/* =========================================
Who sent this message?

Every message is one of two kinds, decided
by what Chrome reports about the sender,
never by what the message says:
- an extension page (the side panel)
- a capture script in the top frame of a
  supported site
Anything else is ignored.
========================================= */

const isExtensionPage = (sender) =>
  sender.id === chrome.runtime.id &&
  typeof sender.url === "string" &&
  sender.url.startsWith(chrome.runtime.getURL("src/ui/"))

// the site this capture script runs on, or null
const siteOf = (sender) => {

  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0)
    return null

  const url = parseUrl(sender.url)

  if (url?.protocol !== "https:") return null

  return sites.find(site => site.host === url.host) || null

}

// The sender's tab really has this conversation open: right site,
// and the ID is a whole path segment of its URL. sender.url keeps
// the URL the page was LOADED with; after an in-page switch only
// sender.tab.url is current.
const isOpenIn = (sender, platform, conversationId) => {

  const url = parseUrl(sender.tab?.url || sender.url)

  const site = siteOf(sender)

  return (
    !!site && site.platform === platform &&
    url?.host === site.host &&
    url.pathname.split("/").includes(conversationId)
  )

}

const validate = globalThis.MindBridgeValidate

const storage = globalThis.MindBridgeStorage

/* =========================================
Message handlers (single listener)
========================================= */

// from capture scripts, about the conversation open in their tab
const captureHandlers = {

  // asked before each read. A Clear Memory / replace after this makes
  // the number stale, so a read in flight across it is dropped
  MINDBRIDGE_BEGIN_CAPTURE: () =>
    storage.getGeneration(),

  // does the open conversation still have a tombstone?
  MINDBRIDGE_IS_DELETED: (message, sender) => {

    const platform = String(message.platform)

    const conversationId = String(message.conversationId)

    if (!isOpenIn(sender, platform, conversationId))
      throw new Error("conversation is not open in this tab")

    return storage.isDeleted(platform, conversationId)

  },

  MINDBRIDGE_STORE_CHAT: (message, sender) => {

    const chat = validate.chat(message.chat)

    if (!chat.messages.length)
      throw new Error("invalid chat")

    if (!isOpenIn(sender, chat.platform, chat.conversationId))
      throw new Error("conversation is not open in this tab")

    // generation current when the capture began (stale if a
    // Clear Memory / replace happened since)
    return storage.addChat(chat, message.generation, {
      // read from a page that may show only part of the chat
      window: !!siteOf(sender).optional,
      missing: message.missing === true
    })

  },

  // Restore & Sync clicked in the page's consent prompt
  MINDBRIDGE_RESTORE_CHAT: (message, sender) => {

    const platform = String(message.platform)

    const conversationId = String(message.conversationId)

    if (!conversationId || !isOpenIn(sender, platform, conversationId))
      throw new Error("conversation is not open in this tab")

    return storage.restoreChat(platform, conversationId)

  }

}

// from extension pages only
const pageHandlers = {

  MINDBRIDGE_DELETE_CHAT: (message) =>
    storage.deleteChat(
      String(message.platform),
      String(message.conversationId)
    ),

  MINDBRIDGE_CLEAR: () =>
    storage.clearChats(),

  // Merges unless told to replace. Everything is validated before
  // storage is touched.
  MINDBRIDGE_IMPORT: (message) => {

    const { mode = "merge", restore = [] } = message

    if (mode !== "merge" && mode !== "replace")
      throw new Error("invalid import mode")

    if (!Array.isArray(restore) || !restore.every(key => typeof key === "string"))
      throw new Error("invalid restore list")

    return storage.importChats(
      validate.chats(message.chats),
      { mode, restore }
    )

  },

  MINDBRIDGE_MIGRATE: () =>
    storage.migrate(),

  MINDBRIDGE_INJECT_TAB: (message) =>
    injectIntoTab(message.tabId)

}

// Tell open tabs that tombstones may have changed, so a consent
// prompt that no longer applies is withdrawn. Carries no data.
const TOMBSTONE_CHANGES = new Set([
  "MINDBRIDGE_CLEAR",
  "MINDBRIDGE_IMPORT",
  "MINDBRIDGE_RESTORE_CHAT"
])

const notifyTabs = async () => {

  for (const tab of await siteTabs())
    // tabs without a live content script can't receive it
    chrome.tabs.sendMessage(tab.id, { type: "MINDBRIDGE_MEMORY_CHANGED" })
      .catch(() => {})

}

const own = (handlers, type) =>
  Object.hasOwn(handlers, type) ? handlers[type] : undefined

chrome.runtime.onMessage.addListener(

  (message, sender, sendResponse) => {

    const handler =
      isExtensionPage(sender) ? own(pageHandlers, message?.type)
      : siteOf(sender) ? own(captureHandlers, message?.type)
      : undefined

    if (!handler) return

    Promise.resolve()
      .then(async () => {

        if (!isExtensionPage(sender) && !(await isOn(siteOf(sender))))
          throw new Error("this site is turned off")

        return handler(message, sender)

      })
      .then(
        result => {

          sendResponse({ ok: true, result })

          if (TOMBSTONE_CHANGES.has(message.type))
            notifyTabs().catch(() => {})

        },
        error => sendResponse({ ok: false, error: error?.message || String(error) })
      )

    return true

  }

)
