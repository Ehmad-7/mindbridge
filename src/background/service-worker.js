console.log('MindBridge extension running');

// The only place MindBridge storage is written
importScripts("../memory/storage.js");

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
Who sent this message?

Every message is one of two kinds, decided
by what Chrome reports about the sender,
never by what the message says:
- an extension page (the popup)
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

const isValidChat = (chat) =>

  chat &&
  typeof chat.platform === "string" &&
  typeof chat.conversationId === "string" &&
  chat.conversationId.length > 0 &&
  Array.isArray(chat.messages)

const storage = globalThis.MindBridgeStorage

/* =========================================
Message handlers (single listener)
========================================= */

// from capture scripts, about the conversation open in their tab
const captureHandlers = {

  MINDBRIDGE_STORE_CHAT: (message, sender) => {

    const { chat } = message

    if (!isValidChat(chat))
      throw new Error("invalid chat")

    if (!isOpenIn(sender, chat.platform, chat.conversationId))
      throw new Error("conversation is not open in this tab")

    // generation current when the capture began (stale if a
    // Clear Memory / import happened since)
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
        result => sendResponse({ ok: true, result }),
        error => sendResponse({ ok: false, error: error?.message || String(error) })
      )

    return true

  }

)
