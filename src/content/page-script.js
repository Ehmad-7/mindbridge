/* =========================================
MindBridge page script (MAIN world)

Generic capture for every supported site:
1. a fetch hook that parses conversation
   responses the site loads itself, and
2. an on-demand sync of the open
   conversation (on load + from the popup).
Adapters only declare which requests hold
a conversation and how to parse them.
Nothing runs on sites without an adapter.
========================================= */

(() => {

  const adapter =
    window.MindBridgeAdapters?.getActive()

  // Already running in this page (manifest + programmatic injection)
  if (!adapter || window.__mindbridgePageActive) return

  window.__mindbridgePageActive = true

  console.log(
    "MindBridge capture active:",
    adapter.name
  )

  const originalFetch = window.fetch

  /* =========================================
  Bridge to content script
  ========================================= */

  // startedAt: when the capture's request began, on the document's
  // monotonic clock (performance.now(), shared with the content
  // script), so a capture in flight across a Clear Memory is dropped
  const post = (type, payload, startedAt) => {

    window.postMessage(
      { type, payload, startedAt },
      location.origin
    )

  }

  const sendChatToExtension = (chat, startedAt) => {

    console.log(
      `${adapter.name} chat captured:`,
      chat.title,
      `(${chat.messages.length} messages)`
    )

    post("MINDBRIDGE_SAVE_CHAT", chat, startedAt)

  }

  /* =========================================
  Parse a conversation response
  ========================================= */

  const parse = async (response, url) => {

    try {

      return adapter.parseConversation(
        await response.json(),
        url
      )

    }

    catch {

      // not JSON / not a conversation
      return null

    }

  }

  /* =========================================
  Fetch Interceptor (non-blocking)
  ========================================= */

  window.fetch = async (...args) => {

    const startedAt = performance.now()

    const response =
      await originalFetch(...args)

    try {

      const request = args[0]

      const url =
        request instanceof Request
          ? request.url
          : String(request)

      if (
        response.ok &&
        adapter.matchesRequest(url)
      ) {

        // Only the conversation open in this tab: background
        // fetches of other chats (prefetch, sidebar) are ignored
        parse(response.clone(), url)
          .then(chat => {

            if (
              chat &&
              chat.conversationId === adapter.currentConversationId()
            ) sendChatToExtension(chat, startedAt)

          })

      }

    }

    catch (error) {

      console.log(
        "Fetch interceptor error:",
        error
      )

    }

    return response

  }

  /* =========================================
  Sync the conversation open in this tab
  ========================================= */

  const syncCurrent = async () => {

    try {

      const request =
        await adapter.currentRequest?.()

      if (!request) return null

      // originalFetch: the hook must not capture this a second time
      const response =
        await originalFetch(
          request.url,
          request.init
        )

      if (!response.ok) {

        console.log(
          `MindBridge ${adapter.name} sync failed: HTTP ${response.status}`
        )

        return null

      }

      const chat =
        await parse(response, request.url)

      if (!chat)
        console.log(
          `MindBridge ${adapter.name} sync: response had no parsable messages`
        )

      return chat

    }

    catch (error) {

      // message only: never log request headers (auth token)
      console.log(
        `MindBridge ${adapter.name} sync failed:`,
        error?.message
      )

      return null

    }

  }

  const syncAndSave = async () => {

    const startedAt = performance.now()

    const chat =
      await syncCurrent()

    if (chat)
      sendChatToExtension(chat, startedAt)

  }

  // Popup-triggered sync (relayed by the content script)
  window.addEventListener(
    "message",
    async (event) => {

      if (
        event.source !== window ||
        event.data?.type !== "MINDBRIDGE_SYNC_REQUEST"
      ) return

      const startedAt = performance.now()

      post(
        "MINDBRIDGE_SYNC_RESULT",
        await syncCurrent(),
        startedAt
      )

    }
  )

  // One sync after page load, then again whenever the SPA
  // switches conversation (path changes without a reload).
  // Navigation API events, no polling; debounced so rapid
  // switching syncs only the conversation you land on.
  let lastPath = location.pathname

  let syncTimer = null

  const scheduleSync = (delay) => {

    clearTimeout(syncTimer)

    syncTimer = setTimeout(syncAndSave, delay)

  }

  const startSync = () => {

    scheduleSync(3000)

    window.navigation?.addEventListener(
      "currententrychange",
      () => {

        if (location.pathname === lastPath)
          return

        lastPath = location.pathname

        scheduleSync(1500)

      }
    )

  }

  if (document.readyState === "complete")
    startSync()
  else
    window.addEventListener(
      "load",
      startSync,
      { once: true }
    )

})()
