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

  status.textContent =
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

  output.replaceChildren()

  viewingConversation = true

  const backButton =
    document.createElement(
      "button"
    )

  backButton.textContent =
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

  title.textContent =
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
  chats,
  damaged = 0
) => {

  viewingConversation = false

  output.replaceChildren()

  // never hide lost data silently
  if (damaged)
    output.append(
      textElement("p", "damaged", `${damaged} damaged saved ${damaged === 1 ? "record" : "records"} can't be shown or exported. Clear Memory removes them.`)
    )

  if (!chats.length)
    output.append(
      textElement("p", "", "No chats found")
    )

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

    deleteButton.textContent =
      "Delete"

    deleteButton.addEventListener(
      "click",
      (event) => {

        // don't open the conversation
        event.stopPropagation()

        deleteChat(chat, card)

      }
    )

    const exportButton =
      document.createElement(
        "button"
      )

    exportButton.className =
      "chat-export"

    exportButton.textContent =
      "Export"

    exportButton.addEventListener(
      "click",
      (event) => {

        // don't open the conversation
        event.stopPropagation()

        return exportOne(chat.platform, chat.conversationId)

      }
    )

    card.appendChild(exportButton)

    card.appendChild(deleteButton)

    output.appendChild(card)

  })

}

/* =========================================
Read saved chats. A damaged record is
counted, and can't break the others.
========================================= */

const readChats = async () => {

  const valid = []

  let damaged = 0

  for (const raw of await window.MindBridgeStorage.getChats()) {

    try {
      valid.push(window.MindBridgeValidate.chat(raw))
    } catch {
      damaged++
    }

  }

  return {
    chats: window.MindBridgeSchema.normalizeChats(valid),
    damaged
  }

}

/* =========================================
Load + render saved chats
========================================= */

const loadChats = async () => {

  const rawChats =
    await window
      .MindBridgeStorage
      .getChats()

  // Legacy chats without an ID would get a fresh random ID on
  // every render (and so could never be deleted). Have the
  // service worker persist stable IDs first.
  if (rawChats.some(chat => chat && !chat.conversationId)) {

    try {

      await writeStorage({ type: "MINDBRIDGE_MIGRATE" })

    }

    catch {

      // render anyway; deleting such a chat reports failure
      console.log("MindBridge: migration failed")

    }

  }

  const { chats, damaged } =
    await readChats()

  renderChats(chats, damaged)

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

  catch {

    console.log("MindBridge: delete failed")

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
    (await readChats()).chats.length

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
Export: one chat, or a backup of all
========================================= */

const notice =
  document.getElementById(
    "notice"
  )

const download = (fileName, text) => {

  const url =
    URL.createObjectURL(
      new Blob([text], { type: "application/json" })
    )

  const a =
    document.createElement("a")

  a.href = url

  a.download = fileName

  a.click()

  // after the browser has started the download
  setTimeout(() => URL.revokeObjectURL(url), 60000)

}

const button = (label, className, onClick) => {

  const element =
    textElement("button", className, label)

  element.addEventListener("click", onClick)

  return element

}

// Likely secrets are never exported without asking
const exportChats = (kind, chats, damaged = 0) => {

  notice.replaceChildren()

  const { chats: redacted, counts } =
    window.MindBridgeSecrets.redactChats(chats)

  // named after the redacted title, whatever is exported
  const fileName =
    kind === "chat"
      ? window.MindBridgeExport.chatFileName(redacted[0])
      : window.MindBridgeExport.backupFileName(chats.length)

  const save = (list, isRedacted) => {

    notice.replaceChildren()

    download(
      fileName,
      window.MindBridgeExport.build(kind, list, isRedacted)
    )

    showStatus([
      kind === "chat" ? "Chat exported" : `${chats.length} chats backed up`,
      isRedacted && "likely secrets hidden",
      damaged && `${damaged} damaged not exported`
    ].filter(Boolean).join(" · "))

  }

  if (!counts.size) return save(chats, false)

  notice.append(

    textElement("p", "notice-text",
      `This ${kind === "chat" ? "chat" : "backup"} may contain secrets: ${window.MindBridgeSecrets.describe(counts)}. This check can miss some.`),

    button("Export with secrets hidden", "notice-main", () => save(redacted, true)),

    button("Export everything as it is", "secondary", () => save(chats, false)),

    button("Cancel", "secondary", () => {

      notice.replaceChildren()

      showStatus("Export cancelled")

    })

  )

  showStatus("Nothing exported yet: choose below")

}

const exportOne = async (platform, conversationId) => {

  // read again: the chat may have changed since the list was drawn
  const chat =
    (await readChats()).chats.find(c =>
      c.platform === platform && c.conversationId === conversationId
    )

  if (!chat) {

    showStatus("Export failed: this chat is no longer saved")

    return

  }

  exportChats("chat", [chat])

}

document
  .getElementById(
    "backupAll"
  )
  .addEventListener(
    "click",
    async () => {

      const { chats, damaged } =
        await readChats()

      if (!chats.length) {

        showStatus("No chats to back up")

        return

      }

      exportChats("backup", chats, damaged)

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

// its message is safe to show: validation errors never contain values
class ImportError extends Error {}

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
            let valid

            try {
              window.MindBridgeValidate.rejectDangerousKeys(importedData)
              valid = window.MindBridgeValidate.chats(importedData?.chats)
            } catch (error) {
              throw new ImportError(error.message)
            }

            const chats =

              window
                .MindBridgeSchema
                .normalizeChats(
                  valid
                )

            const result =
              await writeStorage({
                type: "MINDBRIDGE_IMPORT",
                chats
              })

            await loadChats()

            showStatus(
              `${result.added + result.updated + result.restored} chats imported`
            )

          }

          catch (error) {

            console.log("MindBridge: import failed")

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

      catch {

        console.log("MindBridge: clear failed")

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
