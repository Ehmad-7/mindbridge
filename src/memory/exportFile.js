/* =========================================
MindBridge export files

One format for one chat or a full backup:
{ app, version, kind, redacted, exportedAt,
  totalChats, chats: [...] }
kind is "chat" or "backup". Files from older
versions have no kind and still import.
========================================= */

globalThis.MindBridgeExport = (() => {

  const day = (timestamp) => {

    const date = new Date(timestamp)

    const two = (n) => String(n).padStart(2, "0")

    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`

  }

  // Titles are untrusted: keep letters, marks and digits of any
  // language; everything else (slashes, dots, control and text
  // direction characters...) becomes "-"
  const safeName = (title) =>
    [...title.normalize("NFKC").slice(0, 500).replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")]
      .slice(0, 40)
      .join("")
      .replace(/^-+|-+$/g, "") || "chat"

  const chatFileName = (chat, extension = "json") =>
    `mindbridge-${safeName(chat.title)}-${day(chat.timestamp)}.${extension}`

  const backupFileName = (count, now = Date.now()) =>
    `mindbridge-backup-all-${count}-chats-${day(now)}.json`

  const build = (kind, chats, redacted) =>
    JSON.stringify({

      app: "MindBridge",

      version: "0.1",

      kind,

      redacted,

      exportedAt: new Date().toISOString(),

      totalChats: chats.length,

      chats

    }, null, 2)

  return { build, chatFileName, backupFileName }

})()
