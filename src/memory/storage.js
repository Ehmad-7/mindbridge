/* =========================================
MindBridge storage

Reads (getChats) run in the worker and in
extension pages. Content scripts never
touch storage; they ask the worker.
WRITES run only in the service worker, so
there is exactly one serialized write queue:
popup and content scripts send messages to
it instead of writing directly.

Individually deleted conversations are
remembered as tombstones ("platform:
conversationId" -> deletedAt) and are never
auto-captured again. Only an explicit
user action lifts one: Restore & Sync on
the page, an import, or Clear Memory
(which wipes every tombstone).

generation counts Clear Memory / import
operations. Each capture carries the
generation that was current when it
STARTED; a capture from an older
generation is stale and dropped, so an
in-flight capture can never repopulate
memory after a Clear.
========================================= */

globalThis.MindBridgeStorage = {

  CHATS_KEY: "mindbridge_chats",

  DELETED_KEY: "mindbridge_deleted",

  // bumped by every Clear Memory / import (see header)
  GENERATION_KEY: "mindbridge_generation",

  _queue: Promise.resolve(),

  keyOf(chat) {

    // (a damaged record must not block every later write)
    return `${chat?.platform}:${chat?.conversationId}`

  },

  /* =====================================
  Read-only (worker and extension pages)
  ====================================== */

  async getChats() {

    return (await this._readState()).chats

  },

  async getGeneration() {

    return (await this._readState()).generation

  },

  async isDeleted(platform, conversationId) {

    return Object.hasOwn(
      (await this._readState()).deleted,
      this.keyOf({ platform, conversationId })
    )

  },

  async _readState() {

    const result =
      await chrome.storage.local.get([
        this.CHATS_KEY,
        this.DELETED_KEY,
        this.GENERATION_KEY
      ])

    const chats = result[this.CHATS_KEY]

    const deleted = result[this.DELETED_KEY]

    const generation = result[this.GENERATION_KEY]

    return {

      chats:
        Array.isArray(chats) ? chats : [],

      deleted:
        deleted && typeof deleted === "object" ? deleted : {},

      generation:
        Number.isInteger(generation) ? generation : 0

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
            [this.DELETED_KEY]: state.deleted,
            [this.GENERATION_KEY]: state.generation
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

  addChat(chat, generation) {

    return this._write(state => {

      const key = this.keyOf(chat)

      // Capture began before the last Clear Memory / import (or
      // its start generation is unknown): drop it
      if (generation !== state.generation) {

        console.log(
          "MindBridge: capture started before Clear Memory, dropped"
        )

        return { saved: false, stale: true, changed: false }

      }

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
  Restore & Sync (explicit user click on
  the page): lift ONE tombstone so the
  open conversation captures again
  ====================================== */

  restoreChat(platform, conversationId) {

    return this._write(state => {

      const key =
        this.keyOf({ platform, conversationId })

      const restored = key in state.deleted

      delete state.deleted[key]

      return { restored, changed: restored }

    })

  },

  /* =====================================
  Clear Memory: a true fresh start. Every
  chat AND every tombstone is removed, so
  previously deleted conversations capture
  normally again. Captures already in
  flight are dropped (new generation).
  ====================================== */

  clearChats() {

    return this._write(state => {

      const removed = state.chats.length

      state.chats = []

      state.deleted = {}

      state.generation++

      return { removed }

    })

  },

  /* =====================================
  Explicit import: replaces stored chats
  (existing behavior). Imported chats are
  restored (tombstones lifted). Chats it
  displaces are treated like Clear Memory:
  removed, not blocked from future capture,
  and in-flight captures are dropped.
  Unrelated tombstones are untouched.
  ====================================== */

  importChats(chats) {

    return this._write(state => {

      // de-duplicate by identity; last copy wins
      const imported = new Map()

      chats.forEach(chat =>
        imported.set(this.keyOf(chat), chat)
      )

      state.generation++

      imported.forEach((chat, key) => {
        delete state.deleted[key]
      })

      state.chats = [...imported.values()]

      return { imported: state.chats.length }

    })

  }

}
