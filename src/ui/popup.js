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

// Bumped on every status change, so a slow background
// sync can tell whether the user acted in the meantime
let statusVersion = 0

// true while a single conversation is open (not the list)
let viewingConversation = false

const showStatus = (
  message
) => {

  statusVersion++

  status.innerText =
    message

}

// Text-only element: untrusted chat text is never parsed as HTML
const textElement = (tag, className, text) => {

  const element =
    document.createElement(tag)

  element.className = className

  element.textContent = text

  return element

}

/* =========================================
Render Single Chat
========================================= */

const renderConversation =
(chat) => {

  output.innerHTML = ""

  viewingConversation = true

  const backButton =
    document.createElement(
      "button"
    )

  backButton.innerText =
    "← Back"

  backButton.addEventListener(
    "click",
    async () => {

      // same loading/normalization path as the main list
      await loadChats()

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

      bubble.append(
        textElement("div", "message-role", message.role),
        textElement("div", "message-content", message.content)
      )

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

  viewingConversation = false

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

    card.append(
      textElement("div", "chat-title", chat.title),
      textElement("div", "chat-platform", chat.platform),
      textElement("div", "chat-meta", `${chat.messages.length} messages`)
    )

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

  let rawChats =
    await window
      .MindBridgeStorage
      .getChats()

  // Legacy chats without an ID would get a fresh random ID on
  // every render (and so could never be deleted). Have the
  // service worker persist stable IDs first.
  if (rawChats.some(chat => !chat?.conversationId)) {

    try {

      await writeStorage({ type: "MINDBRIDGE_MIGRATE" })

      rawChats =
        await window
          .MindBridgeStorage
          .getChats()

    }

    catch (error) {

      // render anyway; deleting such a chat reports failure
      console.log(
        "Migration error:",
        error
      )

    }

  }

  const chats =

    window
      .MindBridgeSchema
      .normalizeChats(
        rawChats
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

    const result =
      await writeStorage({
        type: "MINDBRIDGE_DELETE_CHAT",
        platform: chat.platform,
        conversationId: chat.conversationId
      })

    // Nothing matched in storage: keep the card, don't pretend
    if (!result?.removed) {

      showStatus(
        `Delete failed: "${chat.title}" was not found in storage`
      )

      return

    }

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
    return { synced: false, text: "This conversation was deleted from MindBridge · reopen it and choose Restore & Sync to sync it again" }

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

  const version = statusVersion

  const sync =
    await syncActiveTab()

  // Refresh the list only if something was saved, and never
  // pull the user out of an open conversation
  if (sync.synced && !viewingConversation)
    await loadChats()

  // The user deleted/cleared/imported meanwhile: keep their status
  if (statusVersion !== version)
    return

  // Fresh count, never the one read before the sync started
  const total =
    (await window.MindBridgeStorage.getChats()).length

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
Validate an import file (MindBridge export)
Returns a problem description, or null
========================================= */

class ImportError extends Error {}

const isNonEmptyString = (value) =>
  typeof value === "string" && value.trim().length > 0

const validateImport = (data) => {

  if (!Array.isArray(data?.chats))
    return "no \"chats\" list found (is this a MindBridge export?)"

  if (!data.chats.length)
    return "the file contains no conversations"

  for (const [index, chat] of data.chats.entries()) {

    const label = `conversation #${index + 1}`

    if (!chat || typeof chat !== "object")
      return `${label} is not an object`

    if (!isNonEmptyString(chat.platform))
      return `${label} has no platform`

    if (!isNonEmptyString(chat.conversationId))
      return `${label} has no conversationId`

    if (!Array.isArray(chat.messages))
      return `${label} has no messages list`

    if (!chat.messages.every(m => typeof m?.role === "string" && typeof m?.content === "string"))
      return `${label} has malformed messages`

  }

  // (duplicate identities are allowed; storage keeps the last copy)
  return null

}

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

            let importedData

            try {
              importedData = JSON.parse(e.target.result)
            } catch {
              throw new ImportError("the file is not valid JSON")
            }

            // Validate BEFORE anything reaches storage: an invalid
            // import must not change chats or tombstones
            const problem =
              validateImport(importedData)

            if (problem)
              throw new ImportError(problem)

            const chats =

              window
                .MindBridgeSchema
                .normalizeChats(
                  importedData.chats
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
              error instanceof ImportError
                ? `Import rejected: ${error.message}. Memory was not changed.`
                : "Import failed. Memory was not changed."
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
          `Memory cleared · ${result.removed} conversations removed · deleted conversations can be captured again`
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
