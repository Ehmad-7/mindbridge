/* =========================================
MindBridge content script (isolated world)

Loaded by the manifest on page load, or
injected by the service worker into tabs
that were already open. The guard keeps a
second copy from adding duplicate listeners
while a live one exists. No text is ever
inserted into the page.
========================================= */

(() => {

  // Live = this copy's extension context is still valid
  const isAlive = () => !!chrome.runtime?.id

  // (typeof: a page element with this id would shadow the name)
  if (
    typeof window.__mindbridgeContentAlive === "function" &&
    window.__mindbridgeContentAlive()
  ) return

  window.__mindbridgeContentAlive = isAlive

  console.log(
    "MindBridge content script active"
  )

  // storage keys (see src/memory/storage.js)
  const GENERATION_KEY = "mindbridge_generation"

  const DELETED_KEY = "mindbridge_deleted"

  /* =========================================
  Generation tracking (race safety) and the
  restore-consent prompt
  ========================================= */

  const storageListeners = []

  chrome.storage.onChanged.addListener((changes, area) => {

    if (area !== "local" || !isAlive()) return

    storageListeners.forEach(listener => listener(changes))

  })

  const generations =
    window.MindBridgeGeneration.create({

      read: async () =>
        (await chrome.storage.local.get(GENERATION_KEY))[GENERATION_KEY],

      subscribe: (record) =>
        storageListeners.push(changes => {
          if (GENERATION_KEY in changes)
            record(changes[GENERATION_KEY].newValue)
        })

    })

  const consent =
    window.MindBridgeConsent.createController({

      view: window.MindBridgeConsent.createOverlay(),

      restore: async (platform, conversationId) => {

        const response =
          await chrome.runtime.sendMessage({
            type: "MINDBRIDGE_RESTORE_CHAT",
            platform,
            conversationId
          })

        if (!response?.ok)
          throw new Error(response?.error || "no response")

        return response.result

      },

      sync: () => capture?.sync()

    })

  storageListeners.push(changes => {
    if (DELETED_KEY in changes)
      consent.tombstonesChanged(changes[DELETED_KEY].newValue || {})
  })

  window.navigation?.addEventListener(
    "currententrychange",
    () => consent.navigated()
  )

  /* =========================================
  Normalize an incoming chat and hand it to
  the service worker (the single writer).
  Returns { chat } when saved, { deleted }
  when the user deleted it, or {} otherwise.
  ========================================= */

  const handleIncomingChat =
  async (chat, startedAt) => {

    try {

      const [normalized] =
        window
          .MindBridgeSchema
          .normalizeChats([chat])

      if (!normalized?.messages.length) {

        console.log(
          "MindBridge: skipped chat with no messages"
        )

        return {}

      }

      // Only the conversation open in this tab (the user may have
      // navigated away while it was being read)
      if (!location.pathname.split("/").includes(normalized.conversationId)) {

        console.log(
          "MindBridge: ignored a conversation that isn't open in this tab"
        )

        return {}

      }

      // Shadow mode (src/generic/shadow.js, off by default):
      // read-only, in-memory copy for comparison; never
      // changes what happens below
      try { window.MindBridgeShadow?.observeStructured(normalized) }
      catch {}

      await generations.ready

      const response =
        await chrome.runtime.sendMessage({
          type: "MINDBRIDGE_STORE_CHAT",
          chat: normalized,
          // generation current when this read began
          generation: generations.at(startedAt)
        })

      if (!response?.ok)
        throw new Error(response?.error || "no response")

      // Individually deleted: refused. Offer to restore it (once
      // per visit; only an explicit click restores it)
      if (response.result?.deleted) {

        consent.deleted(normalized)

        return { deleted: true }

      }

      // e.g. dropped as stale (started before a Clear Memory)
      if (!response.result?.saved)
        return {}

      return { chat: normalized }

    }

    catch (error) {

      console.log(
        "Storage error:",
        error?.message
      )

      return {}

    }

  }

  /* =========================================
  Capture: reads the open conversation from
  the site (src/content/capture.js). Window
  messages are not listened to: any page
  script could send them.
  ========================================= */

  const adapter =
    window.MindBridgeAdapters.getActive()

  const capture =
    adapter && window.MindBridgeCapture.create({

      adapter,

      isAlive,

      begin: () => performance.now(),

      save: handleIncomingChat

    })

  capture?.start()

  /* =========================================
  Popup sync request
  ========================================= */

  chrome.runtime.onMessage.addListener(

    (message, sender, sendResponse) => {

      // only MindBridge's own pages may ask
      if (
        sender.id !== chrome.runtime.id ||
        !sender.url?.startsWith(chrome.runtime.getURL("")) ||
        message?.type !== "MINDBRIDGE_SYNC"
      ) return

      const timer =
        setTimeout(() => done(), 8000)

      const done = ({ chat, deleted } = {}) => {

        clearTimeout(timer)

        sendResponse({
          synced: !!chat,
          deleted: !!deleted,
          title: chat?.title,
          messages: chat?.messages.length || 0
        })

      }

      Promise.resolve(capture?.sync()).then(done)

      // keep sendResponse open for the async reply
      return true

    }

  )

})()
