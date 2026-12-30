/* =========================================
MindBridge capture (isolated world)

Reads the conversation open in this tab from
the site's own API, with the user's login.
It runs beside the page, not inside it: page
scripts can't call it, replace its fetch, or
hand it a conversation. No data is accepted
from window messages.

Reads happen:
1. after page load,
2. when the SPA switches conversation,
3. when the site itself loads the open
   conversation (seen as a resource timing
   entry: a hint WHEN to read, never data),
4. when the popup asks.

Network: GET only, same origin, and only
paths the adapter lists in allowedRequests.
========================================= */

window.MindBridgeCapture = {

  create({
    adapter,
    isAlive,        // () -> false once the extension was reloaded
    begin,          // () -> Promise<marker>, taken before the read starts
    save            // (chat, marker) -> Promise<result>
  }) {

    const LOAD_DELAY = 3000

    const NAVIGATION_DELAY = 1500

    const SITE_READ_DELAY = 1000

    // the page can trigger hints at will; it can't make us flood the site
    const SITE_READ_INTERVAL = 5000

    /* =====================================
    The only network access in MindBridge
    ====================================== */

    const get = async (path, headers = {}) => {

      if (!adapter.allowedRequests.some(pattern => pattern.test(path)))
        throw new Error("request not allowed")

      const response =
        await fetch(location.origin + path, {
          method: "GET",
          headers,
          credentials: "same-origin",
          redirect: "error"
        })

      if (!response.ok)
        throw new Error("request failed")

      return response

    }

    const readCurrent = async () => {

      const request =
        await adapter.currentRequest(get)

      if (!request) return null

      const response =
        await get(request.path, request.headers)

      return adapter.parseConversation(
        await response.json(),
        request.path
      )

    }

    /* =====================================
    Read + save the open conversation
    ====================================== */

    let lastRead = -Infinity

    const sync = async () => {

      // orphaned copy: step aside, a newly injected one takes over
      if (!isAlive()) {

        stop()

        return {}

      }

      lastRead = performance.now()

      try {

        if (!adapter.currentConversationId()) return {}

        const marker = await begin()

        const chat = await readCurrent()

        return chat ? await save(chat, marker) : {}

      }

      catch {

        console.log("MindBridge: could not read the open conversation")

        return {}

      }

    }

    /* =====================================
    When to read. Debounced, so rapid
    switching reads only where you land.
    ====================================== */

    let timer = null

    const schedule = (delay) => {

      clearTimeout(timer)

      timer = setTimeout(sync, delay)

    }

    // the site loaded the conversation that is open here
    const isOpenConversation = (entry) => {

      try {

        const url = new URL(entry.name)

        const id = adapter.currentConversationId()

        return (
          !!id &&
          url.origin === location.origin &&
          url.pathname.split("/").pop() === id &&
          adapter.matchesRequest(url.pathname + url.search)
        )

      }

      catch {

        return false

      }

    }

    let lastPath = location.pathname

    let observer = null

    const onNavigation = () => {

      if (location.pathname === lastPath) return

      lastPath = location.pathname

      schedule(NAVIGATION_DELAY)

    }

    const onLoad = () => schedule(LOAD_DELAY)

    const stop = () => {

      clearTimeout(timer)

      observer?.disconnect()

      window.removeEventListener("load", onLoad)

      window.navigation?.removeEventListener("currententrychange", onNavigation)

    }

    return {

      sync,

      start() {

        if (document.readyState === "complete") onLoad()
        else window.addEventListener("load", onLoad, { once: true })

        window.navigation?.addEventListener("currententrychange", onNavigation)

        observer = new PerformanceObserver(list => {

          if (!list.getEntries().some(isOpenConversation)) return

          schedule(Math.max(
            SITE_READ_DELAY,
            lastRead + SITE_READ_INTERVAL - performance.now()
          ))

        })

        observer.observe({ type: "resource" })

      }

    }

  }

}
