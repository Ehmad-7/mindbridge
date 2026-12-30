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

const PARTIAL_TEXT =
  "Partial: some messages may be missing. Open this chat on its site, scroll to the very top and wait there a few seconds. MindBridge adds what appears."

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

  if (chat.partial)
    output.append(textElement("p", "damaged", PARTIAL_TEXT))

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

    if (chat.partial)
      card.append(textElement("span", "badge-partial", "Partial"))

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

    const continueButton =
      textElement("button", "chat-continue", "Continue in…")

    continueButton.addEventListener(
      "click",
      (event) => {

        // don't open the conversation
        event.stopPropagation()

        return continueOne(chat.platform, chat.conversationId)

      }
    )

    card.appendChild(continueButton)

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
The panel stays open while chats are being
saved: keep the list current, but never pull
the user out of an open conversation
========================================= */

const refreshList = async () => {

  const { chats, damaged } =
    await readChats()

  if (viewingConversation) return

  const { scrollTop } = output

  renderChats(chats, damaged)

  output.scrollTop = scrollTop

}

chrome.storage.onChanged.addListener(
  (changes, area) => {

    if (area === "local" && changes.mindbridge_chats)
      refreshList().catch(() => {})

  }
)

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

// -> { tab, site }: the active tab, and the name of the
// supported AI site open in it (or undefined)
const activeTab = async () => {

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

  return {
    tab,
    site: window.MindBridgeSites.find(site => site.host === host)?.name
  }

}

// Ask the content script in a tab. Throws if there is none.
const askTab = async (tab, message) => {

  const ask = () =>
    chrome.tabs.sendMessage(tab.id, message, { frameId: 0 })

  try {

    return await ask()

  }

  catch {

    // No live content script (tab opened before install /
    // re-enable): inject it once, then retry
    const injected =
      await chrome.runtime.sendMessage({
        type: "MINDBRIDGE_INJECT_TAB",
        tabId: tab.id
      })

    if (!injected?.ok)
      throw new Error(injected?.error)

    return ask()

  }

}

const syncActiveTab = async () => {

  const { tab, site } =
    await activeTab()

  if (!site)
    return { synced: false, text: "Current page is not a supported AI chat" }

  let result

  try {

    result = await askTab(tab, { type: "MINDBRIDGE_SYNC" })

  }

  catch {

    return { synced: false, text: "Refresh the AI page once to enable sync" }

  }

  if (result?.synced)
    return { synced: true, text: `Synced "${result.title}" (${result.messages} messages on the page${result.partial ? ", saved as partial" : ""})` }

  if (result?.deleted)
    return { synced: false, text: "This conversation was deleted from MindBridge · reopen it and choose Restore & Sync to sync it again" }

  return { synced: false, text: "No open conversation to sync on this page" }

}

/* =========================================
On panel open: show saved chats, then sync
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

const download = (fileName, text, type = "application/json") => {

  const url =
    URL.createObjectURL(
      new Blob([text], { type })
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

// read again: the chat may have changed since the list was drawn
const findChat = async (platform, conversationId) =>
  (await readChats()).chats.find(c =>
    c.platform === platform && c.conversationId === conversationId
  )

const exportOne = async (platform, conversationId) => {

  const chat =
    await findChat(platform, conversationId)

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
Continue a saved chat in another AI chat.
The user sees the exact text first, and
always sends it themselves.
========================================= */

const INSERT_RESULTS = {

  "inserted": site =>
    `Added to ${site}. Nothing was sent: write your request at the end, then send it yourself`,

  "not-empty": site =>
    `The message box in ${site} already has text, so nothing was changed. Empty it and try again, or use Copy`,

  "no-box": site =>
    `MindBridge couldn't find the message box in ${site}. Use Copy and paste it yourself`,

  "unconfirmed": site =>
    `MindBridge couldn't confirm that all of the text went into ${site}. Check the message box before you send, or empty it and use Copy`

}

// updates the shown site while the view is open
let showTarget = async () => {}

const renderContinue = (chat) => {

  const Transfer = window.MindBridgeTransfer

  viewingConversation = true

  notice.replaceChildren()

  const original = Transfer.clean(chat)

  const { chats: [redacted], counts } =
    window.MindBridgeSecrets.redactChats([original])

  // hidden unless the user chooses otherwise
  let hideSecrets = counts.size > 0

  let box

  const target = textElement("p", "continue-target", "")

  const shortened = textElement("p", "notice-text", "")

  const preview = textElement("div", "continue-preview", "")

  const chosen = () => hideSecrets ? redacted : original

  const update = () => {

    box = Transfer.forBox(chosen())

    preview.textContent = box.text

    shortened.textContent =
      box.shortened && `Long chat, shortened: ${box.shortened}. To give the AI everything, download the full chat and attach that file instead.`

  }

  const insertButton = button("Insert into this chat", "notice-main", async () => {

    insertButton.disabled = true

    try {

      // the tab that is open now, not when the view was drawn
      const { tab, site } = await activeTab()

      if (!site) {

        showStatus("MindBridge can't insert into this tab. Use Copy and paste it yourself")

        return

      }

      const response =
        await askTab(tab, { type: "MINDBRIDGE_INSERT", text: box.text })

      const describe =
        INSERT_RESULTS[response?.result] || INSERT_RESULTS.unconfirmed

      showStatus(describe(site))

    }

    catch {

      showStatus("Couldn't reach this page. Refresh it and try again, or use Copy")

    }

    finally {

      insertButton.disabled = false

    }

  })

  const copyButton = button("Copy", "secondary", async () => {

    try {

      await navigator.clipboard.writeText(box.text)

      showStatus("Copied. Paste it into the message box of any AI chat")

    }

    catch {

      showStatus("Copy failed. Select the text below and copy it yourself")

    }

  })

  showTarget = async () => {

    const { site } = await activeTab()

    target.textContent = site
      ? `This tab: ${site}. Open a new chat there, then insert. MindBridge never sends it.`
      : "MindBridge can't insert into this tab. Open an AI site that is on, or use Copy for any other AI."

    insertButton.hidden = !site

  }

  output.replaceChildren(
    button("← Back", "", () => loadChats()),
    textElement("h2", "", `Continue "${original.title}"`),
    target
  )

  if (counts.size) {

    const label = textElement("label", "import-choice", "")

    const check = textElement("input", "import-check", "")

    check.type = "checkbox"

    check.checked = true

    check.addEventListener("change", () => {

      hideSecrets = check.checked

      update()

    })

    label.append(
      check,
      textElement("span", "notice-text", `Hide likely secrets (${window.MindBridgeSecrets.describe(counts)}). This check can miss some.`)
    )

    output.append(label)

  }

  if (chat.partial)
    output.append(textElement("p", "damaged", PARTIAL_TEXT))

  update()

  output.append(shortened, insertButton, copyButton)

  if (box.shortened)
    output.append(
      button("Download the full chat to attach", "secondary", () => {

        download(
          // always named after the redacted title
          window.MindBridgeExport.chatFileName(redacted, "txt"),
          Transfer.forFile(chosen()),
          "text/plain"
        )

        showStatus("Full chat downloaded. Attach that file in the AI chat")

      })
    )

  output.append(
    textElement("p", "chat-meta", "Preview: exactly this text"),
    preview
  )

  output.scrollTop = 0

  showStatus("Check the text, then insert or copy it")

  return showTarget()

}

const continueOne = async (platform, conversationId) => {

  const chat =
    await findChat(platform, conversationId)

  if (!chat) {

    showStatus("This chat is no longer saved")

    return

  }

  return renderContinue(chat)

}

chrome.tabs.onActivated.addListener(() => showTarget())

chrome.tabs.onUpdated.addListener((tabId, change) => {

  if (change.url || change.status) showTarget()

})

/* =========================================
Import has its own page, in this same panel
========================================= */

document
  .getElementById(
    "importMemory"
  )
  .addEventListener(
    "click",
    () => {
      location.href = "import.html"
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
AI sites the user can turn on or off.
Chrome's own permission is the switch.
========================================= */

const siteList =
  document.getElementById(
    "sites"
  )

const renderSites = async () => {

  const rows = []

  for (const site of window.MindBridgeSites.filter(s => s.optional)) {

    const on =
      await chrome.permissions.contains({ origins: site.origins })

    const row = textElement("div", "site-row", "")

    row.append(

      textElement("span", "site-name", `${site.name}: ${on ? "on" : "off"}`),

      // (Chrome's prompt must be asked for directly from the click)
      button(on ? `Turn off ${site.name}` : `Turn on ${site.name}…`, "secondary site-button", async () => {

        const change =
          on
            ? chrome.permissions.remove({ origins: site.origins })
            : chrome.permissions.request({ origins: site.origins })

        const done = await change.catch(() => false)

        showStatus(
          on
            ? done ? `${site.name} is off. Its saved chats stay here` : `Couldn't turn ${site.name} off`
            : done ? `${site.name} is on. Chats you open there are saved` : `${site.name} stays off`
        )

        return renderSites()

      })

    )

    rows.push(row)

  }

  siteList.replaceChildren(...rows)

}

// also when changed in Chrome's own settings
chrome.permissions.onAdded.addListener(() => renderSites())

chrome.permissions.onRemoved.addListener(() => renderSites())

renderSites()

/* =========================================
Initialize
========================================= */

initializePopup()
