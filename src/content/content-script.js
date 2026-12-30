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
  // and its site wasn't turned off in MindBridge
  let turnedOff = false

  const isAlive = () => !turnedOff && !!chrome.runtime?.id

  // (typeof: a page element with this id would shadow the name)
  if (
    typeof window.__mindbridgeContentAlive === "function" &&
    window.__mindbridgeContentAlive()
  ) return

  window.__mindbridgeContentAlive = isAlive

  console.log(
    "MindBridge content script active"
  )

  // Memory lives in the service worker. This script has no storage
  // access: it asks, and learns only about its own conversation.
  const askWorker = async (message) => {

    const response =
      await chrome.runtime.sendMessage(message)

    if (!response?.ok)
      throw new Error("the worker refused")

    return response.result

  }

  /* =========================================
  Restore-consent prompt
  ========================================= */

  const consent =
    window.MindBridgeConsent.createController({

      view: window.MindBridgeConsent.createOverlay(),

      restore: (platform, conversationId) =>
        askWorker({
          type: "MINDBRIDGE_RESTORE_CHAT",
          platform,
          conversationId
        }),

      sync: () => capture?.sync()

    })

  // Clear Memory, import or a restore happened somewhere: withdraw
  // the prompt if its conversation isn't deleted any more
  const checkPrompt = async () => {

    const { prompt } = consent.state

    if (!prompt) return

    const deleted =
      await askWorker({
        type: "MINDBRIDGE_IS_DELETED",
        platform: prompt.platform,
        conversationId: prompt.conversationId
      })

    if (!deleted && consent.state.prompt === prompt)
      consent.tombstonesChanged({})

  }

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
  async (chat, generation) => {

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

      const result =
        await askWorker({
          type: "MINDBRIDGE_STORE_CHAT",
          chat: normalized,
          // something on the page couldn't be read
          missing: chat.missing === true,
          // current when this read began
          generation
        })

      // Individually deleted: refused. Offer to restore it (once
      // per visit; only an explicit click restores it)
      if (result?.deleted) {

        consent.deleted(normalized)

        return { deleted: true }

      }

      // e.g. dropped as stale (started before a Clear Memory)
      if (!result?.saved)
        return {}

      return { chat: normalized, partial: !!result.partial }

    }

    catch {

      console.log(
        "MindBridge: could not save the open conversation"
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

  // from the site's own data, or from the page itself
  const reader =
    adapter?.readPage
      ? window.MindBridgePageCapture
      : window.MindBridgeCapture

  const capture =
    adapter && reader.create({

      adapter,

      isAlive,

      begin: () => askWorker({ type: "MINDBRIDGE_BEGIN_CAPTURE" }),

      save: handleIncomingChat

    })

  capture?.start()

  /* =========================================
  Messages from MindBridge itself
  ========================================= */

  chrome.runtime.onMessage.addListener(

    (message, sender, sendResponse) => {

      // only MindBridge's own pages may ask
      if (
        sender.id !== chrome.runtime.id ||
        !sender.url?.startsWith(chrome.runtime.getURL(""))
      ) return

      if (turnedOff) return

      // the user turned this site off, or Chrome's access was removed
      if (message?.type === "MINDBRIDGE_SITE_OFF") {

        if (message.platform !== adapter?.platform) return

        turnedOff = true

        capture.stop()

        consent.tombstonesChanged({})

        return

      }

      if (message?.type === "MINDBRIDGE_MEMORY_CHANGED") {

        checkPrompt().catch(() => {})

        return

      }

      if (message?.type === "MINDBRIDGE_INSERT") {

        if (!adapter || typeof message.text !== "string") return

        window.MindBridgeInsert.insert(adapter.messageBox, message.text)
          .then(
            result => sendResponse({ result }),
            () => sendResponse({ result: "unconfirmed" })
          )

        return true

      }

      if (message?.type !== "MINDBRIDGE_SYNC") return

      const timer =
        setTimeout(() => done(), 8000)

      const done = ({ chat, deleted, partial } = {}) => {

        clearTimeout(timer)

        sendResponse({
          synced: !!chat,
          deleted: !!deleted,
          partial: !!partial,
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
