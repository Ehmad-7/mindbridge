/* =========================================
MindBridge snapshot classifier + merge (P2)

NOT LOADED BY THE EXTENSION. Phase P2 of
docs/generic-capture-architecture.md (7):
a pure subsystem. It reads no DOM, storage,
network or messages, and nothing in the
extension calls it. Wiring it into storage
is phase P5.

classify(snapshot, signals) ->
  { class: "complete" | "partial" | "uncertain", reasons }

merge(storedMessages, incomingMessages) ->
  { status: "merged", messages, reasons }
  { status: "conflict", reasons }      // don't write

signals are facts the engine observed (7.1);
anything not strictly true/false is treated
as "not observed":
  atTop               region scrolled to its top
  loading             "load more" / loading indicator present
  firstMessagePresent first message of the conversation present
  countShrank         message count shrank vs the last snapshot
                      in this visit
  scrolled            the region scrolled since that snapshot
                      (the "scroll explanation" for a shrink)

Incoming messages may carry tier ("T1" | "T2")
from the engine; only then can a known role
replace a stored "unknown" (7.3 rule 5).
========================================= */

globalThis.MindBridgeSnapshot = (() => {

  const ROLES = new Set(["user", "assistant", "system", "tool", "unknown"])

  // PROVISIONAL (architecture 8.4)
  const P = Object.freeze({
    minAligned: 0.5   // 7.3 rule 6: under this share of incoming aligned -> conflict
  })

  const isMessage = (m) =>
    m !== null && typeof m === "object" && ROLES.has(m.role) && typeof m.content === "string"

  const validMessages = (list) => Array.isArray(list) && list.every(isMessage)

  /* =====================================
  Classification (7.2)
  ====================================== */

  const classify = (snapshot, signals) => {

    if (
      !snapshot || typeof snapshot !== "object" ||
      !validMessages(snapshot.messages) ||
      (snapshot.source !== undefined && snapshot.source !== "structured" && snapshot.source !== "dom")
    ) return { class: "uncertain", reasons: ["invalid snapshot"] }

    // absent source = structured (10)
    if (snapshot.source !== "dom") return { class: "complete", reasons: ["structured source"] }

    const s = signals && typeof signals === "object" ? signals : {}

    // conflicting signals: the count shrank with no scroll explanation
    if (s.countShrank === true && s.scrolled !== true)
      return { class: "uncertain", reasons: ["message count shrank without scrolling"] }

    if (snapshot.messages.length === 0)
      return { class: "uncertain", reasons: ["no messages"] }

    // positive completeness evidence, all three observed
    if (s.atTop === true && s.loading === false && s.firstMessagePresent === true)
      return { class: "complete", reasons: ["at top, no loading indicator, first message present"] }

    const missing = [
      s.atTop !== true && "not at top",
      s.loading !== false && "loading indicator present or not observed",
      s.firstMessagePresent !== true && "first message not present or not observed"
    ].filter(Boolean)

    return { class: "partial", reasons: missing }

  }

  /* =====================================
  Merge for partial snapshots (7.3)
  ====================================== */

  const normalize = (s) => s.replace(/\s+/g, " ").trim()

  // rule 1: (role, normalized content); unknown matches any role only
  // on exactly equal content
  const same = (a, b) =>
    a.role === "unknown" || b.role === "unknown"
      ? a.content === b.content
      : a.role === b.role && normalize(a.content) === normalize(b.content)

  // order-preserving alignment: longest common subsequence
  const lcs = (stored, incoming) => {
    const n = stored.length
    const m = incoming.length
    const t = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        t[i][j] = same(stored[i], incoming[j]) ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1])
    const pairs = []
    for (let i = 0, j = 0; i < n && j < m;) {
      if (same(stored[i], incoming[j]) && t[i][j] === t[i + 1][j + 1] + 1) { pairs.push([i, j]); i++; j++ }
      else if (t[i + 1][j] >= t[i][j + 1]) i++
      else j++
    }
    return pairs
  }

  // stable per-message keys; null when keys can't decide alignment
  const byKey = (stored, incoming) => {
    const pairs = []
    let last = -1
    for (let j = 0; j < incoming.length; j++) {
      const i = stored.findIndex(s => s.key === incoming[j].key)
      if (i === -1) continue
      if (i <= last) return null   // keys out of order: not a consistent alignment
      const a = stored[i].role
      const b = incoming[j].role
      if (a !== "unknown" && b !== "unknown" && a !== b) return null   // same key, contradicting known roles
      pairs.push([i, j])
      last = i
    }
    return pairs
  }

  // streaming growth without keys (rule 2): in a gap between aligned
  // messages, exactly one stored and one incoming message, same known
  // role, the incoming content extending the stored content
  const grows = (s, m) =>
    s.role !== "unknown" && s.role === m.role &&
    normalize(s.content).length > 0 &&
    normalize(m.content).startsWith(normalize(s.content))

  // rule 2 and 5: newer content wins; roles never downgrade to unknown;
  // a known role replaces a stored unknown only with T1/T2 evidence
  const update = (s, m) => {
    const out = { ...s, content: m.content }
    if (s.role === "unknown" && m.role !== "unknown" && (m.tier === "T1" || m.tier === "T2"))
      out.role = m.role
    if (out.key === undefined && m.key !== undefined) out.key = m.key
    return out
  }

  const clean = (m) => {
    const out = { ...m }
    delete out.tier
    return out
  }

  const merge = (stored, incoming) => {

    if (!validMessages(stored) || !validMessages(incoming))
      return { status: "conflict", reasons: ["invalid messages"] }

    if (incoming.length === 0)
      return { status: "conflict", reasons: ["no incoming messages"] }

    const keyed = incoming.every(m => typeof m.key === "string" && m.key)

    const pairs = keyed ? byKey(stored, incoming) : lcs(stored, incoming)

    if (pairs === null)
      return { status: "conflict", reasons: ["message keys contradict stored order or roles"] }

    // walk gaps between aligned pairs, with a sentinel at the end
    const anchors = [...pairs, [stored.length, incoming.length]]
    const out = []
    let aligned = pairs.length
    let si = 0
    let ii = 0

    for (const [ai, aj] of anchors) {

      const sGap = stored.slice(si, ai)
      const iGap = incoming.slice(ii, aj)

      if (!keyed && sGap.length === 1 && iGap.length === 1 && grows(sGap[0], iGap[0])) {
        out.push(clean(update(sGap[0], iGap[0])))
        aligned++
      }
      else {
        // rule 4: stored messages are kept; rule 3: unaligned incoming
        // messages are inserted at their aligned position
        out.push(...sGap.map(clean), ...iGap.map(clean))
      }

      if (ai < stored.length) out.push(clean(update(stored[ai], incoming[aj])))

      si = ai + 1
      ii = aj + 1

    }

    // rule 6: low alignment -> conflict, no write
    if (aligned / incoming.length < P.minAligned)
      return { status: "conflict", reasons: [`aligned ${aligned} of ${incoming.length} incoming messages`] }

    return { status: "merged", messages: out, reasons: [`aligned ${aligned} of ${incoming.length}${keyed ? " by key" : ""}`] }

  }

  return { PROVISIONAL: P, classify, merge }

})()
