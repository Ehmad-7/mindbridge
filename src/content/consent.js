/* =========================================
MindBridge restore consent (isolated world,
loaded before content-script.js)

When the user revisits a conversation they
individually deleted, capture is refused
(tombstone) and we ask, on the page, whether
to restore it. Nothing is restored without
an explicit, trusted click on
"Restore & Sync".

controller: the decision logic (no DOM)
overlay:    the prompt UI, in a closed
            Shadow DOM so host-site styles
            and scripts can't reach it
========================================= */

window.MindBridgeConsent = {

  MESSAGE:
    "You previously deleted this conversation from MindBridge. Would you like to sync it again?",

  /* =====================================
  Controller

  A "visit" is one stay on a conversation
  path: it starts on page load and on every
  path change. Within a visit the prompt is
  shown at most once per conversation, and
  "Keep Deleted" silences it for the rest
  of that visit. Nothing is stored: the
  tombstone itself already says "deleted".
  ====================================== */

  createController({
    view,
    restore,              // (platform, conversationId) -> Promise
    sync,                 // () -> void: sync the open conversation
    currentPath = () => location.pathname
  }) {

    let visit = 0

    let visitPath = currentPath()

    // { platform, conversationId, key, visit } while shown
    let prompt = null

    // { key, visit }: "Keep Deleted" chosen during that visit
    let kept = null

    // the prompt whose Restore & Sync is in progress
    let restoring = null

    const keyOf = (platform, conversationId) =>
      `${platform}:${conversationId}`

    // the ID is a whole path segment of the open URL
    const isOpen = (conversationId) =>
      currentPath().split("/").includes(conversationId)

    const hide = () => {

      prompt = null

      view.hide()

    }

    // Start a new visit when the path changed; a prompt for a
    // conversation that is no longer open is withdrawn
    const checkVisit = () => {

      const path = currentPath()

      if (path === visitPath) return

      visitPath = path

      visit++

      if (prompt && !isOpen(prompt.conversationId))
        hide()

    }

    const controller = {

      // A capture of this chat was refused as deleted
      deleted({ platform, conversationId }) {

        checkVisit()

        if (!conversationId || !isOpen(conversationId))
          return "not-open"

        const key = keyOf(platform, conversationId)

        // repeated fetches / syncs of the same conversation
        if (prompt?.key === key)
          return "already-shown"

        if (kept?.key === key && kept.visit === visit)
          return "kept"

        const current =
          { platform, conversationId, key, visit }

        prompt = current

        view.show({
          message: window.MindBridgeConsent.MESSAGE,
          onRestore: (trusted) => controller.restore(current, trusted),
          onKeep: (trusted) => controller.keep(current, trusted)
        })

        return "shown"

      },

      async restore(target, trusted) {

        // only a real user click on the prompt that is showing
        if (!trusted || prompt !== target)
          return false

        checkVisit()

        // navigated away (or prompt withdrawn): never restore
        // a conversation that is not the one open right now
        if (
          prompt !== target ||
          target.visit !== visit ||
          !isOpen(target.conversationId)
        ) {

          if (prompt === target) hide()

          return false

        }

        view.busy("Restoring…")

        restoring = target

        try {

          await restore(target.platform, target.conversationId)

        }

        catch {

          if (prompt === target)
            view.error("Couldn't restore. Try again.")

          return false

        }

        finally {

          restoring = null

        }

        if (prompt === target) {

          prompt = null

          view.done("Restored. MindBridge will sync this conversation again.")

        }

        // the open conversation only (a sync always reads the
        // current URL; if it's a different chat now, skip it)
        if (isOpen(target.conversationId))
          sync()

        return true

      },

      keep(target, trusted) {

        if (!trusted || prompt !== target)
          return false

        kept = { key: target.key, visit: target.visit }

        hide()

        return true

      },

      // SPA path change
      navigated() {

        checkVisit()

      },

      // Tombstones changed (Clear Memory, import, restore from
      // another tab): withdraw a prompt that no longer applies
      tombstonesChanged(deleted) {

        // (our own restore lifting the tombstone is expected)
        if (
          prompt &&
          prompt !== restoring &&
          !(deleted && prompt.key in deleted)
        )
          hide()

      },

      get state() {

        return { visit, prompt, kept }

      }

    }

    return controller

  },

  /* =====================================
  Overlay: a small fixed card, bottom right.
  Text via textContent only; closed shadow
  root; one instance per page.
  ====================================== */

  createOverlay() {

    const TAG = "mindbridge-consent"

    let host = null

    let parts = null

    let doneTimer = null

    const CSS = `
      :host { all: initial; }
      .card {
        box-sizing: border-box;
        width: min(360px, calc(100vw - 32px));
        padding: 14px 16px;
        border-radius: 12px;
        background: #ffffff;
        color: #1f2328;
        border: 1px solid #d0d7de;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
        font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      .brand {
        font-weight: 600;
        font-size: 12px;
        letter-spacing: 0.02em;
        color: #6d28d9;
        margin: 0 0 6px;
      }
      .message { margin: 0 0 12px; }
      .status { margin: 0 0 10px; font-size: 13px; color: #57606a; }
      .status:empty { display: none; }
      .actions { display: flex; gap: 8px; justify-content: flex-end; }
      button {
        all: unset;
        cursor: pointer;
        padding: 6px 12px;
        border-radius: 8px;
        font: 600 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      button:focus-visible { outline: 2px solid #6d28d9; outline-offset: 2px; }
      button[disabled] { opacity: 0.5; cursor: default; }
      .keep { color: #1f2328; border: 1px solid #d0d7de; }
      .restore { color: #ffffff; background: #6d28d9; }
      @media (prefers-color-scheme: dark) {
        .card { background: #1c1f24; color: #e6edf3; border-color: #3d444d; }
        .brand { color: #b794f6; }
        .status { color: #9198a1; }
        .keep { color: #e6edf3; border-color: #3d444d; }
      }
    `

    const el = (tag, className, text) => {

      const node = document.createElement(tag)

      if (className) node.className = className

      if (text) node.textContent = text

      return node

    }

    const overlay = {

      show({ message, onRestore, onKeep }) {

        overlay.hide()

        // a copy left by an orphaned content script (extension reload)
        document.querySelectorAll(TAG).forEach(node => node.remove())

        host = document.createElement(TAG)

        // keep the host itself out of the page's layout and styles
        const place = {
          all: "initial",
          position: "fixed",
          right: "16px",
          bottom: "16px",
          "z-index": "2147483647"
        }

        Object.entries(place).forEach(([name, value]) =>
          host.style.setProperty(name, value, "important")
        )

        const root = host.attachShadow({ mode: "closed" })

        const style = el("style")

        style.textContent = CSS

        const card = el("div", "card")

        card.setAttribute("role", "dialog")

        card.setAttribute("aria-label", "MindBridge")

        const status = el("p", "status")

        status.setAttribute("aria-live", "polite")

        const keep = el("button", "keep", "Keep Deleted")

        const restore = el("button", "restore", "Restore & Sync")

        keep.type = restore.type = "button"

        keep.addEventListener("click", event => onKeep(event.isTrusted))

        restore.addEventListener("click", event => onRestore(event.isTrusted))

        const actions = el("div", "actions")

        actions.append(keep, restore)

        card.append(
          el("p", "brand", "MindBridge"),
          el("p", "message", message),
          status,
          actions
        )

        root.append(style, card)

        parts = { status, buttons: [keep, restore], actions }

        ;(document.body || document.documentElement).append(host)

      },

      busy(text) {

        if (!parts) return

        parts.status.textContent = text

        parts.buttons.forEach(button => { button.disabled = true })

      },

      error(text) {

        if (!parts) return

        parts.status.textContent = text

        parts.buttons.forEach(button => { button.disabled = false })

      },

      done(text) {

        if (!parts) return

        parts.status.textContent = text

        parts.actions.remove()

        const shown = host

        doneTimer = setTimeout(() => {
          if (host === shown) overlay.hide()
        }, 2500)

      },

      hide() {

        clearTimeout(doneTimer)

        host?.remove()

        host = null

        parts = null

      }

    }

    return overlay

  }

}
