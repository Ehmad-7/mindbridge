/* =========================================
MindBridge generic capture: shadow mode (P3)

Isolated world, chatgpt.com and claude.ai
only (architecture 4.1, 9, 8.3). OFF unless
SHADOW_ENABLED below is set to true (a dev
build-time flag).

When on, it watches the page, runs the
generic engine on a descriptor of it once
the page is quiet, and compares the result
with the last structured capture that
content-script.js handed it (a read-only,
in-memory tap). Only aggregate NUMBERS are
kept, in memory, for this page only:
  MindBridgeShadow.metrics()
from the extension's DevTools console.

It never writes chrome.storage, never sends
messages, never logs, and keeps no
transcript text, titles or IDs after a
comparison (I-9, 8.3). It never touches the
page: read only (I-11).
========================================= */

globalThis.MindBridgeShadow = globalThis.MindBridgeShadow || (() => {

  // dev flag (architecture 15 Q2: build-time constant)
  const SHADOW_ENABLED = false

  // PROVISIONAL (architecture 8.4, 9)
  const P = Object.freeze({
    quietMs: 1500
  })

  const PLATFORMS = Object.freeze({
    "chatgpt.com": "chatgpt",
    "claude.ai": "claude"
  })

  const SITE_NAMES = ["ChatGPT", "Claude"]

  /* =====================================
  Comparator (pure; numbers only)
  ====================================== */

  const words = (messages) =>
    new Set(messages.flatMap(m => String(m.content).toLowerCase().split(/\s+/).filter(Boolean)))

  // dom: engine conversation; structured: normalized chat
  const compare = (dom, structured) => {

    const d = dom.messages
    const s = structured.messages
    const n = Math.min(d.length, s.length)

    let known = 0
    let agree = 0
    for (let i = 0; i < n; i++) {
      if (d[i].role === "unknown") continue
      known++
      if (d[i].role === s[i].role) agree++
    }

    const a = words(d)
    const b = words(s)
    let both = 0
    a.forEach(w => { if (b.has(w)) both++ })
    const union = a.size + b.size - both

    return {
      domCount: d.length,
      structuredCount: s.length,
      countExact: d.length === s.length,
      roleAgreement: known ? agree / known : null,
      unknownRate: d.length ? d.filter(m => m.role === "unknown").length / d.length : 0,
      similarity: union ? both / union : 1
    }

  }

  /* =====================================
  Aggregate metrics (in memory, per page)
  ====================================== */

  const emptyMetrics = () => ({
    runs: 0,
    eligible: 0,
    gateFailures: {},
    confidenceSum: 0,
    compared: 0,
    notCompared: 0,          // no structured result for the same conversation
    countExact: 0,
    roleAgreementSum: 0,
    roleAgreementRuns: 0,
    unknownRateSum: 0,
    similaritySum: 0
  })

  const record = (m, detection, comparison) => {
    m.runs++
    detection.failed.forEach(g => { m.gateFailures[g] = (m.gateFailures[g] || 0) + 1 })
    if (!detection.eligible) return
    m.eligible++
    m.confidenceSum += detection.confidence
    if (!comparison) { m.notCompared++; return }
    m.compared++
    if (comparison.countExact) m.countExact++
    if (comparison.roleAgreement !== null) {
      m.roleAgreementSum += comparison.roleAgreement
      m.roleAgreementRuns++
    }
    m.unknownRateSum += comparison.unknownRate
    m.similaritySum += comparison.similarity
  }

  const summary = (m) => ({
    runs: m.runs,
    eligible: m.eligible,
    gateFailures: { ...m.gateFailures },
    compared: m.compared,
    notCompared: m.notCompared,
    meanConfidence: m.eligible ? m.confidenceSum / m.eligible : null,
    countExactRate: m.compared ? m.countExact / m.compared : null,
    meanRoleAgreement: m.roleAgreementRuns ? m.roleAgreementSum / m.roleAgreementRuns : null,
    meanUnknownRate: m.compared ? m.unknownRateSum / m.compared : null,
    meanSimilarity: m.compared ? m.similaritySum / m.compared : null
  })

  /* =====================================
  Shadow runner
  env: { enabled, document, location,
         getComputedStyle, MutationObserver,
         navigation, setTimeout, clearTimeout }
  ====================================== */

  const create = (env) => {

    const metrics = {}            // platform -> aggregate numbers
    let structured = null         // last structured result (memory only)
    let timer = null
    let observer = null

    const platformOf = () => PLATFORMS[env.location.hostname] || null

    const run = (path) => {

      timer = null

      const platform = platformOf()

      if (!platform) return

      const doc = env.document

      // streaming indicator: wait for the next quiet period (9)
      if (doc.querySelector('[aria-busy="true"]')) return

      let result
      try {
        const tree = globalThis.MindBridgeDescriptor.describe(doc.body, {
          getComputedStyle: env.getComputedStyle,
          document: doc
        })
        result = globalThis.MindBridgeEngine.analyze(
          { tree, page: { path, title: doc.title, viewport: { w: doc.documentElement?.clientWidth, h: doc.documentElement?.clientHeight } } },
          { siteEnabled: true, siteNames: SITE_NAMES, platform }   // G1: built-in sites only
        )
      }
      catch { return }   // shadow mode never affects the page

      const dom = result.conversation

      const comparison =
        dom && structured &&
        structured.platform === platform &&
        structured.conversationId === dom.conversationId
          ? compare(dom, structured)
          : null

      record(metrics[platform] ||= emptyMetrics(), result.detection, comparison)

      // the snapshot is discarded here; only the numbers above remain

    }

    let path = env.location.pathname

    const schedule = () => {
      env.clearTimeout(timer)
      timer = env.setTimeout(() => run(path), P.quietMs)
    }

    // SPA: final snapshot for the old conversation, then re-discovery
    const checkPath = () => {
      if (env.location.pathname === path) return
      if (timer !== null) { env.clearTimeout(timer); run(path) }
      path = env.location.pathname
      structured = null
      schedule()
    }

    const start = () => {
      if (!env.enabled || observer || !platformOf() || !env.document?.body) return false
      observer = new env.MutationObserver(() => { checkPath(); schedule() })
      observer.observe(env.document.body, { childList: true, subtree: true, characterData: true })
      env.navigation?.addEventListener?.("currententrychange", checkPath)
      schedule()
      return true
    }

    // read-only tap from content-script.js: keep the last structured
    // result in memory for the next comparison
    const observeStructured = (chat) => {
      if (!env.enabled || !chat || !Array.isArray(chat.messages)) return
      structured = {
        platform: chat.platform,
        conversationId: chat.conversationId,
        messages: chat.messages.map(m => ({ role: m.role, content: m.content }))
      }
      if (observer) schedule()
    }

    return {
      start,
      observeStructured,
      runNow: () => run(env.location.pathname),
      metrics: () => Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, summary(v)]))
    }

  }

  const shadow = typeof document === "undefined" || typeof location === "undefined"
    ? create({ enabled: false, location: { hostname: "" } })
    : create({
        enabled: SHADOW_ENABLED,
        document,
        location,
        getComputedStyle: globalThis.getComputedStyle?.bind(globalThis),
        MutationObserver: globalThis.MutationObserver,
        navigation: globalThis.navigation,
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis)
      })

  if (SHADOW_ENABLED && typeof document !== "undefined") {
    if (document.body) shadow.start()
    else document.addEventListener("DOMContentLoaded", () => shadow.start(), { once: true })
  }

  return {
    SHADOW_ENABLED,
    PROVISIONAL: P,
    compare,
    create,
    observeStructured: shadow.observeStructured,
    metrics: shadow.metrics
  }

})()
