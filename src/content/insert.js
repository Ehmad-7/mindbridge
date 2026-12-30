/* =========================================
MindBridge insert (isolated world)

Puts text the user chose in the side panel
into the site's EMPTY message box. It never
sends: no button is pressed and no key event
is made. If the box is missing, unclear or
not empty, nothing is changed.
========================================= */

window.MindBridgeInsert = (() => {

  const wait = (ms) =>
    new Promise(resolve => setTimeout(resolve, ms))

  const isVisible = (element) =>
    element.getClientRects().length > 0 &&
    element.checkVisibility({ visibilityProperty: true })

  // the one visible message box, or null. A selector that matches
  // several boxes is ambiguous: don't guess.
  const findBox = (selectors) => {

    for (const selector of selectors) {

      const boxes = [...document.querySelectorAll(selector)].filter(isVisible)

      if (boxes.length) return boxes.length === 1 ? boxes[0] : null

    }

    return null

  }

  const textOf = (box) =>
    box.value ?? box.textContent

  const isEmpty = (box) =>
    !textOf(box).replace(/[\s\u200B\uFEFF]/g, "")

  // Editors may change spacing or Markdown signs, so only
  // letters and digits are compared
  const essence = (text) =>
    text.replace(/[^\p{L}\p{N}]/gu, "")

  // -> "inserted" | "no-box" | "not-empty" | "unconfirmed"
  const insert = async (selectors, text) => {

    const box = findBox(selectors)

    if (!box) return "no-box"

    if (!isEmpty(box)) return "not-empty"

    box.focus()

    if (document.activeElement !== box) return "no-box"

    // Same as typing it in, so the site's editor notices. Plain
    // text only; new lines don't press Enter.
    document.execCommand("insertText", false, text)

    const expected = essence(text)

    // the editor may redraw the box, so look it up again
    for (let i = 0; i < 15; i++) {

      await wait(100)

      const now = findBox(selectors)

      if (now && essence(textOf(now)).includes(expected)) return "inserted"

    }

    return "unconfirmed"

  }

  return { insert }

})()
