console.log('MindBridge extension running');

// The only place MindBridge storage is written
importScripts("../memory/storage.js");

/* =========================================
Inject capture into already-open tabs.

Chrome only runs manifest content scripts on
page load, so tabs open before install /
update / reload have no (live) capture. We
inject the manifest's own script lists,
skipping any world where MindBridge is
already running (e.g. the page-world hook
survives an extension reload).
========================================= */

const isRunning = (world) =>

  world === "MAIN"
    ? !!window.MindBridgeAdapters
    : !!window.__mindbridgeContentAlive?.()

const injectIntoTab = async (tabId) => {

  for (const script of chrome.runtime.getManifest().content_scripts) {

    const world =
      script.world === "MAIN" ? "MAIN" : "ISOLATED"

    const [check] =
      await chrome.scripting.executeScript({
        target: { tabId },
        world,
        func: isRunning,
        args: [world]
      })

    if (check?.result) continue

    await chrome.scripting.executeScript({
      target: { tabId },
      world,
      files: script.js
    })

  }

}

const injectIntoOpenTabs = async () => {

  const matches = [
    ...new Set(
      chrome.runtime.getManifest()
        .content_scripts
        .flatMap(script => script.matches)
    )
  ]

  const tabs =
    await chrome.tabs.query({ url: matches })

  for (const tab of tabs) {

    // discarded / loading / error pages can refuse injection
    await injectIntoTab(tab.id).catch(() => {})

  }

}

chrome.runtime.onInstalled.addListener(() => {

  injectIntoOpenTabs()

})

/* =========================================
Message handlers (single listener)

STORE_CHAT and RESTORE_CHAT come from
content scripts. Everything else is
popup-only: a web page can only reach a
content script, so it can never delete,
clear, import or inject.
========================================= */

const isValidChat = (chat) =>

  chat &&
  typeof chat.platform === "string" &&
  typeof chat.conversationId === "string" &&
  chat.conversationId.length > 0 &&
  Array.isArray(chat.messages)

const storage = globalThis.MindBridgeStorage

const PLATFORM_HOSTS = {
  chatgpt: "chatgpt.com",
  claude: "claude.ai"
}

// The sender frame really has this conversation open: right site,
// and the ID is a whole path segment of its URL
const isOpenIn = (url, platform, conversationId) => {

  try {

    const { hostname, pathname } = new URL(url)

    const host = PLATFORM_HOSTS[platform]

    return (
      !!host &&
      (hostname === host || hostname.endsWith(`.${host}`)) &&
      pathname.split("/").includes(conversationId)
    )

  }

  catch {

    return false

  }

}

const handlers = {

  MINDBRIDGE_STORE_CHAT: (message) => {

    if (!isValidChat(message.chat))
      throw new Error("invalid chat")

    // generation current when the capture began (stale if a
    // Clear Memory / import happened since)
    return storage.addChat(message.chat, message.generation)

  },

  // Restore & Sync clicked in the page's consent prompt
  MINDBRIDGE_RESTORE_CHAT: (message, sender) => {

    const platform = String(message.platform)

    const conversationId = String(message.conversationId)

    if (!conversationId || !isOpenIn(sender.url, platform, conversationId))
      throw new Error("conversation is not open in this tab")

    return storage.restoreChat(platform, conversationId)

  },

  MINDBRIDGE_DELETE_CHAT: (message) =>
    storage.deleteChat(
      String(message.platform),
      String(message.conversationId)
    ),

  MINDBRIDGE_CLEAR: () =>
    storage.clearChats(),

  MINDBRIDGE_IMPORT: (message) => {

    // Never replace memory with nothing or with malformed data
    if (
      !Array.isArray(message.chats) ||
      !message.chats.length ||
      !message.chats.every(isValidChat)
    )
      throw new Error("invalid import data")

    return storage.importChats(message.chats)

  },

  MINDBRIDGE_MIGRATE: () =>
    storage.migrate(),

  MINDBRIDGE_INJECT_TAB: (message) =>
    injectIntoTab(message.tabId)

}

const CONTENT_SCRIPT_TYPES =
  new Set(["MINDBRIDGE_STORE_CHAT", "MINDBRIDGE_RESTORE_CHAT"])

chrome.runtime.onMessage.addListener(

  (message, sender, sendResponse) => {

    const handler =
      handlers[message?.type]

    if (!handler) return

    // sender.tab is set for content scripts, unset for the popup
    if (sender.tab && !CONTENT_SCRIPT_TYPES.has(message.type))
      return

    Promise.resolve()
      .then(() => handler(message, sender))
      .then(
        result => sendResponse({ ok: true, result }),
        error => sendResponse({ ok: false, error: error?.message || String(error) })
      )

    return true

  }

)
