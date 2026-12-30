/* =========================================
Gemini: read from the page, saved as partial
until the start was seen

The page below has the structure recorded
from the real site, with made-up text.

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { read, createWorld } = require("./harness")
const { h, text, createDocument, FakeMutationObserver } = require("./fake-dom")

const c = (cls, extra = {}) => ({ attrs: { class: cls, ...extra } })

const icon = () => h("gem-icon-button", {}, h("button", {}, h("mat-icon", {}, text("content_copy"))))

// lines: the prompt's lines. reply: nodes. label: always cut short
const turn = (lines, reply, { busy = false } = {}) =>
  h("div", c("conversation-container"),
    h("user-query", {},
      h("span", c("user-query-container"),
        h("div", c("query-text gds-body-l"),
          h("h5", c("cdk-visually-hidden screen-reader-user-query-label"), text(`You said ${lines.join(" ").slice(0, 8)}…`)),
          lines.map(line => h("p", c("query-text-line", { "aria-hidden": "true" }), h("span", {}, text(line))))),
        icon())),
    h("model-response", {},
      h("h6", c("cdk-visually-hidden screen-reader-model-response-label"), text(" Gemini said ")),
      h("message-content", {},
        h("div", c("markdown markdown-main-panel", { "aria-busy": String(busy) }), reply)),
      h("message-actions", {}, icon())))

const p = (...nodes) => h("p", {}, ...nodes.map(n => typeof n === "string" ? text(n) : n))

const setup = ({ turns, path = "/app/0123456789abcdef", top = 0, title = "Fruit - Google Gemini" }) => {

  const scroller = h("infinite-scroller", { scroll: { top } }, ...turns)

  const document = createDocument(h("body", {}, h("main", {}, scroller)), { title })

  const events = {}

  document.visibilityState = "visible"
  document.addEventListener = (type, fn) => { events[type] = fn }
  document.removeEventListener = () => {}

  // timers run only when the test says so, in order of time
  const timers = new Map()
  let clock = 0
  let next = 1

  const sandbox = {
    document,
    console: { log() {} },
    location: { hostname: "gemini.google.com", pathname: path },
    MutationObserver: FakeMutationObserver,
    navigation: { addEventListener: (_, fn) => { events.navigate = fn }, removeEventListener() {} },
    setTimeout: (fn, ms) => { timers.set(next, { fn, at: clock + ms }); return next++ },
    clearTimeout: (id) => timers.delete(id)
  }
  sandbox.window = sandbox
  vm.createContext(sandbox)

  for (const file of ["src/adapters/registry.js", "src/adapters/geminiAdapter.js", "src/content/page-text.js", "src/content/page-capture.js"])
    vm.runInContext(read(file), sandbox)

  const adapter = sandbox.MindBridgeAdapters.getActive()

  const saved = []

  const state = { alive: true }

  FakeMutationObserver.instances.length = 0

  const capture = sandbox.MindBridgePageCapture.create({
    adapter,
    isAlive: () => state.alive,
    begin: async () => 0,
    save: async (chat) => { saved.push(JSON.parse(JSON.stringify(chat))); return { chat } }
  })

  const pass = async (ms) => {
    const end = clock + ms
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      timers.delete(due[0])
      clock = due[1].at
      due[1].fn()
      await new Promise(resolve => setImmediate(resolve))
    }
    clock = end
  }

  const changed = () => FakeMutationObserver.instances[0].trigger()

  return {
    adapter, capture, saved, scroller, state, document, pass, changed,
    show(...list) { scroller.childNodes = []; list.forEach(t => scroller.append(t)); changed() },
    go(to) { sandbox.location.pathname = to; events.navigate() },
    scrollTo(value) { scroller.scrollTop = value; events.scroll() }
  }

}

const texts = (chat) => chat.messages.map(m => m.content)

test("prompt lines, roles and order are read; labels and buttons are not", () => {

  const { adapter } = setup({ turns: [turn(["First line", "", "third line"], [p("Hello")]), turn(["Bye"], [p("See you")])] })

  const page = adapter.readPage()

  assert.equal(page.title, "Fruit")
  assert.deepEqual(JSON.parse(JSON.stringify(page.turns.flatMap(t => t.messages))), [
    { role: "user", content: "First line\n\nthird line" },
    { role: "assistant", content: "Hello" },
    { role: "user", content: "Bye" },
    { role: "assistant", content: "See you" }
  ])

})

test("a reply becomes Markdown: code exact, tables, nested lists, no site buttons", () => {

  const reply = [
    h("h3", {}, h("b", {}, text("Title"))),
    p("Some ", h("b", {}, text("bold ")), "and ", h("code", {}, text("x = 1")), h("source-footnote", {}, h("sup", {}, text("3"))), "."),
    h("response-element", {}, h("code-block", {},
      h("div", c("code-block-loading-card hide-from-message-actions"), text("Loading")),
      h("div", c("code-block-decoration header-formatted"), h("span", {}, text("Python")), icon()),
      h("pre", { style: { display: "none" } }, h("code", c("code-container language-python"), text("def f():\n    return \"<b>\"\n"))))),
    h("ul", {}, h("li", {}, p("One"), h("ol", { attrs: { start: "3" } }, h("li", {}, p("Deep")), h("li", {}, p("Er")))), h("li", {}, p("Two"))),
    h("table-block", {},
      h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, text("A")), h("th", {}, text("B")))), h("tbody", {}, h("tr", {}, h("td", {}, text("1|2")), h("td", {}, text("3"))))),
      h("div", c("table-footer hide-from-message-actions"), text("Export to Sheets")))
  ]

  const { adapter } = setup({ turns: [turn(["Q"], reply)] })

  assert.equal(adapter.readPage().turns[0].messages[1].content, [
    "### **Title**",
    "Some **bold** and `x = 1`.",
    "```python\ndef f():\n    return \"<b>\"\n```",
    "- One\n  3. Deep\n  4. Er\n- Two",
    "| A | B |\n| --- | --- |\n| 1\\|2 | 3 |"
  ].join("\n\n"))

})

test("only a chat page has an ID", () => {

  for (const [path, id] of [["/app/0123456789abcdef", "0123456789abcdef"], ["/u/1/app/0123456789abcdef", "0123456789abcdef"], ["/app", null], ["/app/../x", null], ["/gems/view", null]])
    assert.equal(setup({ turns: [], path }).adapter.currentConversationId(), id, path)

})

test("saved once quiet; partial until the user has been at the top for a while", async () => {

  const page = setup({ turns: [turn(["q2"], [p("a2")])], top: 600 })

  page.capture.start()
  await page.pass(1400)
  assert.equal(page.saved.length, 0)

  await page.pass(20000)
  assert.equal(page.saved.length, 1)
  assert.equal(page.saved[0].partial, true)
  assert.equal(page.saved[0].platform, "gemini")

  // at the top, older messages load: still not the start
  page.scrollTo(0)
  await page.pass(3000)
  page.show(turn(["q1"], [p("a1")]), turn(["q2"], [p("a2")]))
  page.scroller.scrollTop = 500
  await page.pass(20000)
  assert.deepEqual([texts(page.saved.at(-1)).join(), page.saved.at(-1).partial], ["q1,a1,q2,a2", true])

  // at the top again, nothing older comes
  page.scrollTo(0)
  await page.pass(6000)
  assert.equal(page.saved.at(-1).partial, false)

})

test("a hidden tab proves nothing about the start", async () => {

  const page = setup({ turns: [turn(["q"], [p("a")])] })

  page.document.visibilityState = "hidden"
  page.capture.start()
  await page.pass(20000)

  assert.deepEqual(page.saved.map(chat => chat.partial), [true])

})

test("a reply is saved when it is finished, not while it is written", async () => {

  const page = setup({ turns: [turn(["q"], [p("a, unfin")], { busy: true })], top: 600 })

  page.capture.start()
  await page.pass(10000)
  assert.equal(page.saved.length, 0)

  page.show(turn(["q"], [p("a, finished")]))
  await page.pass(2000)
  assert.deepEqual(page.saved.map(texts), [["q", "a, finished"]])
  assert.equal(page.saved[0].missing, false)

})

test("a reply without readable text is reported as missing", async () => {

  const page = setup({ turns: [turn(["Draw a cat"], [])] })

  page.capture.start()
  await page.pass(2000)

  assert.equal(page.saved[0].missing, true)

})

test("messages of the chat just left are never saved under the new address", async () => {

  const page = setup({ turns: [turn(["old q"], [p("old a")])] })

  page.capture.start()
  await page.pass(500)

  // left before the first read; the old messages are still shown
  page.go("/app/fedcba9876543210")
  await page.pass(60000)
  assert.deepEqual(page.saved, [])
  assert.deepEqual(JSON.parse(JSON.stringify(await page.capture.sync())), {})

  page.show(turn(["new q"], [p("new a")]))
  await page.pass(2000)
  assert.deepEqual([page.saved[0].conversationId, texts(page.saved[0]).join()], ["fedcba9876543210", "new q,new a"])

})

test("a new chat that gets its address after the first prompt is saved", async () => {

  const page = setup({ turns: [], path: "/app" })

  page.capture.start()
  page.show(turn(["hi"], [p("hello")]))
  page.go("/app/fedcba9876543210")
  await page.pass(10000)

  assert.deepEqual([texts(page.saved.at(-1)).join(), page.saved.at(-1).partial], ["hi,hello", false])

})

test("unchanged pages aren't saved again, and a turned-off site stops", async () => {

  const page = setup({ turns: [turn(["q"], [p("a")])], top: 600 })

  page.capture.start()
  await page.pass(2000)
  page.changed()
  await page.pass(5000)
  assert.equal(page.saved.length, 1)

  page.state.alive = false
  page.show(turn(["q9"], [p("a9")]))
  await page.pass(5000)
  assert.equal(page.saved.length, 1)

})

/* ---------- worker ---------- */

const ORIGIN = "https://gemini.google.com/*"

const ID = "0123456789abcdef"

const store = (world, words, extra = {}) =>
  world.toWorker({
    type: "MINDBRIDGE_STORE_CHAT",
    generation: 0,
    chat: { platform: "gemini", conversationId: ID, title: "T", partial: true, messages: words.map((content, i) => ({ role: i % 2 ? "assistant" : "user", content })) },
    ...extra
  }, world.captureSender(`https://gemini.google.com/app/${ID}`))

test("the worker merges what the page shows, and keeps the partial mark right", async () => {

  const world = createWorld({}, { granted: [ORIGIN] })

  const saved = () => world.store.mindbridge_chats[0]

  assert.equal((await store(world, ["q2", "a2"])).ok, true)
  assert.equal(saved().partial, true)

  await store(world, ["q2", "a2", "q3", "a3"])
  await store(world, ["q3", "a3"])
  assert.deepEqual(texts(saved()), ["q2", "a2", "q3", "a3"])

  const full = (extra) => store(world, [], { chat: { platform: "gemini", conversationId: ID, title: "T", messages: ["q1", "a1", "q2", "a2", "q3", "a3"].map((content, i) => ({ role: i % 2 ? "assistant" : "user", content })) }, ...extra })

  await full({ missing: true })
  assert.equal(saved().partial, true, "something couldn't be read")

  await full()
  assert.equal(texts(saved()).length, 6)
  assert.equal(Object.hasOwn(saved(), "partial"), false)

})

test("a site that is off can't save, ask or restore", async () => {

  const world = createWorld()

  assert.equal((await store(world, ["q", "a"])).ok, false)
  assert.deepEqual(world.keys(), [])

  const from = world.captureSender(`https://gemini.google.com/app/${ID}`)

  for (const type of ["MINDBRIDGE_BEGIN_CAPTURE", "MINDBRIDGE_IS_DELETED", "MINDBRIDGE_RESTORE_CHAT"])
    assert.equal((await world.toWorker({ type, platform: "gemini", conversationId: ID }, from)).ok, false, type)

})

test("a deleted Gemini chat stays deleted until the user restores it", async () => {

  const world = createWorld({}, { granted: [ORIGIN] })

  await store(world, ["q", "a"])
  await world.popup({ type: "MINDBRIDGE_DELETE_CHAT", platform: "gemini", conversationId: ID })

  assert.equal((await store(world, ["q", "a"])).result.deleted, true)
  assert.deepEqual(world.keys(), [])

})
