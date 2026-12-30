/* =========================================
MindBridge import page

Runs in the side panel, never in a popup:
Chrome closes a popup when the file dialog
returns focus to the browser, so the popup
never received the chosen file.

file -> size check -> parse -> validate ->
preview -> the user confirms -> the worker
validates again and writes.
========================================= */

(() => {

  const fileInput = document.getElementById("file")

  const status = document.getElementById("status")

  const preview = document.getElementById("preview")

  // rows shown for chats that need no decision
  const MAX_ROWS = 300

  const el = (tag, className, text = "") => {

    const element = document.createElement(tag)

    element.className = className

    element.textContent = text

    return element

  }

  const button = (label, className, onClick) => {

    const element = el("button", className, label)

    element.addEventListener("click", onClick)

    return element

  }

  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`

  const showStatus = (text) => { status.textContent = text }

  /* =====================================
  Read a file. Throws an Error whose
  message is safe to show (no values).
  ====================================== */

  const readFile = async (file) => {

    const Validate = window.MindBridgeValidate

    if (file.size > Validate.LIMITS.fileBytes)
      throw new Error("the file is too large")

    let data

    try {
      data = JSON.parse(await file.text())
    } catch {
      throw new Error("the file is not valid JSON")
    }

    Validate.rejectDangerousKeys(data)

    return window.MindBridgeSchema.normalizeChats(
      Validate.chats(data?.chats)
    )

  }

  /* =====================================
  Preview
  ====================================== */

  const STATUS_TEXT = {
    new: "New",
    update: "Newer copy: updates the saved chat",
    same: "Already saved",
    keep: "Your saved copy is kept (newer or longer)",
    deleted: "You deleted this chat"
  }

  const row = ({ chat, status }) => {

    const element = el("div", `import-row ${status}`)

    element.append(
      el("div", "chat-title", chat.title),
      el("div", "chat-meta", `${chat.platform} · ${plural(chat.messages.length, "message")} · ${new Date(chat.timestamp).toLocaleDateString()}`),
      el("div", "import-status", STATUS_TEXT[status])
    )

    return element

  }

  const showPreview = async (chats) => {

    const { entries, savedCount } =
      await window.MindBridgeStorage.previewImport(chats)

    const count = (status) =>
      entries.filter(entry => entry.status === status).length

    // keys of deleted chats the user ticked
    const restore = new Set()

    const deleted = entries.filter(entry => entry.status === "deleted")

    const others = entries.filter(entry => entry.status !== "deleted")

    preview.replaceChildren(
      el("p", "import-summary", [
        `${plural(entries.length, "chat")} in this file`,
        `${count("new")} new`,
        `${count("update")} to update`,
        `${count("same") + count("keep")} already saved`,
        deleted.length && `${deleted.length} you deleted`
      ].filter(Boolean).join(" · "))
    )

    if (deleted.length) {

      preview.append(
        el("p", "notice-text", "You deleted these chats. They stay deleted unless you tick them:")
      )

      deleted.forEach(entry => {

        const label = el("label", "import-choice")

        const box = el("input", "import-check")

        box.type = "checkbox"

        box.addEventListener("change", () => {

          if (box.checked) restore.add(entry.key)
          else restore.delete(entry.key)

        })

        label.append(box, row(entry))

        preview.append(label)

      })

    }

    const actions = el("div", "import-actions")

    preview.append(actions)

    others.slice(0, MAX_ROWS).forEach(entry => preview.append(row(entry)))

    if (others.length > MAX_ROWS)
      preview.append(
        el("p", "chat-meta", `…and ${others.length - MAX_ROWS} more, included in the numbers above`)
      )

    const run = (mode) =>
      importChats(chats, mode, [...restore])

    const showActions = () =>
      actions.replaceChildren(
        button("Import: add to my saved chats", "notice-main", () => run("merge")),
        button("Replace all my saved chats…", "secondary", confirmReplace)
      )

    const confirmReplace = () => {

      const incoming = others.length + restore.size

      if (!incoming) {

        showStatus("Nothing to replace with: every chat in this file is one you deleted. Tick the ones to restore first.")

        return

      }

      actions.replaceChildren(

        el("p", "notice-text danger-text",
          `This removes all ${plural(savedCount, "saved chat")} and keeps only ${plural(incoming, "chat")} from this file. It can't be undone. Go back and use "Backup all chats" first if you're not sure.`),

        button("Yes, replace everything", "danger", () => run("replace")),

        button("Cancel", "secondary", showActions)

      )

    }

    showActions()

    showStatus("Check the list, then choose what to do")

  }

  /* =====================================
  Import (the worker is the only writer)
  ====================================== */

  const importChats = async (chats, mode, restore) => {

    // no second click while it runs
    preview.replaceChildren()

    showStatus("Importing…")

    try {

      const response =
        await chrome.runtime.sendMessage({
          type: "MINDBRIDGE_IMPORT",
          chats,
          mode,
          restore
        })

      if (!response?.ok) {

        showStatus(
          /quota/i.test(response?.error || "")
            ? "Import failed: not enough storage space. Memory was not changed."
            : "Import failed. Memory was not changed."
        )

        return

      }

      const r = response.result

      showStatus([
        mode === "replace"
          ? `Memory replaced: ${plural(r.removed, "chat")} removed, ${plural(r.total, "chat")} saved`
          : `Import done: ${r.added} added, ${r.updated} updated, ${r.same + r.kept} already saved`,
        r.restored && `${r.restored} deleted restored`,
        r.stillDeleted && `${r.stillDeleted} left deleted`
      ].filter(Boolean).join(" · "))

    }

    catch {

      showStatus("Import failed. Go back to check your chats, then try again.")

    }

  }

  // counts file choices, so a slow older file can't replace a newer one
  let choice = 0

  fileInput.addEventListener("change", async () => {

    const [file] = fileInput.files

    if (!file) return

    const current = ++choice

    preview.replaceChildren()

    showStatus("Reading the file…")

    try {

      const chats = await readFile(file)

      if (current === choice) await showPreview(chats)

    }

    catch (error) {

      if (current === choice)
        showStatus(`Import rejected: ${error.message}. Memory was not changed.`)

    }

    finally {

      // choosing the same file again must work
      if (current === choice) fileInput.value = ""

    }

  })

})()
