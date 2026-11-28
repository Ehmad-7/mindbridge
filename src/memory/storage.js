/* =========================================
MindBridge storage

Reads (getChats) may run anywhere.
WRITES run only in the service worker, so
there is exactly one serialized write queue:
popup and content scripts send messages to
it instead of writing directly.

Deleted conversations are remembered as
tombstones ("platform:conversationId" ->
deletedAt) and are never auto-captured
again; only an explicit import restores them.
========================================= */

globalThis.MindBridgeStorage = {

  CHATS_KEY: "mindbridge_chats",

  DELETED_KEY: "mindbridge_deleted",

  _queue: Promise.resolve(),

  keyOf(chat) {

    return `${chat.platform}:${chat.conversationId}`

  },

  /* =====================================
  Get Chats (read-only, any context)
  ====================================== */

  async getChats() {

    return (await this._readState()).chats

  },

  async _readState() {

    const result =
      await chrome.storage.local.get([
        this.CHATS_KEY,
        this.DELETED_KEY
      ])

    const chats = result[this.CHATS_KEY]

    const deleted = result[this.DELETED_KEY]

    return {

      chats:
        Array.isArray(chats) ? chats : [],

      deleted:
        deleted && typeof deleted === "object" ? deleted : {}

    }

  },

  /* =====================================
  Serialized read-modify-write. chats and
  tombstones are read and written together
  in one step, so no write can be based on
  a stale read made before another write.
  ====================================== */

  _write(mutate) {

    const run =

      this._queue.then(async () => {

        const state =
          await this._readState()

        const migrated =
          this._migrate(state)

        const result =
          mutate(state) || {}

        if (migrated || result.changed !== false)
          await chrome.storage.local.set({
            [this.CHATS_KEY]: state.chats,
            [this.DELETED_KEY]: state.deleted
          })

        return result

      })

    // a failed write must not block later writes
    this._queue =
      run.catch(() => {})

    return run

  },

  /* =====================================
  Legacy chats (saved by very old versions)
  may lack a conversationId. Give each one a
  random ID ONCE and persist it, so it stays
  stable and the chat can be deleted.
  Runs inside the write queue only.
  ====================================== */

  _migrate(state) {

    let changed = false

    state.chats.forEach(chat => {

      if (chat && !chat.conversationId) {

        chat.conversationId =
          `legacy-${crypto.randomUUID()}`

        changed = true

      }

    })

    return changed

  },

  // Explicit migration request (popup, before rendering legacy data)
  migrate() {

    return this._write(() => ({ changed: false }))

  },

  /* =====================================
  Capture save: insert or update, unless
  the conversation was deleted by the user
  ====================================== */

  addChat(chat) {

    return this._write(state => {

      const key = this.keyOf(chat)

      if (state.deleted[key]) {

        console.log(
          "MindBridge: deleted conversation not re-captured"
        )

        return { saved: false, deleted: true, changed: false }

      }

      const index =
        state.chats.findIndex(
          existing => this.keyOf(existing) === key
        )

      if (index >= 0)
        state.chats[index] = chat
      else
        state.chats.push(chat)

      return { saved: true }

    })

  },

  /* =====================================
  Delete one conversation (all stored
  copies of it) and tombstone it
  ====================================== */

  deleteChat(platform, conversationId) {

    return this._write(state => {

      const key =
        this.keyOf({ platform, conversationId })

      const before = state.chats.length

      state.chats =
        state.chats.filter(
          chat => this.keyOf(chat) !== key
        )

      // Always tombstone, even if nothing matched yet: a capture
      // of this chat may still be queued behind this delete and
      // must not resurrect it. The popup reports removed === 0
      // as a failed delete and keeps the card.
      state.deleted[key] = Date.now()

      return { removed: before - state.chats.length }

    })

  },

  /* =====================================
  Clear Memory: remove all, tombstone all
  ====================================== */

  clearChats() {

    return this._write(state => {

      const now = Date.now()

      state.chats.forEach(chat => {
        state.deleted[this.keyOf(chat)] = now
      })

      const removed = state.chats.length

      state.chats = []

      return { removed }

    })

  },

  /* =====================================
  Explicit import: replaces stored chats
  (existing behavior). Imported chats are
  restored (tombstones lifted); chats it
  displaces are tombstoned like a delete.
  Unrelated tombstones are untouched.
  ====================================== */

  importChats(chats) {

    return this._write(state => {

      // de-duplicate by identity; last copy wins
      const imported = new Map()

      chats.forEach(chat =>
        imported.set(this.keyOf(chat), chat)
      )

      const now = Date.now()

      state.chats.forEach(chat => {

        const key = this.keyOf(chat)

        if (!imported.has(key))
          state.deleted[key] = now

      })

      imported.forEach((chat, key) => {
        delete state.deleted[key]
      })

      state.chats = [...imported.values()]

      return { imported: state.chats.length }

    })

  }

}
