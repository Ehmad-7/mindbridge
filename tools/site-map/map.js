/* =========================================
MindBridge site map recorder (dev tool)

Not part of the extension. Saves how a page
is built, so support for a site is written
from its real structure and not guessed.

Kept:   tag names, class names, data-*
        names, roles, sizes and flags; in
        the test chat also word-like test IDs
Masked: all text, labels, titles and IDs,
        except the test words MBTEST and
        MBREPLY

The file is for local use. Don't commit it.
========================================= */

globalThis.MindBridgeSiteMap = (() => {

  const SITES = {
    "gemini.google.com": "gemini",
    "chat.deepseek.com": "deepseek",
    "grok.com": "grok"
  }

  const STEPS = ["1-test-chat", "2-long-chat-opened", "3-long-chat-top"]

  const TEST_WORDS = /(MBTEST|MBREPLY)/

  const SITE_NAMES = /\b(Google Gemini|Gemini|DeepSeek|Grok)\b/

  // address words; every other part of an address is masked
  const ROUTES = new Set(["app", "a", "c", "s", "chat", "conversation", "project", "gem", "share", "u"])

  const mask = (text) =>
    text.replace(/\p{Lu}/gu, "X").replace(/\p{L}/gu, c => c === "X" ? c : "x")
      .replace(/\p{N}/gu, "0").replace(/[^\x00-\x7F]/g, "*")

  // split() with a group puts what matched at the odd places
  const maskExcept = (text, words) =>
    text.split(words).map((part, i) => i % 2 ? part : mask(part)).join("")

  const maskPath = (path) =>
    path.split("/").map(part => ROUTES.has(part) ? part : mask(part)).join("/")

  // a name the site's programmers wrote, not data
  const className = (token) =>
    /^[A-Za-z_-][A-Za-z0-9_-]{0,60}$/.test(token) && !/\d{5}/.test(token) ? token : "~"

  const TEST_ID = /^data-(?:testid|test-id|test|role|type|state)$/

  const node = (n, { isTest, inList }) => {

    const attrs = {}

    // lists of chats and links can carry chat names
    const list = inList || ["nav", "aside", "a"].includes(n.tag) || n.role === "navigation"

    for (const [name, value] of Object.entries(n.attrs)) {

      // a data name with digits could hold an ID
      if (name.startsWith("data-") && /\d/.test(name)) continue

      if (typeof value !== "string") attrs[name] = value === null ? null : true
      else if (name === "class") attrs[name] = value.split(/\s+/).map(className).join(" ")
      else if (/^(?:contenteditable|hidden|type|aria-(?:live|busy|hidden))$/.test(name)) attrs[name] = value
      else if (isTest && !list && TEST_ID.test(name) && /^[a-z]+(?:[-_][a-z]+)*$/i.test(value) && value.length <= 40) attrs[name] = value
      else attrs[name] = isTest ? mask(value) : "x"

    }

    return {
      tag: n.tag,
      ...(n.role && { role: /^[a-z]+$/.test(n.role) ? n.role : "~" }),
      ...(Object.keys(attrs).length && { attrs }),
      ...(n.text !== null && { text: isTest ? maskExcept(n.text, TEST_WORDS) : "x" }),
      ...(n.rect && { rect: n.rect }),
      ...(Object.keys(n.flags).length && { flags: n.flags }),
      ...(n.children.length && { children: n.children.map(c => node(c, { isTest, inList: list })) })
    }

  }

  // -> the file's content. page: { site, path, search, title }
  const build = (tree, page, step) => ({
    format: "mindbridge-site-map",
    version: 1,
    site: page.site,
    step,
    path: maskPath(page.path),
    parameters: [...new URLSearchParams(page.search).keys()].length,
    title: maskExcept(page.title, SITE_NAMES),
    truncated: tree.truncated,
    nodeCount: tree.nodeCount,
    root: node(tree.root, { isTest: step === STEPS[0], inList: false })
  })

  const has = (n, word) =>
    !!n.text?.includes(word) || !!n.children?.some(c => has(c, word))

  const save = (step) => {

    const site = Object.hasOwn(SITES, location.hostname) ? SITES[location.hostname] : null

    if (!site || !STEPS.includes(step))
      return { ok: false, message: "This isn't Gemini, DeepSeek or Grok. Nothing was saved." }

    const tree = globalThis.MindBridgeDescriptor.describe(document.body, {
      getComputedStyle: getComputedStyle.bind(globalThis),
      document
    })

    if (step === STEPS[0] && !(has(tree.root, "MBTEST") && has(tree.root, "MBREPLY")))
      return { ok: false, message: "This page doesn't show the test chat (MBTEST and MBREPLY). Nothing was saved." }

    const map = build(tree, { site, path: location.pathname, search: location.search, title: document.title }, step)

    const url = URL.createObjectURL(new Blob([JSON.stringify(map)], { type: "application/json" }))

    const link = document.createElement("a")

    link.href = url
    link.download = `mindbridge-map-${site}-${step}.json`
    link.click()

    setTimeout(() => URL.revokeObjectURL(url), 60000)

    return { ok: true, message: `Saved ${link.download} in your downloads.` }

  }

  return { build, save }

})()
