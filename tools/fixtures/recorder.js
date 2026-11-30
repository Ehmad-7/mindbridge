/* =========================================
MindBridge DevTools fixture recorder (P0)

A DevTools CONSOLE SNIPPET for developers,
not extension code. Build the paste-able
version with:

  node tools/fixtures/build-snippet.js

then paste dist/mindbridge-fixture-recorder.js
into the DevTools console of the page.

  mindbridgeRecorder.snapshot()      one page fixture
  mindbridgeRecorder.startReplay()   begin a replay
  mindbridgeRecorder.frame()         add a frame now
  mindbridgeRecorder.stopReplay()    finish + copy
  mindbridgeRecorder.cancelReplay()  discard

snapshot("name.json") / stopReplay("name.json")
download the fixture as that file instead
of copying it.

Every fixture is sanitized, validated and
checked with isSanitized() BEFORE it is
copied; if any step fails, nothing is
copied and the error names only rules and
paths, never page values. A refused
stopReplay() also discards the replay.
Output goes only to the clipboard via
DevTools' copy(), or to a local file
download when a file name is given.

No network requests, no extension
messaging, no storage. Raw descriptors are
held in this tab's memory only until the
fixture is produced or the replay is
cancelled.
========================================= */

globalThis.MindBridgeRecorder = (() => {

  const Descriptor = globalThis.MindBridgeDescriptor

  const Sanitize = globalThis.MindBridgeSanitize

  if (!Descriptor || !Sanitize)
    throw new Error("MindBridgeRecorder: use the built snippet (descriptor + sanitizer + recorder)")

  const DEFAULTS = {
    debounceMs: 750,   // quiet time before an automatic replay frame
    maxFrames: 60
  }

  class RecorderError extends Error {
    constructor(message, problems = []) {
      super(problems.length ? `${message}\n- ${problems.slice(0, 10).join("\n- ")}` : message)
      this.name = "RecorderError"
      this.problems = problems
    }
  }

  /* =====================================
  create(deps): deps are injectable so the
  recorder can be tested without a browser
  ====================================== */

  const create = (deps) => {

    const {
      window: win,
      document: doc,
      location: loc,
      copy,
      download,
      MutationObserver: Observer,
      setTimeout: schedule,
      clearTimeout: unschedule,
      now,
      log = () => {}
    } = deps

    // options are clamped: a replay must fit the fixture schema
    const given = deps.options && typeof deps.options === "object" ? deps.options : {}

    const options = {
      maxFrames:
        Number.isInteger(given.maxFrames) && given.maxFrames >= 1
          ? Math.min(given.maxFrames, Sanitize.MAX_FRAMES)
          : DEFAULTS.maxFrames,
      debounceMs:
        Number.isInteger(given.debounceMs) && given.debounceMs >= 0 && given.debounceMs <= 60000
          ? given.debounceMs
          : DEFAULTS.debounceMs
    }

    const requireCopy = () => {
      if (typeof copy !== "function")
        throw new RecorderError("refused: DevTools copy() is not available (paste the snippet into the DevTools console)")
    }

    // optional file name: "name.json", letters, digits, "_", "-", "."
    const requireOutput = (filename) => {
      if (filename === undefined) return requireCopy()
      if (typeof filename !== "string" || !/^[A-Za-z0-9_.-]{1,100}\.json$/.test(filename))
        throw new RecorderError("refused: file name must look like name.json")
      if (typeof download !== "function")
        throw new RecorderError("refused: file download is not available")
    }

    let replay = null

    const describeNow = () =>
      Descriptor.describe(doc.body || doc.documentElement, {
        getComputedStyle: win.getComputedStyle?.bind(win),
        document: doc
      })

    const pageInfo = () => ({
      path: String(loc.pathname || "/"),
      title: String(doc.title || ""),
      viewport: {
        w: Math.round(Number(win.innerWidth) || 0),
        h: Math.round(Number(win.innerHeight) || 0)
      }
    })

    const meta = () => ({
      site: String(loc.hostname || ""),
      locale: String(doc.documentElement?.lang || ""),
      synthetic: false,
      descriptorVersion: Descriptor.VERSION
    })

    // sanitize -> validate -> isSanitized -> copy; refuse on any failure
    const emit = (raw, filename) => {

      requireOutput(filename)

      let fixture

      try { fixture = Sanitize.sanitize(raw) }
      catch (error) {
        throw new RecorderError("refused: sanitization failed; nothing was copied", error?.problems || [])
      }

      const shape = Sanitize.validateFixture(fixture)

      if (!shape.ok)
        throw new RecorderError("refused: sanitized fixture is invalid; nothing was copied", shape.errors)

      const safety = Sanitize.isSanitized(fixture)

      if (!safety.ok)
        throw new RecorderError("refused: fixture did not pass isSanitized; nothing was copied", safety.problems)

      const json = JSON.stringify(fixture, null, 2)

      if (filename === undefined) copy(json)
      else download(json, filename)

      const nodes =
        fixture.kind === "page"
          ? fixture.tree.nodeCount
          : fixture.frames.reduce((sum, f) => sum + f.tree.nodeCount, 0)

      const bytes =
        typeof TextEncoder === "function" ? new TextEncoder().encode(json).length : json.length

      const summary = {
        ok: true,
        kind: fixture.kind,
        frames: fixture.kind === "replay" ? fixture.frames.length : 1,
        nodes,
        bytes
      }

      // counts only: never page content
      log(`MindBridge recorder: ${filename === undefined ? "copied" : "downloaded"} sanitized ${summary.kind} fixture (${summary.frames} frame(s), ${nodes} nodes, ${summary.bytes} bytes)`)

      return summary

    }

    /* ---------- single snapshot ---------- */

    const snapshot = (filename) => {

      if (replay) throw new RecorderError("a replay is running: stopReplay() or cancelReplay() first")

      requireOutput(filename)

      return emit({
        format: Sanitize.FIXTURE_FORMAT,
        version: Sanitize.FIXTURE_VERSION,
        kind: "page",
        meta: meta(),
        page: pageInfo(),
        tree: describeNow(),
        expected: Sanitize.emptyExpected()
      }, filename)

    }

    /* ---------- replay ---------- */

    const addFrame = () => {

      if (!replay) throw new RecorderError("no replay is running: startReplay() first")

      if (replay.frames.length >= options.maxFrames) {
        if (!replay.full) {
          replay.full = true
          replay.observer?.disconnect()
          log(`MindBridge recorder: ${options.maxFrames} frames reached; call stopReplay()`)
        }
        return replay.frames.length
      }

      const info = pageInfo()

      replay.frames.push({
        t: Math.max(0, Math.round(now() - replay.start)),
        path: info.path,
        title: info.title,
        tree: describeNow()
      })

      return replay.frames.length

    }

    const startReplay = () => {

      if (replay) throw new RecorderError("a replay is already running")

      // fail fast: don't record a whole replay that can't be copied
      requireCopy()

      const current = { start: now(), frames: [], page: pageInfo(), timer: null, observer: null, full: false }

      replay = current

      // a failed first frame must not leave the recorder stuck "running"
      try { addFrame() }
      catch (error) { replay = null; throw error }

      if (typeof Observer === "function" && (doc.body || doc.documentElement)) {

        // callbacks act only on THIS replay, never on a later one
        current.observer = new Observer(() => {
          if (replay !== current || current.full) return
          if (current.timer !== null) unschedule(current.timer)
          current.timer = schedule(() => {
            current.timer = null
            if (replay !== current) return
            try { addFrame() }
            catch { log("MindBridge recorder: a frame could not be recorded and was skipped") }
          }, options.debounceMs)
        })

        current.observer.observe(doc.body || doc.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true
        })

      }

      log("MindBridge recorder: replay started")

      return { ok: true, frames: replay.frames.length }

    }

    const end = () => {
      const current = replay
      replay = null
      if (current?.timer !== null && current?.timer !== undefined) unschedule(current.timer)
      current?.observer?.disconnect()
      return current
    }

    const stopReplay = (filename) => {

      if (!replay) throw new RecorderError("no replay is running")

      requireOutput(filename)

      const current = end()

      return emit({
        format: Sanitize.FIXTURE_FORMAT,
        version: Sanitize.FIXTURE_VERSION,
        kind: "replay",
        meta: meta(),
        page: current.page,
        frames: current.frames,
        expected: Sanitize.emptyExpected()
      }, filename)

    }

    const cancelReplay = () => {
      const had = !!end()
      log("MindBridge recorder: replay discarded")
      return { ok: true, discarded: had }
    }

    return {
      snapshot,
      startReplay,
      frame: addFrame,
      stopReplay,
      cancelReplay,
      get recording() { return !!replay }
    }

  }

  return { create, RecorderError, DEFAULTS }

})()

// Console instance. DevTools' copy() exists only while console code is
// evaluated, so it is captured here, at paste time.
if (typeof globalThis.document !== "undefined" && typeof globalThis.location !== "undefined") {

  const devtoolsCopy = typeof copy === "function" ? copy : null

  globalThis.mindbridgeRecorder = globalThis.MindBridgeRecorder.create({
    window: globalThis,
    document: globalThis.document,
    location: globalThis.location,
    copy: devtoolsCopy,
    // a local file download of the already-sanitized JSON; no network
    download: (json, filename) => {
      const url = globalThis.URL.createObjectURL(new globalThis.Blob([json], { type: "application/json" }))
      const link = globalThis.document.createElement("a")
      link.href = url
      link.download = filename
      link.click()
      globalThis.setTimeout(() => globalThis.URL.revokeObjectURL(url), 0)
    },
    MutationObserver: globalThis.MutationObserver,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    now: () => globalThis.performance.now(),
    log: (message) => globalThis.console.log(message)
  })

}
