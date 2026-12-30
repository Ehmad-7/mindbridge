console.log('MindBridge extension running');

// The only place MindBridge storage is written
importScripts("../memory/validate.js", "../memory/storage.js");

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

  for (const script of chrome.runtime.getManifest().content_scripts) {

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
const siteTabs = () => {

  const matches = [
    ...new Set(
      chrome.runtime.getManifest()
        .content_scripts
        .flatMap(script => script.matches)
    )
  ]

  return chrome.tabs.query({ url: matches })

}

const injectIntoOpenTabs = async () => {

  for (const tab of await siteTabs()) {

    // discarded / loading / error pages can refuse injection
    await injectIntoTab(tab.id).catch(() => {})

  }

}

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

const PLATFORM_HOSTS = {
  chatgpt: "chatgpt.com",
  claude: "claude.ai"
}

const parseUrl = (url) => {
  try { return new URL(url) } catch { return null }
}

const isExtensionPage = (sender) =>
  sender.id === chrome.runtime.id &&
  typeof sender.url === "string" &&
  sender.url.startsWith(chrome.runtime.getURL("src/ui/"))

// the platform whose site this capture script runs on, or null
const platformOf = (sender) => {

  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0)
    return null

  const url = parseUrl(sender.url)

  if (url?.protocol !== "https:") return null

  return Object.keys(PLATFORM_HOSTS)
    .find(platform => PLATFORM_HOSTS[platform] === url.host) || null

}

// The sender's tab really has this conversation open: right site,
// and the ID is a whole path segment of its URL. sender.url keeps
// the URL the page was LOADED with; after an in-page switch only
// sender.tab.url is current.
const isOpenIn = (sender, platform, conversationId) => {

  const url = parseUrl(sender.tab?.url || sender.url)

  return (
    platformOf(sender) === platform &&
    url?.host === PLATFORM_HOSTS[platform] &&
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
    return storage.addChat(chat, message.generation)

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
      : platformOf(sender) ? own(captureHandlers, message?.type)
      : undefined

    if (!handler) return

    Promise.resolve()
      .then(() => handler(message, sender))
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
