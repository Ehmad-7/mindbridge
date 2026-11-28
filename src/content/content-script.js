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
  Normalize + save an incoming chat
  Returns the saved chat, or null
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

        return null

      }

      await window
        .MindBridgeStorage
        .addChat(normalized)

      return normalized

    }

    catch (error) {

      console.log(
        "Storage error:",
        error
      )

      return null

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

      const chat =
        payload
          ? await handleIncomingChat(payload)
          : null

      resolveSync?.(chat)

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

      const done = (chat) => {

        clearTimeout(timer)

        if (resolveSync === done)
          resolveSync = null

        sendResponse({
          synced: !!chat,
          title: chat?.title,
          messages: chat?.messages.length || 0
        })

      }

      const timer =
        setTimeout(() => done(null), 8000)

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
