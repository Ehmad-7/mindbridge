const output =
  document.getElementById(
    "output"
  )

const status =
  document.getElementById(
    "status"
  )

/* =========================================
Show Status
========================================= */

const showStatus = (
  message
) => {

  status.innerText =
    message

}

/* =========================================
Render Single Chat
========================================= */

const renderConversation =
(chat) => {

  output.innerHTML = ""

  const backButton =
    document.createElement(
      "button"
    )

  backButton.innerText =
    "← Back"

  backButton.addEventListener(
    "click",
    async () => {

      const chats =

        await window
          .MindBridgeStorage
          .getChats()

      renderChats(
        chats
      )

    }
  )

  output.appendChild(
    backButton
  )

  const title =
    document.createElement(
      "h2"
    )

  title.innerText =
    chat.title

  output.appendChild(
    title
  )

  chat.messages.forEach(
    message => {

      const bubble =
        document.createElement(
          "div"
        )

      bubble.className =
        `message ${message.role}`

      bubble.innerHTML = `

        <div class="message-role">
          ${message.role}
        </div>

        <div class="message-content">
          ${message.content}
        </div>

      `

      output.appendChild(
        bubble
      )

    }
  )

}

/* =========================================
Render Chat Cards
========================================= */

const renderChats = (
  chats
) => {

  if (!chats.length) {

    output.innerHTML =

      `<p>No chats found</p>`

    return

  }

  output.innerHTML = ""

  chats.forEach(chat => {

    const card =
      document.createElement(
        "div"
      )

    card.className =
      "chat-card"

    card.innerHTML = `

      <div class="chat-title">
        ${chat.title}
      </div>

      <div class="chat-platform">
        ${chat.platform}
      </div>

      <div class="chat-meta">

        ${chat.messages.length}
        messages

      </div>

    `

    card.addEventListener(
      "click",
      () => {

        renderConversation(
          chat
        )

      }
    )

    const deleteButton =
      document.createElement(
        "button"
      )

    deleteButton.className =
      "chat-delete"

    deleteButton.innerText =
      "Delete"

    deleteButton.addEventListener(
      "click",
      (event) => {

        // don't open the conversation
        event.stopPropagation()

        deleteChat(chat, card)

      }
    )

    card.appendChild(deleteButton)

    output.appendChild(card)

  })

}

/* =========================================
Load + render saved chats
========================================= */

const loadChats = async () => {

  const chats =

    window
      .MindBridgeSchema
      .normalizeChats(
        await window
          .MindBridgeStorage
          .getChats()
      )

  renderChats(chats)

  return chats

}

/* =========================================
Storage writes go through the service worker
(single serialized writer)
========================================= */

const writeStorage = async (message) => {

  const response =
    await chrome.runtime.sendMessage(message)

  if (!response?.ok)
    throw new Error(response?.error || "no response")

  return response.result

}

/* =========================================
Delete one conversation
========================================= */

const deleteChat = async (chat, card) => {

  try {

    await writeStorage({
      type: "MINDBRIDGE_DELETE_CHAT",
      platform: chat.platform,
      conversationId: chat.conversationId
    })

    card.remove()

    const chats =
      await loadChats()

    showStatus(
      `Deleted "${chat.title}" · ${chats.length} chats left`
    )

  }

  catch (error) {

    console.log(
      "Delete error:",
      error
    )

    showStatus(
      "Delete failed"
    )

  }

}

/* =========================================
Sync the conversation open in the active tab
========================================= */

const SUPPORTED_HOSTS = [
  "chatgpt.com",
  "claude.ai"
]

const syncActiveTab = async () => {

  const [tab] =
    await chrome.tabs.query({
      active: true,
      currentWindow: true
    })

  // tab.url is only visible for hosts we have permission for
  let host = ""

  try {
    host = new URL(tab?.url).hostname
  } catch {}

  const supported =
    SUPPORTED_HOSTS.some(
      h => host === h || host.endsWith(`.${h}`)
    )

  if (!supported)
    return { synced: false, text: "Current page is not a supported AI chat" }

  const requestSync = () =>
    chrome.tabs.sendMessage(
      tab.id,
      { type: "MINDBRIDGE_SYNC" }
    )

  let result

  try {

    result = await requestSync()

  }

  catch {

    // No live content script (tab opened before install /
    // re-enable): inject capture once, then retry
    try {

      const injected =
        await chrome.runtime.sendMessage({
          type: "MINDBRIDGE_INJECT_TAB",
          tabId: tab.id
        })

      if (!injected?.ok)
        throw new Error(injected?.error)

      result = await requestSync()

    }

    catch {

      return { synced: false, text: "Refresh the AI page once to enable sync" }

    }

  }

  if (result?.synced)
    return { synced: true, text: `Synced "${result.title}" (${result.messages} messages)` }

  if (result?.deleted)
    return { synced: false, text: "This conversation was deleted from MindBridge (import it to restore)" }

  return { synced: false, text: "No open conversation to sync on this page" }

}

/* =========================================
On popup open: show saved chats, then sync
========================================= */

const initializePopup = async () => {

  const chats =
    await loadChats()

  showStatus(
    `${chats.length} chats loaded · syncing…`
  )

  const sync =
    await syncActiveTab()

  const total =
    sync.synced
      ? (await loadChats()).length
      : chats.length

  showStatus(
    `${total} chats loaded · ${sync.text}`
  )

}

/* =========================================
Show Memory
========================================= */

document
  .getElementById(
    "showMemory"
  )
  .addEventListener(
    "click",
    async () => {

      const chats =
        await loadChats()

      showStatus(
        `${chats.length} chats loaded`
      )

    }
  )

/* =========================================
Export Memory
========================================= */

document
  .getElementById(
    "exportMemory"
  )
  .addEventListener(
    "click",
    async () => {

      const rawChats =

        await window
          .MindBridgeStorage
          .getChats()

      const chats =

        window
          .MindBridgeSchema
          .normalizeChats(
            rawChats
          )

      const exportData = {

        exportedAt:
          new Date()
            .toISOString(),

        app:
          "MindBridge",

        version:
          "0.1",

        totalChats:
          chats.length,

        chats

      }

      const blob =

        new Blob(

          [
            JSON.stringify(
              exportData,
              null,
              2
            )
          ],

          {
            type:
              "application/json"
          }

        )

      const url =

        URL.createObjectURL(
          blob
        )

      const a =
        document.createElement(
          "a"
        )

      a.href = url

      a.download =
        "mindbridge-export.json"

      a.click()

      URL.revokeObjectURL(
        url
      )

      showStatus(
        `${chats.length} chats exported`
      )

    }
  )

/* =========================================
Import Memory
========================================= */

document
  .getElementById(
    "importMemory"
  )
  .addEventListener(
    "click",
    () => {

      document
        .getElementById(
          "importFile"
        )
        .click()

    }
  )

/* =========================================
Handle Import
========================================= */

document
  .getElementById(
    "importFile"
  )
  .addEventListener(
    "change",
    async (event) => {

      const file =
        event.target.files[0]

      if (!file)
        return

      const reader =
        new FileReader()

      reader.onload =
        async (e) => {

          try {

            const importedData =

              JSON.parse(
                e.target.result
              )

            const chats =

              window
                .MindBridgeSchema
                .normalizeChats(

                  importedData.chats
                  || []

                )

            const result =
              await writeStorage({
                type: "MINDBRIDGE_IMPORT",
                chats
              })

            await loadChats()

            showStatus(
              `${result.imported} chats imported`
            )

          }

          catch (error) {

            console.log(
              "Import error:",
              error
            )

            showStatus(
              "Import failed"
            )

          }

        }

      reader.readAsText(file)

    }
  )

/* =========================================
Clear Memory
========================================= */

document
  .getElementById(
    "clearMemory"
  )
  .addEventListener(
    "click",
    async () => {

      try {

        const result =
          await writeStorage({
            type: "MINDBRIDGE_CLEAR"
          })

        await loadChats()

        showStatus(
          `Memory cleared · ${result.removed} conversations won't be re-captured`
        )

      }

      catch (error) {

        console.log(
          "Clear error:",
          error
        )

        showStatus(
          "Clear failed"
        )

      }

    }
  )
/* =========================================
Initialize
========================================= */

initializePopup()
