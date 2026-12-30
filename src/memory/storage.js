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
the page, an import where the user confirmed
that chat, or Clear Memory
(which wipes every tombstone).

generation counts Clear Memory / replacing
imports. Each capture carries the
generation that was current when it
STARTED; a capture from an older
generation is stale and dropped, so an
in-flight capture can never repopulate
memory after a Clear.
========================================= */

globalThis.MindBridgeStorage = {

  CHATS_KEY: "mindbridge_chats",

  DELETED_KEY: "mindbridge_deleted",

  // bumped by every Clear Memory / replacing import (see header)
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

  // window: the chat was read from the page, which may show only
  // part of it (chat.partial: not known to include the first message).
  // missing: something in it couldn't be read.
  addChat(chat, generation, { window = false, missing = false } = {}) {

    return this._write(state => {

      const key = this.keyOf(chat)

      // Capture began before the last Clear Memory / replace (or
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

      if (window) {

        const saved = state.chats[index]

        const { messages, complete } =
          globalThis.MindBridgeMerge.mergeWindow(
            saved?.messages || [],
            chat.messages,
            { savedComplete: !!saved && !saved.partial, fromStart: !chat.partial }
          )

        const { partial, ...rest } = chat

        chat = { ...rest, messages, ...((missing || !complete) && { partial: true }) }

        if (saved && this._sameChat(saved, chat) && !!saved.partial === !!chat.partial)
          return { saved: true, partial: !!chat.partial, changed: false }

      }

      if (index >= 0)
        state.chats[index] = chat
      else
        state.chats.push(chat)

      return { saved: true, partial: !!chat.partial }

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
  What an import would do with each chat of
  a file. Pure: used for the preview, and
  again inside the write itself.

  new      not saved yet
  same     already saved, identical
  update   the file's copy is newer and no
           shorter: it replaces the saved one
  keep     the saved copy stays (it is newer
           or longer)
  deleted  the user deleted this chat
  ====================================== */

  _plan(state, chats) {

    const saved = new Map(
      state.chats.map(chat => [this.keyOf(chat), chat])
    )

    // one entry per conversation; the last copy in the file wins
    const incoming = new Map(
      chats.map(chat => [this.keyOf(chat), chat])
    )

    return [...incoming].map(([key, chat]) => {

      const current = saved.get(key)

      const status =
        Object.hasOwn(state.deleted, key) ? "deleted"
        : !current ? "new"
        : this._sameChat(current, chat) ? "same"
        : chat.timestamp > current.timestamp &&
          chat.messages.length >= (current.messages?.length || 0) ? "update"
        : "keep"

      return { key, chat, status }

    })

  },

  _sameChat(a, b) {

    return (
      a.title === b.title &&
      a.messages?.length === b.messages.length &&
      a.messages.every((message, i) =>
        message?.role === b.messages[i].role &&
        message?.content === b.messages[i].content
      )
    )

  },

  // read-only (import page)
  async previewImport(chats) {

    const state = await this._readState()

    return {
      savedCount: state.chats.length,
      entries: this._plan(state, chats)
    }

  },

  /* =====================================
  Import

  merge (default): adds and updates; never
  removes a chat or shortens one.
  replace: memory becomes the file's chats.
  Displaced chats are treated like Clear
  Memory: removed, not blocked from future
  capture, in-flight captures dropped.

  In both, a chat the user deleted is left
  out, and stays deleted, unless its key is
  in restore: the user confirmed that chat.
  ====================================== */

  importChats(chats, { mode = "merge", restore = [] } = {}) {

    return this._write(state => {

      const confirmed = new Set(restore)

      const count = { added: 0, updated: 0, same: 0, kept: 0, restored: 0, stillDeleted: 0 }

      const plan = this._plan(state, chats)

      const wanted = plan.filter(({ key, status }) => {

        if (status !== "deleted") return true

        if (confirmed.has(key)) return true

        count.stillDeleted++

        return false

      })

      wanted.forEach(({ key, status }) => {

        if (status !== "deleted") return

        delete state.deleted[key]

        count.restored++

      })

      if (mode === "replace") {

        // never replace memory with nothing
        if (!wanted.length)
          throw new Error("nothing to import")

        const removed = state.chats.length

        state.generation++

        state.chats = wanted.map(({ chat }) => chat)

        return { ...count, removed, total: state.chats.length }

      }

      const position = new Map(
        state.chats.map((chat, index) => [this.keyOf(chat), index])
      )

      wanted.forEach(({ key, chat, status }) => {

        if (status === "same") count.same++

        else if (status === "keep") count.kept++

        else if (status === "update") {

          state.chats[position.get(key)] = chat

          count.updated++

        }

        else {

          state.chats.push(chat)

          if (status === "new") count.added++

        }

      })

      return {
        ...count,
        total: state.chats.length,
        changed: count.added + count.updated + count.restored > 0
      }

    })

  }

}
