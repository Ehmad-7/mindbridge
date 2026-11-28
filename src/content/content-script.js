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

  /* =========================================
  Normalize an incoming chat and hand it to
  the service worker (the single writer).
  Returns { chat } when saved, { deleted }
  when the user deleted it, or {} otherwise.
  ========================================= */

  const handleIncomingChat =
  async (chat) => {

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

      const response =
        await chrome.runtime.sendMessage({
          type: "MINDBRIDGE_STORE_CHAT",
          chat: normalized
        })

      if (!response?.ok)
        throw new Error(response?.error || "no response")

      if (response.result?.deleted)
        return { deleted: true }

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

    const { type, payload } =
      event.data || {}

    if (type === "MINDBRIDGE_SAVE_CHAT") {

      console.log(
        "Received chat from page:",
        payload?.title
      )

      await handleIncomingChat(payload)

    }

    else if (type === "MINDBRIDGE_SYNC_RESULT") {

      resolveSync?.(
        payload
          ? await handleIncomingChat(payload)
          : {}
      )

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

      window.postMessage(
        { type: "MINDBRIDGE_SYNC_REQUEST" },
        location.origin
      )

      // keep sendResponse open for the async reply
      return true

    }

  )

})()
