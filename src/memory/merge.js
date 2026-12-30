/* =========================================
MindBridge window merge

Some sites show only part of a long chat, so
what is read from the page is a WINDOW: some
messages in a row, usually the newest. This
places a window in the saved chat without
losing saved messages or doubling them.

(src/generic/snapshot.js merges unordered
evidence and keeps both versions of an edited
message; here the window is in order, and is
the newer truth from where it starts.)

Pure: no storage, page or extension access.
========================================= */

globalThis.MindBridgeMerge = (() => {

  const GAP = Object.freeze({
    role: "unknown",
    content: "[MindBridge: some messages may be missing here]"
  })

  const words = (text) => text.replace(/\s+/g, " ").trim()

  const same = (a, b) =>
    a.role === b.role && words(a.content) === words(b.content)

  // how many messages match in a row from a[i] and b[0]
  const run = (a, i, b) => {

    let n = 0

    while (i + n < a.length && n < b.length && same(a[i + n], b[n])) n++

    return n

  }

  // where b starts inside a: the longest match, or null if unsure.
  // replaced(at): how many saved messages differ after one match.
  const startOf = (b, a, replaced) => {

    let best = { at: -1, length: 0 }

    for (let i = 0; i < a.length; i++) {

      const length = run(a, i, b)

      if (length > best.length) best = { at: i, length }

    }

    const sure =
      best.length >= 2 ||
      best.length === b.length ||
      // one match may be a repeated "ok": trust it only if no more
      // than the reply to it would be replaced
      (best.length === 1 && replaced(best.at) <= 1)

    return best.length && sure ? best : null

  }

  // fromStart: the window is known to begin with the chat's first
  // message. -> { messages, complete }
  const mergeWindow = (saved, seen, { savedComplete, fromStart }) => {

    if (!saved.length) return { messages: seen, complete: fromStart }

    const inSaved = startOf(seen, saved, at => saved.length - at - 1)

    if (inSaved) {

      const { at, length } = inSaved

      const complete = savedComplete || (fromStart && at === 0)

      // nothing new: also when the page dropped newer messages
      if (length === seen.length) return { messages: saved, complete }

      // edited, regenerated, finished or added: the page wins
      return { messages: [...saved.slice(0, at), ...seen], complete }

    }

    // older messages were loaded above the saved ones
    if (startOf(saved, seen, () => saved.length - 1)) return { messages: seen, complete: fromStart }

    // the whole chat is on the page
    if (fromStart) return { messages: seen, complete: true }

    // no overlap: keep both, and say so
    return { messages: [...saved, { ...GAP }, ...seen], complete: false }

  }

  return { mergeWindow, GAP }

})()
