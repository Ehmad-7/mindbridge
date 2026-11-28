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

  return result?.synced
    ? { synced: true, text: `Synced "${result.title}" (${result.messages} messages)` }
    : { synced: false, text: "No open conversation to sync on this page" }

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

            await window
              .MindBridgeStorage
              .saveChats(
                chats
              )

            renderChats(
              chats
            )

            showStatus(
              `${chats.length} chats imported`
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

      await window
        .MindBridgeStorage
        .clearChats()

      output.innerHTML = ""

      showStatus(
        "Memory cleared"
      )

    }
  )
/* =========================================
Initialize
========================================= */

initializePopup()
