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

  if (!adapter) return

  console.log(
    "MindBridge capture active:",
    adapter.name
  )

  const originalFetch = window.fetch

  /* =========================================
  Bridge to content script
  ========================================= */

  const post = (type, payload) => {

    window.postMessage(
      { type, payload },
      location.origin
    )

  }

  const sendChatToExtension = (chat) => {

    console.log(
      `${adapter.name} chat captured:`,
      chat.title,
      `(${chat.messages.length} messages)`
    )

    post("MINDBRIDGE_SAVE_CHAT", chat)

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

        parse(response.clone(), url)
          .then(chat => chat && sendChatToExtension(chat))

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

      return response.ok
        ? await parse(response, request.url)
        : null

    }

    catch (error) {

      console.log(
        `${adapter.name} sync error:`,
        error
      )

      return null

    }

  }

  // Popup-triggered sync (relayed by the content script)
  window.addEventListener(
    "message",
    async (event) => {

      if (
        event.source !== window ||
        event.data?.type !== "MINDBRIDGE_SYNC_REQUEST"
      ) return

      post(
        "MINDBRIDGE_SYNC_RESULT",
        await syncCurrent()
      )

    }
  )

  // One sync after page load
  const syncOnLoad = () =>
    setTimeout(async () => {

      const chat =
        await syncCurrent()

      if (chat)
        sendChatToExtension(chat)

    }, 3000)

  if (document.readyState === "complete")
    syncOnLoad()
  else
    window.addEventListener(
      "load",
      syncOnLoad,
      { once: true }
    )

})()
