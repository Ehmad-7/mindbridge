/* =========================================
Snippet builder + DevTools recorder tests

The BUILT snippet is run in a sandbox with
the fake DOM and a stub copy(), exactly as
it would run when pasted into a console.

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const path = require("node:path")
const { build, SOURCES, OUTPUT } = require("../tools/fixtures/build-snippet")
const { h, text, createDocument, getComputedStyle, FakeMutationObserver } = require("./fake-dom")
const { loadTools, ROOT } = require("./fixtures-loader")

const { Sanitize } = loadTools()

const SECRETS = ["Ahmad", "hunter2", "8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f", "abcDEF1234567", "Private", "streaming"]

const page = () => {

  const reply = text("Hello Ahmad, the password is hunter2.")

  const body = h("body", {},
    h("main", { attrs: { role: "main" } },
      h("div", { attrs: { "data-message-author-role": "user", "data-message-id": "abcDEF1234567" } },
        text("Private question from Ahmad")),
      h("div", { attrs: { "data-message-author-role": "assistant" } }, reply)
    )
  )

  const document = createDocument(body, { title: "Private chat - ChatGPT" })

  return { body, document, reply }

}

// Run the built snippet like a DevTools paste: page globals + copy()
// brokenClearTimeout: clearTimeout does nothing, to prove callbacks
// guard themselves instead of relying on being cancelled
const paste = ({ withCopy = true, location, brokenClearTimeout = false, textEncoder = false } = {}) => {

  const { body, document, reply } = page()

  const copied = []

  const logs = []

  const timers = []

  FakeMutationObserver.instances.length = 0

  const sandbox = {
    document,
    location: location || { pathname: "/c/8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f", hostname: "chatgpt.com" },
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle,
    MutationObserver: FakeMutationObserver,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: (id) => { if (!brokenClearTimeout && timers[id - 1]) timers[id - 1].fn = null },
    performance: { now: () => sandbox.__now },
    console: { log: (m) => logs.push(String(m)) },
    __now: 1000
  }

  if (withCopy) sandbox.copy = (value) => copied.push(value)

  if (textEncoder) sandbox.TextEncoder = TextEncoder

  sandbox.globalThis = sandbox

  vm.createContext(sandbox)

  vm.runInContext(build().code, sandbox, { filename: OUTPUT })

  const recorder = vm.runInContext("mindbridgeRecorder", sandbox)

  const runTimers = () => {
    const pending = timers.splice(0)
    pending.forEach(t => t.fn?.())
  }

  return { sandbox, recorder, copied, logs, body, document, reply, runTimers, timers }

}

const assertNoSecrets = (value, label) => {
  for (const secret of SECRETS)
    assert.ok(!String(value).includes(secret), `${label}: "${secret}" leaked`)
}

/* ---------- builder ---------- */

test("the builder produces a deterministic, syntactically valid snippet", () => {

  const a = build()
  const b = build()

  assert.equal(a.code, b.code)
  assert.equal(a.sha256, b.sha256)
  assert.doesNotThrow(() => new vm.Script(a.code))

  // every source, in order, and nothing machine-specific
  let last = -1
  for (const rel of SOURCES) {
    const at = a.code.indexOf(`// ---- ${rel} ----`)
    assert.ok(at > last, `${rel} included in order`)
    last = at
  }

  assert.ok(!a.code.includes(ROOT), "no absolute paths")
  assert.doesNotMatch(a.code, /\b20\d\d-\d\d-\d\dT/, "no build timestamp")

})

test("the builder fails clearly when a source is missing", () => {

  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "mindbridge-build-"))

  try {
    assert.throws(() => build({ root: tmp }), /missing source file src\/generic\/descriptor\.js/)
  }

  finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

})

test("the builder fails clearly on a syntax error in a source", () => {

  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "mindbridge-build-"))

  try {
    for (const rel of SOURCES) {
      fs.mkdirSync(path.join(tmp, path.dirname(rel)), { recursive: true })
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel))
    }
    fs.appendFileSync(path.join(tmp, "tools/fixtures/sanitize.js"), "\nconst = broken\n")
    assert.throws(() => build({ root: tmp }), /tools\/fixtures\/sanitize\.js has a syntax error/)
  }

  finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

})

test("the recorder sources contain no network, messaging or storage calls", () => {

  const forbidden = /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|chrome\.|browser\.|localStorage|sessionStorage|indexedDB|caches\.|document\.cookie|postMessage|\.value\b|\bimport\s*\(|importScripts|new\s+Image\b|\.src\s*=|navigator\.|window\.open|\.open\s*\(|BroadcastChannel|Worker\s*\(/

  for (const rel of SOURCES) {
    const code = fs.readFileSync(path.join(ROOT, rel), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "")
    assert.doesNotMatch(code, forbidden, rel)
  }

})

/* ---------- snapshot ---------- */

test("snapshot copies one sanitized, valid page fixture", () => {

  const { recorder, copied, logs } = paste()

  const summary = recorder.snapshot()

  assert.equal(summary.ok, true)
  assert.equal(summary.kind, "page")
  assert.equal(copied.length, 1)

  const fixture = JSON.parse(copied[0])

  assert.deepEqual(Sanitize.isSanitized(fixture), { ok: true, problems: [] })
  assert.equal(fixture.kind, "page")
  assert.equal(fixture.meta.site, "chatgpt.com")
  assert.equal(fixture.meta.synthetic, false)
  assert.deepEqual(fixture.expected, Sanitize.emptyExpected())
  assert.equal(fixture.page.title, "Xxxxxxx xxxx - ChatGPT")
  assert.match(fixture.page.path, /^\/c\/[0-9a-f-]{36}$/)

  assertNoSecrets(copied[0], "clipboard")
  assertNoSecrets(logs.join("\n"), "console")
  assertNoSecrets(JSON.stringify(summary), "return value")

})

/* ---------- replay ---------- */

test("replay records ordered frames from mutations and manual frames", () => {

  const { sandbox, recorder, copied, reply, runTimers } = paste()

  recorder.startReplay()
  assert.equal(recorder.recording, true)

  // streaming: the reply grows, the observer fires, debounce elapses
  const observer = FakeMutationObserver.instances[0]

  sandbox.__now = 1400
  reply.data += " Still streaming"
  observer.trigger()
  observer.trigger()                     // coalesced by the debounce
  runTimers()

  // SPA navigation, then a manual frame
  sandbox.__now = 2600
  sandbox.location.pathname = "/c/0a1b2c3d4e5f60718293a4b5c6"
  recorder.frame()

  const summary = recorder.stopReplay()

  assert.equal(recorder.recording, false)
  assert.equal(observer.target, null, "observer disconnected")
  assert.equal(summary.kind, "replay")
  assert.equal(summary.frames, 3)

  const fixture = JSON.parse(copied[0])

  assert.ok(Sanitize.isSanitized(fixture).ok)
  assert.deepEqual(fixture.frames.map(f => f.t), [0, 400, 1600])
  assert.notEqual(fixture.frames[2].path, fixture.frames[0].path, "navigation recorded")
  assert.match(fixture.frames[2].path, /^\/c\/[0-9a-f]{26}$/)

  // streamed text grew in the second frame (shape only)
  const lastText = (f) => JSON.stringify(f.tree).length
  assert.ok(lastText(fixture.frames[1]) > lastText(fixture.frames[0]))

  assertNoSecrets(copied[0], "replay clipboard")

})

test("replay stops adding frames at maxFrames and can be cancelled", () => {

  const { recorder, copied } = paste()

  recorder.startReplay()
  for (let i = 0; i < 80; i++) recorder.frame()

  const summary = recorder.stopReplay()
  assert.equal(summary.frames, 60)

  recorder.startReplay()
  recorder.frame()
  // (sandbox objects come from another realm: compare fields)
  const cancelled = recorder.cancelReplay()
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.discarded, true)
  assert.equal(recorder.recording, false)
  assert.equal(copied.length, 1, "a cancelled replay is never copied")

})

test("snapshot and replay calls are rejected in the wrong state", () => {

  const { recorder } = paste()

  assert.throws(() => recorder.stopReplay(), /no replay is running/)
  assert.throws(() => recorder.frame(), /no replay is running/)

  recorder.startReplay()
  assert.throws(() => recorder.startReplay(), /already running/)
  assert.throws(() => recorder.snapshot(), /replay is running/)
  recorder.cancelReplay()

})

/* ---------- refusals ---------- */

test("refuses when DevTools copy() is unavailable", () => {

  const { recorder, logs } = paste({ withCopy: false })

  assert.throws(() => recorder.snapshot(), /copy\(\) is not available/)
  assertNoSecrets(logs.join("\n"), "console")

})

test("refuses to copy when isSanitized fails, without echoing values", () => {

  const { sandbox, recorder, copied } = paste()

  vm.runInContext(
    "MindBridgeSanitize.isSanitized = () => ({ ok: false, problems: ['$.tree.root: text is not sanitized'] })",
    sandbox
  )

  assert.throws(
    () => recorder.snapshot(),
    error => /did not pass isSanitized; nothing was copied/.test(error.message) && SECRETS.every(s => !error.message.includes(s))
  )

  assert.equal(copied.length, 0)

})

test("refuses to copy when sanitization throws", () => {

  const { sandbox, recorder, copied } = paste()

  vm.runInContext(
    "MindBridgeSanitize.sanitize = () => { throw new MindBridgeSanitize.SanitizeError('x', ['$.page: bad']) }",
    sandbox
  )

  assert.throws(() => recorder.snapshot(), /sanitization failed; nothing was copied/)
  assert.equal(copied.length, 0)

})

test("refuses to copy when the sanitized fixture fails validation", () => {

  const { sandbox, recorder, copied } = paste()

  vm.runInContext(
    "MindBridgeSanitize.validateFixture = () => ({ ok: false, errors: ['$.tree: invalid'] })",
    sandbox
  )

  assert.throws(() => recorder.snapshot(), /refused/)
  assert.equal(copied.length, 0)

})

test("the recorder refuses to load without the descriptor and sanitizer", () => {

  const sandbox = { console }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  assert.throws(
    () => vm.runInContext(fs.readFileSync(path.join(ROOT, "tools/fixtures/recorder.js"), "utf8"), sandbox),
    /use the built snippet/
  )

})

/* =========================================
Audit regressions: recorder state handling
========================================= */

test("a failed first frame leaves the recorder idle, not stuck running", () => {

  const { recorder, document } = paste()

  const { body, documentElement } = document
  document.body = null
  document.documentElement = null

  assert.throws(() => recorder.startReplay(), /root must be an Element/)
  assert.equal(recorder.recording, false)

  document.body = body
  document.documentElement = documentElement

  assert.equal(recorder.startReplay().ok, true)
  assert.equal(recorder.recording, true)

})

test("startReplay refuses immediately when copy() is unavailable", () => {

  const { recorder } = paste({ withCopy: false })

  assert.throws(() => recorder.startReplay(), /copy\(\) is not available/)
  assert.equal(recorder.recording, false)

})

test("a refused stopReplay copies nothing and discards the replay", () => {

  const { sandbox, recorder, copied } = paste()

  recorder.startReplay()

  vm.runInContext(
    "MindBridgeSanitize.isSanitized = () => ({ ok: false, problems: ['$: forced'] })",
    sandbox
  )

  assert.throws(() => recorder.stopReplay(), /nothing was copied/)
  assert.equal(copied.length, 0)
  assert.equal(recorder.recording, false, "raw frames are not kept after a refusal")
  assert.throws(() => recorder.stopReplay(), /no replay is running/)

})

test("cancel and stop: each call is checked once, in order", () => {

  const { recorder, copied } = paste()

  const none = recorder.cancelReplay()
  assert.equal(none.discarded, false, "nothing to cancel")

  recorder.startReplay()
  const first = recorder.cancelReplay()
  const second = recorder.cancelReplay()
  assert.equal(first.discarded, true)
  assert.equal(second.discarded, false)
  assert.throws(() => recorder.stopReplay(), /no replay is running/)
  assert.equal(copied.length, 0)

  recorder.startReplay()
  const stopped = recorder.stopReplay()
  assert.equal(stopped.frames, 1)
  assert.equal(copied.length, 1)
  assert.equal(recorder.recording, false)

})

test("a debounce timer pending at stop never adds a frame or copies again", () => {

  const { recorder, copied, runTimers } = paste()

  recorder.startReplay()
  FakeMutationObserver.instances[0].trigger()   // schedules a frame

  recorder.stopReplay()
  assert.equal(copied.length, 1)

  assert.doesNotThrow(() => runTimers())
  assert.equal(copied.length, 1)
  assert.equal(recorder.recording, false)

})

test("callbacks from an old replay can't touch a new one, even if never cancelled", () => {

  const { sandbox, recorder, copied, runTimers, timers } = paste({ brokenClearTimeout: true })

  recorder.startReplay()
  const oldObserver = FakeMutationObserver.instances[0]
  oldObserver.trigger()                           // timer A pending (clear is a no-op)
  recorder.cancelReplay()

  sandbox.__now = 5000
  recorder.startReplay()                          // replay B: 1 frame

  const scheduled = timers.length
  oldObserver.callback([], oldObserver)           // a late callback from A
  assert.equal(timers.length, scheduled, "a stale observer callback schedules nothing")
  runTimers()                                     // A's timer fires

  const summary = recorder.stopReplay()
  assert.equal(summary.frames, 1, "replay B got no frames from replay A")
  assert.equal(JSON.parse(copied[0]).frames[0].t, 0)

})

test("a frame that fails inside a timer is skipped and logged, not thrown", () => {

  const { recorder, document, logs, runTimers } = paste()

  recorder.startReplay()
  FakeMutationObserver.instances[0].trigger()

  const { body, documentElement } = document
  document.body = null
  document.documentElement = null

  assert.doesNotThrow(() => runTimers())
  assert.ok(logs.some(l => /could not be recorded and was skipped/.test(l)))
  assert.equal(recorder.recording, true)

  document.body = body
  document.documentElement = documentElement
  assert.equal(recorder.stopReplay().frames, 1)

})

test("recorder options are clamped to what the fixture schema accepts", () => {

  const { sandbox, timers } = paste()

  const make = (options) => vm.runInContext(
    `MindBridgeRecorder.create({
      window: globalThis, document: globalThis.document, location: globalThis.location,
      copy: globalThis.copy, MutationObserver: globalThis.MutationObserver,
      setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
      now: () => globalThis.performance.now(), options: ${JSON.stringify(options)}
    })`,
    sandbox
  )

  const fill = (recorder, n) => {
    recorder.startReplay()
    for (let i = 0; i < n; i++) recorder.frame()
    return recorder.stopReplay().frames
  }

  assert.equal(fill(make({ maxFrames: 500 }), 400), 200, "raised above the schema limit: clamped to 200")
  assert.equal(fill(make({ maxFrames: 3 }), 10), 3, "lowered: honored")

  for (const bad of [0, -1, 1.5, "10", null])
    assert.equal(fill(make({ maxFrames: bad }), 100), 60, `maxFrames ${JSON.stringify(bad)} ignored`)

  // debounce: invalid values fall back to the default
  for (const [debounceMs, expected] of [[-5, 750], [1.5, 750], [10 ** 9, 750], ["0", 750], [0, 0], [200, 200]]) {
    const recorder = make({ debounceMs })
    recorder.startReplay()
    timers.length = 0
    FakeMutationObserver.instances.at(-1).trigger()
    assert.equal(timers[0].ms, expected, `debounceMs ${JSON.stringify(debounceMs)}`)
    recorder.cancelReplay()
  }

})

test("the summary reports real UTF-8 bytes when TextEncoder exists", () => {

  const { recorder, copied } = paste({ textEncoder: true })

  const summary = recorder.snapshot()

  assert.equal(summary.bytes, Buffer.byteLength(copied[0], "utf8"))

})

test("snapshot(name.json) downloads the sanitized fixture instead of copying it", () => {

  const { sandbox, copied } = paste()

  const downloads = []
  sandbox.__download = (json, filename) => downloads.push({ json, filename })

  const recorder = vm.runInContext(
    `MindBridgeRecorder.create({
      window: globalThis, document: globalThis.document, location: globalThis.location,
      copy: globalThis.copy, download: globalThis.__download, MutationObserver: globalThis.MutationObserver,
      setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
      now: () => globalThis.performance.now()
    })`,
    sandbox
  )

  for (const bad of ["", "fixture", "../x.json", "a/b.json", 7])
    assert.throws(() => recorder.snapshot(bad), /file name/)

  assert.equal(downloads.length, 0)

  assert.equal(recorder.snapshot("claude-fixture.json").ok, true)

  assert.equal(copied.length, 0)
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0].filename, "claude-fixture.json")
  assertNoSecrets(downloads[0].json, "download")

  const fixture = JSON.parse(downloads[0].json)
  const Sanitize = vm.runInContext("MindBridgeSanitize", sandbox)
  assert.equal(Sanitize.isSanitized(fixture).ok, true)

  // replays too; an invalid name leaves the replay running
  recorder.startReplay()
  assert.throws(() => recorder.stopReplay("bad name.json"), /file name/)
  assert.equal(recorder.recording, true)
  assert.equal(recorder.stopReplay("claude-replay.json").ok, true)
  assert.equal(downloads.at(-1).filename, "claude-replay.json")

})

test("snapshot(name.json) refuses when download is unavailable; nothing copied", () => {

  const { sandbox, copied } = paste()

  const bare = vm.runInContext(
    `MindBridgeRecorder.create({
      window: globalThis, document: globalThis.document, location: globalThis.location,
      copy: globalThis.copy, MutationObserver: globalThis.MutationObserver,
      setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
      now: () => globalThis.performance.now()
    })`,
    sandbox
  )

  assert.throws(() => bare.snapshot("claude-fixture.json"), /download is not available/)
  assert.equal(copied.length, 0)

})
