window.MindBridgeStorage = {

  // Serializes writes so concurrent captures
  // can't overwrite each other (get -> set race).
  _queue: Promise.resolve(),

  /* =====================================
  Get Chats
  ====================================== */

  async getChats() {

    const result =

      await chrome.storage.local.get(
        "mindbridge_chats"
      )

    return (
      result.mindbridge_chats
      || []
    )

  },

  /* =====================================
  Save Chats
  ====================================== */

  async saveChats(chats) {

    await chrome.storage.local.set({

      mindbridge_chats:
        chats

    })

  },

  /* =====================================
  Clear Chats
  ====================================== */

  async clearChats() {

    await chrome.storage.local.remove(
      "mindbridge_chats"
    )

  },

  /* =====================================
  Add Chat (insert, or update the existing
  copy so new messages are not dropped)
  ====================================== */

  addChat(chat) {

    const run =

      this._queue.then(async () => {

        const chats =
          await this.getChats()

        const index =

          chats.findIndex(
            existing =>

              existing.conversationId
              ===
              chat.conversationId

              &&

              existing.platform
              ===
              chat.platform
          )

        if (index >= 0) {

          chats[index] = chat

          console.log(
            "Universal chat updated"
          )

        }

        else {

          chats.push(chat)

          console.log(
            "Universal chat saved"
          )

        }

        await this.saveChats(
          chats
        )

      })

    this._queue =
      run.catch(() => {})

    return run

  }

}
