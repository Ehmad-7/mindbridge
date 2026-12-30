/* =========================================
MindBridge page capture (isolated world)

For sites MindBridge reads from the page
itself. No request is made, the page isn't
changed, and it is never scrolled.

- Read once the page has been quiet, so a
  reply is saved when it is finished.
- The page may show only part of a chat. It
  counts as "from the start" only after the
  user was at the very top and nothing older
  loaded there. Until then the chat is saved
  as partial, and the worker merges it.
- After switching chats, the old messages can
  stay for a moment under the new address.
  Turns seen under one chat are never saved
  under another.
========================================= */

window.MindBridgePageCapture = {

  create({
    adapter,
    isAlive,        // () -> false once the extension was reloaded or the site turned off
    begin,          // () -> Promise<marker>, taken before the read
    save            // (chat, marker) -> Promise<result>
  }) {

    const QUIET = 1500

    // time for older messages to start loading at the top
    const TOP_WAIT = 5000

    const BUSY_WAIT = 5000

    const MAX_BUSY_WAITS = 12

    // turn element -> { id, text } of the chat it was seen in
    const owners = new WeakMap()

    const textOf = (turn) => turn.messages.map(m => m.content).join("\n")

    const own = (turns, id) =>
      turns.forEach(turn => owners.set(turn.element, { id, text: textOf(turn) }))

    const isFromOtherChat = (turn, id) => {

      const owner = owners.get(turn.element)

      return !!owner && owner.id !== id && owner.text === textOf(turn)

    }

    /* =====================================
    Has the user seen the start?
    ====================================== */

    // { id, element }: this turn is the first of that chat
    let start = null

    let topTimer = null

    // the turn at the very top of the visible page, or null
    const turnAtTop = () => {

      const { scroller, first } = adapter.readTop()

      return (
        scroller && scroller.scrollTop <= 1 && first &&
        document.visibilityState === "visible"
      ) ? first : null

    }

    const watchTop = () => {

      if (topTimer !== null) return

      const id = adapter.currentConversationId()

      const element = id && turnAtTop()

      if (!element || (start?.id === id && start.element === element)) return

      topTimer = setTimeout(() => {

        topTimer = null

        if (!isAlive() || adapter.currentConversationId() !== id) return

        // something older loaded, or the user moved on
        if (turnAtTop() !== element) return watchTop()

        start = { id, element }

        read()

      }, TOP_WAIT)

    }

    /* =====================================
    Read + save the open conversation
    ====================================== */

    let lastSent = null

    let busyWaits = 0

    // asked: by the user (panel), so save even if nothing changed
    const read = async (asked = false) => {

      if (!isAlive()) {

        stop()

        return {}

      }

      try {

        const id = adapter.currentConversationId()

        if (!id) return {}

        const marker = await begin()

        const { title, turns } = adapter.readPage()

        // (the user may have switched chats while waiting)
        if (
          adapter.currentConversationId() !== id ||
          !turns.some(turn => turn.messages.length) ||
          turns.some(turn => isFromOtherChat(turn, id))
        ) return {}

        const busy = turns.some(turn => turn.busy)

        // still being written: wait, but not forever
        if (busy && !asked && busyWaits < MAX_BUSY_WAITS) {

          busyWaits++

          schedule(BUSY_WAIT)

          return {}

        }

        if (!busy) busyWaits = 0

        own(turns, id)

        watchTop()

        const fromStart = start?.id === id && start.element === turns[0].element

        const chat = {

          platform: adapter.platform,

          conversationId: id,

          title,

          timestamp: Date.now(),

          messages: turns.flatMap(turn => turn.messages),

          partial: !fromStart,

          missing: busy || turns.some(turn => turn.missing)

        }

        const content = JSON.stringify({ ...chat, timestamp: 0 })

        if (!asked && content === lastSent) return {}

        const result = await save(chat, marker)

        // a failed save is tried again on the next change
        lastSent = result?.chat || result?.deleted ? content : null

        return result

      }

      catch {

        console.log("MindBridge: could not read the open conversation")

        return {}

      }

    }

    /* =====================================
    When to read
    ====================================== */

    let timer = null

    const schedule = (delay) => {

      clearTimeout(timer)

      timer = setTimeout(read, delay)

    }

    let observer = null

    let lastId = adapter.currentConversationId()

    const onNavigation = () => {

      const id = adapter.currentConversationId()

      if (id === lastId) return

      // what is on the page now still belongs to the chat just left
      if (lastId) {

        try { own(adapter.readPage().turns, lastId) }
        catch {}

      }

      lastId = id

      busyWaits = 0

      clearTimeout(topTimer)

      topTimer = null

      schedule(QUIET)

    }

    const onScroll = () => watchTop()

    const stop = () => {

      clearTimeout(timer)

      clearTimeout(topTimer)

      observer?.disconnect()

      document.removeEventListener("scroll", onScroll, true)

      window.navigation?.removeEventListener("currententrychange", onNavigation)

    }

    return {

      sync: () => read(true),

      stop,

      start() {

        observer = new MutationObserver(() => {

          schedule(QUIET)

        })

        observer.observe(document, {
          childList: true,
          characterData: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["aria-busy"]
        })

        // scroll events of inner elements are seen only on the way down
        document.addEventListener("scroll", onScroll, { capture: true, passive: true })

        window.navigation?.addEventListener("currententrychange", onNavigation)

        schedule(QUIET)

      }

    }

  }

}
