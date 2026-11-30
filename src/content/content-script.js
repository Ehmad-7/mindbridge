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

  if (window.__mindbridgeContentAlive?.())
    return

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

  // Ask the page script to sync the open conversation now
  const requestPageSync = () =>
    window.postMessage(
      { type: "MINDBRIDGE_SYNC_REQUEST" },
      location.origin
    )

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

      sync: requestPageSync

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

      // Only the conversation open in this tab (also covers
      // page hooks from older versions that survive a reload)
      if (!location.pathname.includes(normalized.conversationId)) {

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
          // generation current when the page began this capture
          // (page hooks from older versions send no start time:
          // arrival time is used instead)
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
  Listen from page script
  ========================================= */

  let resolveSync = null

  const onPageMessage =
  async (event) => {

    if (
      event.source !== window
    ) return

    // Extension was reloaded: this copy is orphaned.
    // Step aside; the newly injected copy takes over.
    if (!isAlive()) {

      window.removeEventListener(
        "message",
        onPageMessage
      )

      return

    }

    const { type, payload, startedAt } =
      event.data || {}

    if (type === "MINDBRIDGE_SAVE_CHAT") {

      console.log(
        "Received chat from page:",
        payload?.title
      )

      await handleIncomingChat(payload, startedAt)

    }

    else if (type === "MINDBRIDGE_SYNC_RESULT") {

      // Always store it: a sync may come from the popup or from
      // Restore & Sync (no popup waiting)
      const result =
        payload
          ? await handleIncomingChat(payload, startedAt)
          : {}

      resolveSync?.(result)

    }

  }

  window.addEventListener(
    "message",
    onPageMessage
  )

  /* =========================================
  Popup sync request -> page script
  ========================================= */

  chrome.runtime.onMessage.addListener(

    (message, sender, sendResponse) => {

      if (message?.type !== "MINDBRIDGE_SYNC")
        return

      const done = ({ chat, deleted } = {}) => {

        clearTimeout(timer)

        if (resolveSync === done)
          resolveSync = null

        sendResponse({
          synced: !!chat,
          deleted: !!deleted,
          title: chat?.title,
          messages: chat?.messages.length || 0
        })

      }

      const timer =
        setTimeout(() => done(), 8000)

      resolveSync = done

      requestPageSync()

      // keep sendResponse open for the async reply
      return true

    }

  )

})()
