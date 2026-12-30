/* =========================================
Generic engine core tests (P1)
src/generic/engine.js on descriptors only

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const { loadTools, loadAll, ROOT } = require("./fixtures-loader")
const { h, text, createDocument, getComputedStyle } = require("./fake-dom")

const { Descriptor } = loadTools()

vm.runInThisContext(fs.readFileSync(path.join(ROOT, "src/generic/engine.js"), "utf8"), { filename: "src/generic/engine.js" })

const Engine = globalThis.MindBridgeEngine

const ON = { siteEnabled: true, siteNames: ["ChatGPT", "Claude"], platform: "synthetic" }

const CHAT_PATH = "/c/00000000-0000-0000-0000-000000000001"

const pageOf = (body, { path: p = CHAT_PATH, title = "Topic - ChatGPT" } = {}) => ({
  tree: Descriptor.describe(body, { getComputedStyle, document: createDocument(body) }),
  page: { path: p, title, viewport: { w: 1280, h: 800 } }
})

const run = (body, page, options = ON) => Engine.analyze(pageOf(body, page), options)

// a message bubble; role via T1 (data attribute) unless overridden
const msg = (content, { role, attrs = {}, children = [] } = {}) =>
  h("div", { attrs: { class: "turn", ...(role ? { "data-message-author-role": role } : {}), ...attrs } },
    ...children, ...(content === null ? [] : [h("p", {}, text(content))]))

const chat = (...messages) => h("body", {}, h("main", {}, ...messages))

const roles = (result) => result.detection.preview?.roles

/* ---------- fixtures ---------- */

test("fixture matrix: engine output matches every fixture's expected results", () => {

  for (const { relative, fixture } of loadAll()) {

    const result = Engine.analyze(fixture, ON)
    const e = fixture.expected
    const conv = result.conversation

    assert.equal(result.detection.eligible, e.eligible, `${relative}: eligible`)
    assert.equal(conv ? conv.messages.length : 0, e.messageCount, `${relative}: messageCount`)
    assert.deepEqual(conv ? conv.messages.map(m => m.role) : [], e.roles, `${relative}: roles`)
    assert.equal(conv ? conv.conversationId : null, e.conversationId, `${relative}: conversationId`)
    assert.equal(conv ? conv.title : null, e.title, `${relative}: title`)

  }

})

test("negative fixtures: zero eligible", () => {

  const negatives = loadAll().filter(f => f.fixture.expected.eligible === false)

  assert.ok(negatives.length >= 1)

  for (const { relative, fixture } of negatives)
    assert.equal(Engine.analyze(fixture, ON).detection.eligible, false, relative)

})

/* ---------- safety ---------- */

test("invalid input fails safely, without throwing", () => {

  for (const input of [null, {}, { tree: null }, { tree: { format: "x" } }, "page"]) {
    const result = Engine.analyze(input, ON)
    assert.equal(result.conversation, null)
    assert.equal(result.detection.eligible, false)
    assert.deepEqual(result.detection.failed, ["input"])
  }

})

test("G1: nothing is eligible unless the caller says the site is enabled", () => {

  const body = chat(msg("Question here?", { role: "user" }), msg("Answer here, longer.", { role: "assistant" }))

  for (const options of [undefined, {}, { siteEnabled: "yes" }, { ...ON, siteEnabled: false }]) {
    const result = Engine.analyze(pageOf(body), options)
    assert.equal(result.detection.eligible, false)
    assert.ok(result.detection.failed.includes("G1"))
    assert.equal(result.conversation, null)
  }

})

test("the engine is pure: no input mutation, no browser or extension APIs", () => {

  const input = pageOf(chat(msg("Question here?", { role: "user" }), msg("Answer here, longer.", { role: "assistant" })))
  const before = structuredClone(input)

  Engine.analyze(input, ON)
  assert.deepEqual(input, before)

  const code = fs.readFileSync(path.join(ROOT, "src/generic/engine.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")

  assert.doesNotMatch(code, /\bchrome\.|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendMessage|postMessage|localStorage|sessionStorage|indexedDB|\bdocument\.|\bwindow\.|console\./)

})

/* ---------- discovery ---------- */

test("S1 region found without any composer", () => {

  const body = h("body", {},
    h("div", { attrs: { role: "log" } },
      msg("Question here?", { role: "user" }),
      msg("Answer here, longer.", { role: "assistant" })))

  const result = run(body)

  assert.equal(result.detection.eligible, true)
  assert.match(result.detection.reasons[0], /S1/)
  assert.deepEqual(roles(result), ["user", "assistant"])

})

test("composer proximity doesn't override a better transcript elsewhere", () => {

  const body = h("body", {},
    h("main", { attrs: { role: "log" } },
      msg("Question here?", { role: "user" }),
      msg("Answer here, longer.", { role: "assistant" })),
    h("div", { style: { overflowY: "auto" }, scroll: { top: 0, height: 900, client: 300 }, rect: [0, 600, 1280, 300] },
      h("p", { attrs: { class: "tip" } }, text("Tip one is here")),
      h("p", { attrs: { class: "tip" } }, text("Tip two is here")),
      h("textarea", {})))

  const result = run(body)

  assert.equal(result.detection.eligible, true)
  assert.deepEqual(result.conversation.messages.map(m => m.content), ["Question here?", "Answer here, longer."])

})

test("a sidebar of conversation links is never chosen", () => {

  const body = h("body", {},
    h("nav", {},
      ...Array.from({ length: 6 }, (_, i) => h("a", { attrs: { class: "item" } }, text(`Old chat title ${i}`)))),
    h("main", {},
      msg("Question here?", { role: "user" }),
      msg("Answer here, longer.", { role: "assistant" })))

  const result = run(body)

  assert.equal(result.detection.eligible, true)
  assert.deepEqual(roles(result), ["user", "assistant"])

})

test("two close unrelated candidates are ambiguous: not eligible (G7)", () => {

  const log = () => h("div", { attrs: { role: "log" } },
    msg("Question here?", { role: "user" }),
    msg("Answer here, longer.", { role: "assistant" }))

  const result = run(h("body", {}, log(), log()))

  assert.equal(result.detection.eligible, false)
  assert.deepEqual(result.detection.failed, ["G7"])
  assert.equal(result.conversation, null)

})

test("column-reverse transcripts are put back in conversation order", () => {

  const body = h("body", {},
    h("main", { style: { display: "flex", flexDirection: "column-reverse" } },
      msg("Second: the answer.", { role: "assistant" }),
      msg("First: the question?", { role: "user" })))

  const result = run(body)

  assert.deepEqual(result.conversation.messages.map(m => m.role), ["user", "assistant"])

})

test("column-reverse: decided on the messages' container, the same after deduplication", () => {

  // messages are the reversed container's own children: corrected,
  // also when a deeper candidate shares the message set
  const direct = run(h("body", {},
    h("main", { style: { display: "flex", flexDirection: "column-reverse" } },
      msg("Second: the answer.", { role: "assistant" }),
      msg("First: the question?", { role: "user" }))))

  assert.deepEqual(direct.conversation.messages.map(m => m.content), ["First: the question?", "Second: the answer."])

  // a reversed ancestor whose only child is a wrapper doesn't reorder
  // the wrapper's children (scroll-anchoring layout): DOM order kept,
  // whether the region is the ancestor or the wrapper
  const anchored = (userClass) => h("body", {},
    h("main", { style: { display: "flex", flexDirection: "column-reverse" } },
      h("div", {},
        msg("First: the question?", { role: "user", attrs: { class: userClass } }),
        msg("Second: the answer.", { role: "assistant" }))))

  for (const userClass of ["turn", "turn-user"]) {
    const result = run(anchored(userClass))
    assert.equal(result.detection.eligible, true, userClass)
    assert.deepEqual(result.conversation.messages.map(m => m.content), ["First: the question?", "Second: the answer."], userClass)
  }

})

/* ---------- segmentation ---------- */

test("one giant block is not split into messages", () => {

  const body = h("body", {}, h("main", {}, h("div", {}, text("User: hi. Assistant: hello. User: thanks."))))

  const result = run(body)

  assert.equal(result.detection.eligible, false)
  assert.equal(result.conversation, null)

})

test("many tiny fragments lower confidence", () => {

  const normal = run(chat(msg("Question here?", { role: "user" }), msg("Answer here, longer.", { role: "assistant" })))
  const tiny = run(chat(msg("a", { role: "user" }), msg("b", { role: "assistant" }), msg("c", { role: "user" }), msg("d", { role: "assistant" })))

  assert.ok(tiny.detection.confidence < normal.detection.confidence)
  assert.ok(tiny.detection.reasons.includes("segmentation anomaly"))

})

/* ---------- roles ---------- */

test("T1: role-word attributes decide; human/model map to user/assistant", () => {

  const result = run(chat(
    msg("Question here?", { attrs: { "data-author": "human" } }),
    msg("Answer here, longer.", { attrs: { "data-author": "model" } }),
    msg("Tool output here.", { attrs: { "data-author": "tool" } })
  ))

  assert.deepEqual(roles(result), ["user", "assistant", "tool"])

})

test("T2: author labels decide when there is no T1", () => {

  const sr = (label) => h("span", { style: { position: "absolute" }, rect: [0, 0, 1, 1] }, text(label))

  const result = run(chat(
    msg("Question here?", { children: [sr("You said")] }),
    msg("Answer here, longer.", { attrs: { "aria-label": "Assistant" } })
  ))

  assert.equal(result.detection.eligible, true)
  assert.deepEqual(roles(result), ["user", "assistant"])
  assert.equal(result.conversation.messages[0].content, "Question here?", "the label is not content")

})

test("T1 conflict and T2 conflict give unknown", () => {

  const result = run(chat(
    msg("Mixed one here.", { attrs: { "data-author": "user", "data-role": "assistant" } }),
    msg("Mixed two here.", { attrs: { "aria-label": "You" }, children: [h("h3", {}, text("Claude"))] })
  ))

  assert.deepEqual(roles(result), ["unknown", "unknown"])
  assert.equal(result.detection.eligible, false)

})

test("a single structural cue (T3-like) is not evidence: unknown", () => {

  const result = run(chat(
    msg("Question here?", { children: [h("button", { attrs: { "aria-label": "Xxxx" } })] }),
    msg("Answer here, longer.", { children: [h("button", { attrs: { "aria-label": "Xxxxxxxxxx" } })] })
  ))

  assert.deepEqual(roles(result), ["unknown", "unknown"])

})

test("perfect alternation without T1-T3 evidence: all unknown, not eligible (G4)", () => {

  const result = run(chat(
    msg("Question here?"), msg("Answer here, longer."),
    msg("Question two here?"), msg("Answer two, longer.")
  ))

  assert.deepEqual(roles(result), ["unknown", "unknown", "unknown", "unknown"])
  assert.ok(result.detection.failed.includes("G4"))
  assert.equal(result.conversation, null)

})

test("unknown share above the ceiling: not eligible (G5)", () => {

  // 1 of 4 unknown = 25%, above the 20% ceiling
  const result = run(chat(
    msg("Question here?", { role: "user" }),
    msg("Answer here, longer.", { role: "assistant" }),
    msg("Unattributed text one."),
    msg("Question two here?", { role: "user" })
  ))

  assert.deepEqual(result.detection.failed, ["G5"])
  assert.equal(result.detection.preview.roles[2], "unknown", "unknown kept in place, not guessed")

})

test("G5: exactly 20% unknown is not under the ceiling: not eligible", () => {

  // 1 of 5 unknown = 20%; architecture 8.1 requires strictly under
  const result = run(chat(
    msg("Question here?", { role: "user" }),
    msg("Answer here, longer.", { role: "assistant" }),
    msg("Unattributed text one."),
    msg("Question two here?", { role: "user" }),
    msg("Answer two, longer.", { role: "assistant" })
  ))

  assert.deepEqual(result.detection.failed, ["G5"])
  assert.equal(result.conversation, null)

})

test("T1: decorative data-* values are not role evidence", () => {

  const decorated = (content, attrs) =>
    msg(content, { children: [h("span", { attrs }, text("x"))] })

  // data-icon="bot" inside a user message must not flip it to assistant
  const flipped = run(chat(
    msg("Question here?", { role: "user", children: [h("span", { attrs: { "data-icon": "bot" } }, text("x"))] }),
    msg("Answer here, longer.", { role: "assistant" }),
    msg("Question two here?", { role: "user" }),
    msg("Answer two, longer.", { role: "assistant" })
  ))

  assert.deepEqual(roles(flipped), ["user", "assistant", "user", "assistant"])

  // a decorative value alone is no evidence: unknown, never assistant
  const bare = run(chat(
    decorated("Question here?", { "data-icon": "bot" }),
    msg("Answer here, longer.", { role: "assistant" }),
    msg("Question two here?", { role: "user" }),
    msg("Answer two, longer.", { role: "assistant" })
  ))

  assert.equal(roles(bare)[0], "unknown")
  assert.equal(bare.detection.eligible, false)

  // data-theme="system" inside an assistant message doesn't conflict
  const themed = run(chat(
    msg("Question here?", { role: "user" }),
    msg("Answer here, longer.", { role: "assistant", children: [h("div", { attrs: { "data-theme": "system" } }, text("code"))] })
  ))

  assert.deepEqual(roles(themed), ["user", "assistant"])
  assert.equal(themed.detection.eligible, true)

})

/* ---------- extraction ---------- */

test("extraction: code, lists, headings, tables and media placeholders; no URLs", () => {

  const answer = h("div", { attrs: { class: "turn", "data-message-author-role": "assistant" } },
    h("h2", {}, text("Steps")),
    h("ol", {}, h("li", {}, text("First")), h("li", {}, text("Second"))),
    h("ul", {}, h("li", {}, text("Point"))),
    h("pre", {}, text("let x = 1;\n  x++\n")),
    h("table", {},
      h("tr", {}, h("th", {}, text("A")), h("th", {}, text("B"))),
      h("tr", {}, h("td", {}, text("1")), h("td", {}, text("2")))),
    h("p", {}, text("See "), h("a", { attrs: { href: "https://example.com/x" } }, text("docs")), text(".")),
    h("img", { attrs: { src: "https://example.com/i.png" } })
  )

  const result = run(chat(msg("Question here?", { role: "user" }), answer))

  assert.equal(result.conversation.messages[1].content, [
    "## Steps", "1. First", "2. Second", "- Point",
    "```\nlet x = 1;\n  x++\n```",
    "| A | B |\n| 1 | 2 |",
    "See docs.", "[image]"
  ].join("\n"))

  assert.doesNotMatch(JSON.stringify(result), /https?:/)

})

test("extraction: hidden, aria-hidden, visually-hidden and controls are excluded", () => {

  const answer = msg("Visible answer here.", {
    role: "assistant",
    children: [
      h("div", { style: { display: "none" } }, text("HIDDEN")),
      h("div", { attrs: { "aria-hidden": "true" } }, text("ARIAHIDDEN")),
      h("span", { style: { position: "absolute" }, rect: [0, 0, 1, 1] }, text("SRONLY")),
      h("button", {}, text("BUTTON")),
      h("div", { attrs: { role: "menu" } }, text("MENU")),
      h("div", { attrs: { role: "tooltip" } }, text("TOOLTIP"))
    ]
  })

  const content = run(chat(msg("Question here?", { role: "user" }), answer)).conversation.messages[1].content

  assert.equal(content, "Visible answer here.")

})

test("extraction: UI chrome repeated across most messages is stripped", () => {

  const withChrome = (content, role) =>
    msg(content, { role, children: [h("span", {}, text("Copy"))] })

  const result = run(chat(
    withChrome("Question here?", "user"),
    withChrome("Answer here, longer.", "assistant"),
    withChrome("Question two here?", "user"),
    withChrome("Answer two, longer.", "assistant")
  ))

  assert.ok(result.conversation.messages.every(m => !m.content.includes("Copy")))
  assert.equal(result.conversation.messages[0].content, "Question here?")

})

/* ---------- privacy gates ---------- */

test("G2: password, payment or credential fields in the region: not eligible", () => {

  const fields = [
    h("input", { attrs: { type: "password" } }),
    h("input", { attrs: { type: "text", autocomplete: "cc-number" } }),
    h("form", {}, h("input", { attrs: { type: "email" } }))
  ]

  for (const field of fields) {
    const result = run(chat(msg("Question here?", { role: "user" }), msg("Answer here, longer.", { role: "assistant" }), field))
    assert.ok(result.detection.failed.includes("G2"))
    assert.equal(result.conversation, null)
  }

})

test("G2: an editor surface is not a transcript", () => {

  const body = h("body", {},
    h("main", { attrs: { contenteditable: "true" } },
      msg("Question here?", { role: "user" }),
      msg("Answer here, longer.", { role: "assistant" })))

  assert.equal(run(body).detection.eligible, false)

})

/* ---------- identity and title ---------- */

test("G6: no ID-like path segment is provisional and not eligible", () => {

  const result = run(chat(msg("Question here?", { role: "user" }), msg("Answer here, longer.", { role: "assistant" })), { path: "/" })

  assert.deepEqual(result.detection.failed, ["G6"])
  assert.equal(result.detection.preview.provisional, true)
  assert.equal(result.conversation, null)

})

test("conversation ID heuristics on sample paths", () => {

  const cases = {
    "/c/00000000-0000-0000-0000-000000000001": "00000000-0000-0000-0000-000000000001",
    "/chat/aaaAAA0000001": "aaaAAA0000001",
    "/app/0a1b2c3d4e5f": "0a1b2c3d4e5f",
    "/g/aaaaaaaa0001/c/bbbbbbbb0002": "bbbbbbbb0002",
    "/x/aaaa0000aa?q=bbbb1111bb#cccc2222cc": "aaaa0000aa",
    "/": null,
    "/settings/profile": null,
    "/c/short1": null,
    "/c/onlyletterslong": null
  }

  for (const [p, id] of Object.entries(cases))
    assert.equal(Engine.conversationIdOf(p), id, p)

})

test("title: site-name suffix removed; else first user message; else Untitled", () => {

  const messages = [{ role: "assistant", content: "Hi" }, { role: "user", content: "x".repeat(80) }]

  assert.equal(Engine.titleOf("Topic - ChatGPT", ["ChatGPT"], messages), "Topic")
  assert.equal(Engine.titleOf("Claude", ["Claude"], messages), "x".repeat(60))
  assert.equal(Engine.titleOf("", [], messages), "x".repeat(60))
  assert.equal(Engine.titleOf("Topic - Other", ["ChatGPT"], []), "Topic - Other")
  assert.equal(Engine.titleOf("", [], []), "Untitled")

})

/* ---------- Claude-shaped structure (from a sanitized recording) ---------- */

// Synthetic replica of the recorded claude.ai structure: a feed with a
// note paragraph and the turn list; the list holds a visually-hidden
// control, aria-hidden spacers and the turns. Each turn wrapper states its author in a data-* attribute
// whose name has no "role"/"author" part; some turns carry one extra
// optional data-* attribute. No real text or attribute names.
const turn = (author, content, extra = {}) =>
  h("div", { attrs: { "data-index": "1", "data-testid": "chat-turn", "data-chat-from": author, ...extra } },
    h("div", { role: "article" },
      h("div", { attrs: { "data-kind": author === "human" ? "UserMessage" : "AssistantMessage" } },
        h("p", {}, text(content)))))

const claudeLike = (turns) => h("body", {},
  h("main", {},
    h("div", { role: "feed" },
      h("p", {}, text("Earlier messages are not shown here.")),
      h("div", {},
        h("button", { style: { position: "absolute" }, rect: [0, 0, 1, 1] }, text("Jump to the latest")),
        h("div", { attrs: { "aria-hidden": "true", "data-testid": "spacer" } }),
        ...turns,
        h("div", { attrs: { "aria-hidden": "true", "data-testid": "spacer" } })))))

const FIVE = () => [
  turn("assistant", "First answer text, long enough."),
  turn("human", "Second turn question?", { "data-edited": "yes" }),
  turn("assistant", "Third turn answer text here."),
  turn("human", "Fourth turn question?"),
  turn("assistant", "Fifth turn, the latest answer.", { "data-last-message": "yes" })
]

test("Claude-shaped page: role on the turn element itself; all turns kept (G4/G5 pass)", () => {

  const result = run(claudeLike(FIVE()), { title: "Topic - Claude" })

  assert.equal(result.detection.eligible, true, result.detection.failed.join(","))
  assert.deepEqual(roles(result), ["assistant", "user", "assistant", "user", "assistant"])
  assert.match(result.detection.reasons.find(r => r.startsWith("roles:")), /^roles: T1,T1,T1,T1,T1$/)

})

test("a last turn with an extra optional attribute is not dropped", () => {

  // exact grouping kept only the 3 identical turns and dropped the
  // structurally different last one
  const result = run(claudeLike(FIVE()), { title: "Topic - Claude" })

  assert.equal(result.conversation.messages.length, 5)
  assert.equal(result.conversation.messages[4].content, "Fifth turn, the latest answer.")
  assert.ok(!result.detection.reasons.some(r => r.startsWith("role-bearing items outside")))

})

test("structural variation: turns with optional attributes and class tokens group together", () => {

  // one optional attribute or class token per turn: similar to the
  // group's first turn (Jaccard 0.8)
  const varied = [
    turn("human", "Question one is here?"),
    turn("human", "Question zero is here?", { class: "a" }),
    turn("assistant", "Answer one is here, longer.", { "data-state": "done" }),
    turn("human", "Question two is here?", { "data-edited": "yes" }),
    turn("assistant", "Answer two is here, longer.")
  ]

  const result = run(claudeLike(varied), { title: "Topic - Claude" })

  assert.equal(result.detection.eligible, true)
  assert.equal(result.conversation.messages.length, 5)
  assert.deepEqual(roles(result), ["user", "user", "assistant", "user", "assistant"])

  // beyond the threshold (two extra parts on a small signature): not
  // grouped, so no message list is guessed at this level
  const tooVaried = [
    turn("human", "Question one is here?", { class: "a b" }),
    turn("assistant", "Answer one is here, longer.", { "data-state": "done" }),
    turn("human", "Question two is here?", { "data-edited": "yes", "data-x": "1" }),
    turn("assistant", "Answer two is here, longer.")
  ]

  assert.equal(run(claudeLike(tooVaried), { title: "Topic - Claude" }).detection.eligible, false)

})

test("a role-bearing item left outside the message span is reported and penalized", () => {

  const turns = [
    turn("human", "Question one is here?"),
    turn("assistant", "Answer one is here, longer."),
    turn("human", "Question two is here?"),
    turn("assistant", "Answer two is here, longer.")
  ]

  // the same dissimilar trailing item, with and without its own role word
  const trailing = (author) =>
    h("section", { attrs: { class: "x y z", "data-chat-from": author, "data-other": "1" } }, text("A structurally different trailing item."))

  // a third, unrelated item so the trailing one isn't a second message kind
  const note = () => h("p", {}, text("A visible note before the turns."))

  const plain = run(claudeLike([note(), ...turns, trailing("footer")]), { title: "Topic - Claude" })
  const withRole = run(claudeLike([note(), ...turns, trailing("assistant")]), { title: "Topic - Claude" })

  assert.equal(plain.conversation.messages.length, 4)
  assert.equal(withRole.conversation.messages.length, 4)
  assert.ok(!plain.detection.reasons.some(r => r.startsWith("role-bearing items outside")))
  assert.ok(withRole.detection.reasons.includes("role-bearing items outside the message span: 1"))
  assert.ok(withRole.detection.reasons.includes("segmentation anomaly"))
  assert.ok(withRole.detection.confidence < plain.detection.confidence)

})

test("role words on the element itself only: descendants and non-role values are not evidence", () => {

  // the role word sits on a descendant under a non-role name: unknown
  const descendant = (content, author) =>
    h("div", { attrs: { class: "turn" } }, h("span", { attrs: { "data-chat-from": author } }, text(content)))

  const nested = run(chat(descendant("Question here?", "human"), descendant("Answer here, longer.", "assistant")))

  assert.deepEqual(roles(nested), ["unknown", "unknown"])
  assert.equal(nested.detection.eligible, false)

  // non-role-word values on the element itself: unknown
  const shaped = (content, kind) => h("div", { attrs: { class: "turn", "data-kind": kind } }, h("p", {}, text(content)))

  const kinds = run(chat(shaped("Question here?", "UserMessage"), shaped("Answer here, longer.", "AssistantMessage")))

  assert.deepEqual(roles(kinds), ["unknown", "unknown"])
  assert.equal(kinds.detection.eligible, false)

})

/* ---------- nested turns (each turn container holds a user + assistant pair) ---------- */

// a chat-site-shaped message: role on an h4 label inside, content after
const part = (role, content) =>
  h("div", {}, h("h4", { attrs: { "data-conversation-role": role } }, text(role === "user" ? "You said:" : "Reply said:")),
    h("div", {}, h("p", {}, text(content))))

// repeated turn container -> single wrappers -> the pair's own parent
const turnBox = (n, ...parts) =>
  h("div", { attrs: { "data-chat-turn": "" } },
    h("div", { attrs: { "data-turn-key": "" } },
      h("div", { attrs: { "data-turn-state": "" } }, h("div", {}, ...parts))))

const pair = (n) => [part("user", `Question number ${n} here?`), part("assistant", `Answer number ${n}, somewhat longer.`)]

const thread = (turns, style) =>
  h("body", {}, h("main", {}, h("div", { attrs: { role: "region" } }, h("div", style ? { style } : {}, ...turns))))

test("nested turns: repeated turn containers are split into their user and assistant messages", () => {

  const result = run(thread([turnBox(1, ...pair(1)), turnBox(2, ...pair(2)), turnBox(3, ...pair(3))]))

  assert.equal(result.detection.eligible, true, result.detection.failed.join(","))
  assert.deepEqual(roles(result), ["user", "assistant", "user", "assistant", "user", "assistant"])
  assert.ok(result.conversation.messages[2].content.includes("Question number 2 here?"))
  assert.ok(result.detection.reasons.includes("nested turns: 3"))
  assert.ok(result.detection.gates.G7)

})

test("nested turns: an incomplete last turn is kept as its own message", () => {

  const result = run(thread([turnBox(1, ...pair(1)), turnBox(2, ...pair(2)), turnBox(3, part("user", "Question number 3 here?"))]))

  assert.deepEqual(roles(result), ["user", "assistant", "user", "assistant", "user"])
  assert.equal(result.detection.eligible, true, result.detection.failed.join(","))

})

test("nested turns: unlabelled items inside a turn are kept (unknown), not dropped", () => {

  const extra = () => h("div", {}, h("p", {}, text("Unlabelled block in between")))

  const turns = [1, 2, 3].map(n => { const [u, a] = pair(n); return turnBox(n, u, extra(), a) })

  const result = run(thread(turns))

  assert.equal(result.detection.preview.messageCount, 9)
  assert.deepEqual(roles(result), ["user", "unknown", "assistant", "user", "unknown", "assistant", "user", "unknown", "assistant"])
  assert.equal(result.detection.eligible, false)
  assert.ok(result.detection.failed.includes("G5"))

})

test("nested turns: an ambiguous turn leaves the list unsplit (not eligible)", () => {

  // the third turn's roles sit in one item next to an unlabelled
  // sibling: no clean split, so no turn is expanded
  const ambiguous = turnBox(3, h("div", {}, h("p", {}, text("Unlabelled block before"))), h("div", {}, ...pair(3)))

  const result = run(thread([turnBox(1, ...pair(1)), turnBox(2, ...pair(2)), ambiguous]))

  assert.equal(result.detection.eligible, false)
  assert.equal(result.conversation, null)
  assert.ok(!result.detection.reasons.some(r => r.startsWith("nested turns")))

})

test("nested turns: a single grouped turn is not treated as a repeated turn list", () => {

  const result = run(thread([turnBox(1, ...pair(1)), h("div", {}, h("p", {}, text("Footer note under the thread")))]))

  assert.ok(!result.detection.reasons.some(r => r.startsWith("nested turns")))

})

test("nested turns: a column-reverse turn list keeps each pair in order", () => {

  const result = run(thread([turnBox(2, ...pair(2)), turnBox(1, ...pair(1))], { display: "flex", flexDirection: "column-reverse" }))

  assert.equal(result.detection.eligible, true, result.detection.failed.join(","))
  assert.deepEqual(result.conversation.messages.map(m => m.content.includes("number 1")), [true, true, false, false])
  assert.deepEqual(roles(result), ["user", "assistant", "user", "assistant"])

})

test("nested turns: slight structural differences between sibling turns still group", () => {

  // an optional data-* attribute and an extra wrapper on one turn
  const varied = h("div", { attrs: { "data-chat-turn": "", "data-turn-state": "" } },
    h("div", { attrs: { "data-turn-key": "" } }, h("div", {}, h("div", {}, ...pair(2)))))

  const result = run(thread([turnBox(1, ...pair(1)), varied, turnBox(3, ...pair(3))]))

  assert.equal(result.detection.eligible, true, result.detection.failed.join(","))
  assert.deepEqual(roles(result), ["user", "assistant", "user", "assistant", "user", "assistant"])
  assert.ok(result.detection.reasons.includes("nested turns: 3"))

})

test("nested turns: decorative data-icon=\"bot\" inside a user message is still not evidence", () => {

  const decorated = h("div", {},
    h("h4", { attrs: { "data-conversation-role": "user" } }, text("You said:")),
    h("span", { attrs: { "data-icon": "bot" } }, text("x")),
    h("div", {}, h("p", {}, text("Question number 1 here?"))))

  const result = run(thread([turnBox(1, decorated, pair(1)[1]), turnBox(2, ...pair(2)), turnBox(3, ...pair(3))]))

  assert.equal(result.detection.eligible, true, result.detection.failed.join(","))
  assert.deepEqual(roles(result), ["user", "assistant", "user", "assistant", "user", "assistant"])

})

test("nested turns: Claude-shaped pages (one role per turn) are not expanded", () => {

  const result = run(claudeLike(FIVE()), { title: "Topic - Claude" })

  assert.deepEqual(roles(result), ["assistant", "user", "assistant", "user", "assistant"])
  assert.ok(!result.detection.reasons.some(r => r.startsWith("nested turns")))

})

/* ---------- nested turns: one-labelled split levels (live [0,1] shape) ---------- */

// live-shaped turn: the reply's role label sits in an aria-hidden
// sibling, so the split level shows [user: 1 role, content: 0 roles]
const liveTurn = (n) => turnBox(n,
  part("user", `Question number ${n} here?`),
  h("div", { attrs: { "aria-hidden": "true" } }, h("h4", { attrs: { "data-conversation-role": "assistant" } }, text("Reply said:"))),
  h("div", {}, h("p", {}, text(`Answer number ${n}, somewhat longer.`))))

// truly ambiguous: both roles in one item beside a role-free item
const mixedTurn = (n) => turnBox(n, h("div", {}, h("p", {}, text("Unlabelled block before"))), h("div", {}, ...pair(n)))

const assertNoMergeNoDuplicates = (result) => {
  const messages = result.conversation ? result.conversation.messages : []
  for (const m of messages)
    assert.ok(!(m.content.includes("Question number") && m.content.includes("Answer number")), "user and assistant content merged")
  assert.equal(new Set(messages.map(m => m.content)).size, messages.length, "duplicate messages")
}

test("nested turns: a live-shaped [0,1] turn splits into its labelled message and an unknown one", () => {

  const result = run(thread([turnBox(1, ...pair(1)), liveTurn(2), turnBox(3, ...pair(3))]))

  assert.deepEqual(roles(result), ["user", "assistant", "user", "unknown", "user", "assistant"])
  assert.ok(result.detection.reasons.includes("nested turns: 3"))
  assert.equal(result.detection.eligible, true, result.detection.failed.join(","))
  assert.ok(result.conversation.messages[3].content.includes("Answer number 2"))
  assertNoMergeNoDuplicates(result)

})

test("nested turns: 3, 5, 10 and 20 turns with one live-shaped turn: nothing merged or duplicated", () => {

  for (const n of [3, 5, 10, 20]) {
    const turns = Array.from({ length: n }, (_, i) => i === 1 ? liveTurn(i) : turnBox(i, ...pair(i)))
    const result = run(thread(turns))
    assert.equal(result.detection.preview.messageCount, 2 * n, `${n} turns`)
    assert.equal(roles(result).filter(r => r === "unknown").length, 1, `${n} turns`)
    assert.ok(result.detection.reasons.includes(`nested turns: ${n}`), `${n} turns`)
    assert.equal(result.detection.eligible, true, `${n} turns: ${result.detection.failed.join(",")}`)
    assertNoMergeNoDuplicates(result)
  }

})

test("nested turns: exactly 1, 2 and 3 clean splits out of 3 turns (all-or-nothing)", () => {

  const cases = [
    [[turnBox(1, ...pair(1)), mixedTurn(2), mixedTurn(3)], false],
    [[turnBox(1, ...pair(1)), turnBox(2, ...pair(2)), mixedTurn(3)], false],
    [[turnBox(1, ...pair(1)), turnBox(2, ...pair(2)), turnBox(3, ...pair(3))], true]
  ]

  cases.forEach(([turns, expanded], i) => {
    const result = run(thread(turns))
    assert.equal(result.detection.reasons.includes("nested turns: 3"), expanded, `${i + 1} clean`)
    assert.equal(result.detection.eligible, expanded, `${i + 1} clean`)
    if (expanded) assert.equal(result.detection.preview.messageCount, 6)
    assertNoMergeNoDuplicates(result)
  })

})

test("nested turns: column-reverse with a live-shaped turn keeps order and pairs", () => {

  const result = run(thread([turnBox(3, ...pair(3)), liveTurn(2), turnBox(1, ...pair(1))], { display: "flex", flexDirection: "column-reverse" }))

  assert.deepEqual(roles(result), ["user", "assistant", "user", "unknown", "user", "assistant"])
  assert.deepEqual(result.conversation.messages.map(m => /number (\d)/.exec(m.content)[1]), ["1", "1", "2", "2", "3", "3"])
  assertNoMergeNoDuplicates(result)

})

test("nested turns: an incomplete turn next to an ambiguous turn", () => {

  // live-shaped neighbour: split, the incomplete turn kept as one message
  const live = run(thread([turnBox(1, ...pair(1)), liveTurn(2), turnBox(3, part("user", "Question number 3 here?"))]))

  assert.deepEqual(roles(live), ["user", "assistant", "user", "unknown", "user"])
  assert.equal(live.detection.eligible, false)
  assert.ok(live.detection.failed.includes("G5"))
  assertNoMergeNoDuplicates(live)

  // truly ambiguous neighbour: nothing is expanded, nothing eligible
  const mixed = run(thread([turnBox(1, ...pair(1)), mixedTurn(2), turnBox(3, part("user", "Question number 3 here?"))]))

  assert.ok(!mixed.detection.reasons.some(r => r.startsWith("nested turns")))
  assert.equal(mixed.detection.eligible, false)
  assertNoMergeNoDuplicates(mixed)

})
