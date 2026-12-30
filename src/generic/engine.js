/* =========================================
MindBridge generic engine core (P1)

NOT LOADED BY THE EXTENSION. Phase P1 of
docs/generic-capture-architecture.md: a
pure function over a page descriptor
(src/generic/descriptor.js). It reads no
DOM, storage, network or messages, and
nothing in the extension calls it.

analyze({ tree, page }, options) ->
  {
    conversation: snapshot | null,  // only when eligible
    detection: {
      eligible, confidence, gates, failed,
      reasons, preview
    }
  }

Implements (architecture section):
- candidates S1-S5 (5.1), scoring f1-f8 and
  margin selection (5.2)
- segmentation, column-reverse order (5.3)
- extraction to light markdown (5.4)
- conversation ID / title / times (5.5)
- roles T1, T2 and T4-as-support (6)
- gates G1-G7 and confidence (8.1, 8.2)

Every number below marked PROVISIONAL is to
be calibrated on fixtures (architecture 8.4).
Ambiguous structures are never guessed: a
role without T1/T2 evidence is "unknown", and
an unclear region means "not eligible".
========================================= */

globalThis.MindBridgeEngine = (() => {

  const Descriptor = globalThis.MindBridgeDescriptor

  if (!Descriptor)
    throw new Error("MindBridgeEngine: load src/generic/descriptor.js first")

  const VERSION = 1

  // PROVISIONAL (architecture 8.4)
  const P = Object.freeze({
    margin: 0.15,             // G7: best vs best unrelated candidate
    unknownCeiling: 0.2,      // G5 (architecture 6.3)
    linkDensity: 0.3,         // G3
    navigationShare: 0.5,     // G3: "mostly made of" navigation
    dominantShare: 0.6,       // segmentation: share of 1-2 dominant signatures
    similarity: 0.75,         // segmentation: Jaccard between signatures of one group (5.2)
    shortItem: 15,            // f6: characters
    tinyItem: 5,              // segmentation anomaly: median characters
    chromeMinMessages: 3,     // UI chrome stripping needs this many messages
    chromeShare: 0.5,         // ... and text repeated in more than this share
    chromeMaxLength: 30,
    scrollMinHeight: 0.3,     // S4: share of viewport height
    tableMaxCells: 200,
    titleLength: 60,
    maxElements: 20000,       // bounded walks
    weights: { f1: 0.2, f2: 0.2, f3: 0.15, f4: 0.15, f5: 0.25, f6: 0.3, f7: 0.05 }
  })

  // T1: data-* values naming a role (architecture 6.1), mapped to 6.4
  const T1_VALUES = Object.freeze({
    user: "user", human: "user",
    assistant: "assistant", model: "assistant", bot: "assistant",
    system: "system", tool: "tool"
  })

  // T2: explicit author labels (the reviewed P0 label list)
  const T2_LABELS = Object.freeze({
    "You": "user", "You said": "user",
    "Assistant": "assistant", "ChatGPT": "assistant", "Claude": "assistant"
  })

  const ROUTE_WORDS = new Set(["c", "chat", "app", "conversation", "thread", "t"])

  const NAV_TAGS = new Set(["nav", "aside", "header", "footer"])
  const NAV_ROLES = new Set(["navigation", "complementary", "search"])
  const CONTROL_TAGS = new Set(["button", "input", "textarea", "select", "option", "optgroup", "datalist"])
  const CONTROL_ROLES = new Set(["button", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "tooltip", "toolbar"])
  const BLOCK_TAGS = new Set([
    "p", "div", "section", "article", "main", "blockquote", "ul", "ol", "li",
    "h1", "h2", "h3", "h4", "h5", "h6", "pre", "table", "tr", "figure", "figcaption", "header", "footer", "aside", "nav", "form", "dl", "dt", "dd", "hr", "br"
  ])
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  const clamp = (n) => Math.max(0, Math.min(1, n))

  const roleTokens = (node) => (node.role || "").split(" ").filter(Boolean)

  const hasRole = (node, set) => roleTokens(node).some(r => set.has(r))

  /* =====================================
  Index: parents, depth, visibility, text
  ====================================== */

  const index = (root) => {

    const info = new Map()
    const elements = []

    const walk = (node, parent, depth, hidden, excluded) => {

      const isText = node.tag === "#text"

      const selfHidden =
        !isText && (node.flags.hidden === true || node.attrs["aria-hidden"] === "true")

      const nowHidden = hidden || selfHidden

      const selfExcluded =
        !isText && (NAV_TAGS.has(node.tag) || hasRole(node, NAV_ROLES))

      const nowExcluded = excluded || selfExcluded

      const entry = {
        node, parent, depth,
        hidden: nowHidden,
        excluded: nowExcluded,
        text: 0,       // visible, non-visually-hidden characters
        linkText: 0,
        navText: 0     // characters inside navigation landmarks
      }

      info.set(node, entry)

      if (isText) {
        if (!nowHidden) {
          const n = node.text.trim().length
          entry.text = n
          entry.navText = nowExcluded ? n : 0
        }
        return entry
      }

      if (elements.length < P.maxElements) elements.push(node)

      for (const child of node.children) {
        const c = walk(child, node, depth + 1, nowHidden, nowExcluded)
        if (child.tag !== "#text" && child.flags.visuallyHidden) continue
        entry.text += c.text
        entry.navText += c.navText
        entry.linkText += child.tag === "a" ? c.text : c.linkText
      }

      return entry

    }

    walk(root, null, 0, false, false)

    const position = new Map(elements.map((node, i) => [node, i]))

    const ancestors = (node) => {
      const out = []
      for (let p = info.get(node)?.parent; p; p = info.get(p).parent) out.push(p)
      return out
    }

    const contains = (outer, inner) =>
      outer === inner || ancestors(inner).includes(outer)

    return { info, elements, position, ancestors, contains, root }

  }

  /* =====================================
  Roles (architecture 6)
  ====================================== */

  const subtree = (node, visit) => {
    visit(node)
    node.children.forEach(child => subtree(child, visit))
  }

  // T1 attributes: data-* names that state an author role, i.e. carry
  // an "author" or "role" name token (data-author, data-role,
  // data-message-author-role). Other data-* values (data-icon="bot",
  // data-theme="system") are not role evidence (5.4, 6.1)
  const isRoleAttribute = (name) =>
    name.startsWith("data-") &&
    name.slice(5).split(/[-_.:]/).some(t => t === "author" || t === "role")

  // T1: role-word values of role attributes in the message, and of
  // any data-* attribute on the message element itself ("on the
  // message", 6.1). Descendants count only through role attributes
  const t1Of = (message) => {
    const found = new Set()
    subtree(message, n => {
      for (const [name, value] of Object.entries(n.attrs))
        if (
          (isRoleAttribute(name) || (n === message && name.startsWith("data-"))) &&
          value !== null && Object.hasOwn(T1_VALUES, value)
        )
          found.add(T1_VALUES[value])
    })
    return found
  }

  const label = (text) =>
    typeof text === "string" && Object.hasOwn(T2_LABELS, text.trim()) ? T2_LABELS[text.trim()] : null

  // T2: an exact author label as the message's accessible name, on a
  // non-control descendant, or as a visually-hidden / heading text
  const t2Of = (message, idx) => {
    const found = new Set()
    subtree(message, n => {
      if (n.tag === "#text") {
        const parent = idx.info.get(n).parent
        const labelled =
          parent && (parent.flags.visuallyHidden || /^h[1-6]$/.test(parent.tag))
        const role = labelled ? label(n.text) : null
        if (role) found.add(role)
        return
      }
      if (CONTROL_TAGS.has(n.tag) || hasRole(n, CONTROL_ROLES)) return
      for (const name of ["aria-label", "aria-labelledby"]) {
        const role = label(n.attrs[name])
        if (role) found.add(role)
      }
    })
    return found
  }

  const decideRole = (message, idx) => {

    const t1 = t1Of(message)

    if (t1.size === 1) return { role: [...t1][0], tier: "T1" }

    if (t1.size > 1) return { role: "unknown", tier: "T1-conflict" }

    const t2 = t2Of(message, idx)

    if (t2.size === 1) return { role: [...t2][0], tier: "T2" }

    if (t2.size > 1) return { role: "unknown", tier: "T2-conflict" }

    // T3 is not implemented (architecture 6.1 doesn't define its
    // features on descriptors); T4 never assigns a role
    return { role: "unknown", tier: null }

  }

  /* =====================================
  Segmentation (architecture 5.3)
  ====================================== */

  const signature = (node) => {
    const parts = new Set([`tag:${node.tag}`])
    roleTokens(node).forEach(r => parts.add(`role:${r}`))
    for (const name of Object.keys(node.attrs))
      if (name.startsWith("data-")) parts.add(`data:${name}`)
    for (const token of (node.attrs.class || "").split(" ").filter(Boolean))
      parts.add(`class:${token.replace(/[0-9]/g, "")}`)
    return [...parts].sort().join("|")
  }

  const jaccard = (a, b) => {
    let both = 0
    a.forEach(x => { if (b.has(x)) both++ })
    return both / (a.size + b.size - both)
  }

  // the list level: element children with text whose 1-2 dominant
  // signatures cover enough of them; single wrappers are descended
  const segment = (candidate, idx) => {

    let node = candidate

    for (let guard = 0; guard < 64; guard++) {

      const items =
        node.children.filter(c =>
          c.tag !== "#text" && c.tag !== "#shadow-root"
            ? !idx.info.get(c).hidden && !c.flags.visuallyHidden && idx.info.get(c).text > 0
            : false
        )

      // descend into shadow roots and single content wrappers
      const shadow = node.children.find(c => c.tag === "#shadow-root")

      if (items.length < 2) {
        const next = items.length === 1 ? items[0] : shadow
        if (!next) return { list: node, messages: [], share: 0 }
        node = next
        continue
      }

      // group structurally similar items (Jaccard over signature
      // parts, 5.2): each item joins the first group whose first
      // member is similar enough, else starts a new group
      const groupOf = new Map()
      const leaders = []
      items.forEach(item => {
        const parts = new Set(signature(item).split("|"))
        let leader = leaders.find(l => jaccard(l.parts, parts) >= P.similarity)
        if (!leader) { leader = { key: leaders.length, parts }; leaders.push(leader) }
        groupOf.set(item, leader.key)
      })

      const groups = new Map()
      items.forEach(item => groups.set(groupOf.get(item), (groups.get(groupOf.get(item)) || 0) + 1))

      const ranked = [...groups.entries()].sort((a, b) => b[1] - a[1])
      const dominant = new Set(ranked.slice(0, 2).filter(([, n]) => n >= 2 || ranked.length <= 2).map(([k]) => k))
      const inDominant = (i) => dominant.has(groupOf.get(i))
      const covered = items.filter(inDominant).length
      const share = covered / items.length

      if (share < P.dominantShare || covered < 2)
        return { list: node, messages: [], share }

      // from the first to the last dominant item; minority items in
      // between are kept (their role comes from evidence, or unknown)
      const first = items.findIndex(inDominant)
      const last = items.length - 1 - [...items].reverse().findIndex(inDominant)

      // items outside that span are not messages, but are reported
      const edges = [...items.slice(0, first), ...items.slice(last + 1)]

      return { list: node, messages: items.slice(first, last + 1), share, edges }

    }

    return { list: node, messages: [], share: 0 }

  }

  const visibleItems = (node, idx) =>
    node.children.filter(c =>
      c.tag !== "#text" && c.tag !== "#shadow-root" &&
      !idx.info.get(c).hidden && !c.flags.visuallyHidden && idx.info.get(c).text > 0
    )

  // one turn container holding several role-bearing messages: descend
  // single wrappers to the first level with 2+ visible items, which
  // must each carry at most one T1 role, with 1+ of them carrying one
  // (role-free items stay unknown). Anything else is ambiguous (null),
  // so no item ever mixes two roles. All visible items are kept, so
  // nothing with text is dropped; returned in visual order
  const splitTurn = (turn, idx) => {
    // a turn that is or holds its own transcript container (S1) is a
    // separate conversation region, not a turn
    let region = false
    subtree(turn, n => {
      if (n.tag === "main" || hasRole(n, new Set(["log", "feed", "main"]))) region = true
    })
    if (region) return null
    let node = turn
    for (let guard = 0; guard < 64; guard++) {
      const items = visibleItems(node, idx)
      if (items.length === 1) { node = items[0]; continue }
      if (items.length === 0) return null
      const sizes = items.map(i => t1Of(i).size)
      if (sizes.some(s => s > 1) || !sizes.includes(1)) return null
      return node.flags.columnReverse ? [...items].reverse() : items
    }
    return null
  }

  // nested turns (repeated containers, each a user + assistant pair):
  // when 2+ list items hold conflicting T1 roles and every one of them
  // splits cleanly, they are replaced by their messages; otherwise the
  // segmentation is left as is (conflicts stay unknown, 6.1)
  const expandTurns = (seg, idx) => {
    if (seg.messages.length < 2) return seg
    const grouped = seg.messages.filter(m => t1Of(m).size > 1)
    if (grouped.length < 2) return seg
    const splits = new Map(grouped.map(m => [m, splitTurn(m, idx)]))
    if ([...splits.values()].some(s => s === null)) return seg
    const turns = seg.list.flags.columnReverse ? [...seg.messages].reverse() : seg.messages
    return { ...seg, messages: turns.flatMap(m => splits.get(m) || [m]), ordered: true, turns: seg.messages.length }
  }

  /* =====================================
  Extraction (architecture 5.4)
  ====================================== */

  const inlineText = (s) => s.replace(/\s+/g, " ")

  const extract = (message, idx) => {

    const lines = []      // extracted lines of text, in order
    let current = ""

    const flush = () => {
      const t = current.replace(/[ \t]+$/g, "").replace(/^[ \t]+/, "")
      if (t) lines.push(t)
      current = ""
    }

    const visit = (node, ctx) => {

      if (node.tag === "#text") {
        if (idx.info.get(node).hidden) return
        current += ctx.pre ? node.text : inlineText(node.text)
        return
      }

      if (node.tag === "#shadow-root") { node.children.forEach(c => visit(c, ctx)); return }

      const entry = idx.info.get(node)

      if (entry.hidden || node.flags.visuallyHidden) return

      if (CONTROL_TAGS.has(node.tag) || hasRole(node, CONTROL_ROLES)) return

      if (node.flags.omitted) {
        if (node.tag === "img" || node.tag === "picture") current += "[image]"
        return
      }

      const tag = node.tag

      if (tag === "pre") {
        flush()
        let code = ""
        subtree(node, n => {
          if (n.tag === "#text" && !idx.info.get(n).hidden) code += n.text
        })
        lines.push("```\n" + code.replace(/\n+$/, "") + "\n```")
        return
      }

      if (tag === "table") {
        flush()
        const rows = []
        let cells = 0
        subtree(node, n => {
          if (n.tag !== "tr") return
          const row = n.children
            .filter(c => c.tag === "td" || c.tag === "th")
            .map(c => {
              cells++
              let t = ""
              subtree(c, x => { if (x.tag === "#text" && !idx.info.get(x).hidden) t += x.text })
              return inlineText(t).trim()
            })
          if (row.length) rows.push(`| ${row.join(" | ")} |`)
        })
        lines.push(cells > P.tableMaxCells ? "[table]" : rows.join("\n"))
        return
      }

      const heading = /^h([1-6])$/.exec(tag)

      if (heading) { flush(); current = "#".repeat(Number(heading[1])) + " " }

      if (tag === "li") {
        flush()
        const parent = idx.info.get(node).parent
        current = parent?.tag === "ol"
          ? `${parent.children.filter(c => c.tag === "li").indexOf(node) + 1}. `
          : "- "
      }

      const block = BLOCK_TAGS.has(tag)

      if (block && !heading && tag !== "li") flush()

      node.children.forEach(c => visit(c, ctx))

      if (block || heading) flush()

    }

    visit(message, { pre: false })
    flush()

    const time = (() => {
      let value = null
      subtree(message, n => { if (!value && n.tag === "time" && n.attrs.datetime) value = n.attrs.datetime })
      return value
    })()

    return { lines, time }

  }

  // text repeated identically across most messages is UI chrome
  const stripChrome = (extracted) => {

    if (extracted.length < P.chromeMinMessages) return extracted

    const counts = new Map()

    extracted.forEach(m => new Set(m.lines).forEach(line => counts.set(line, (counts.get(line) || 0) + 1)))

    const uiChrome = new Set(
      [...counts].filter(([line, n]) =>
        line.length <= P.chromeMaxLength && n / extracted.length > P.chromeShare
      ).map(([line]) => line)
    )

    return extracted.map(m => ({ ...m, lines: m.lines.filter(l => !uiChrome.has(l)) }))

  }

  /* =====================================
  Conversation ID and title (5.5)
  ====================================== */

  const isIdLike = (s) =>
    UUID.test(s) || (/^[A-Za-z0-9_-]{10,}$/.test(s) && /[A-Za-z]/.test(s) && /[0-9]/.test(s))

  const conversationIdOf = (path) => {
    const segments = String(path || "").split(/[?#]/)[0].split("/").filter(Boolean)
    let afterRoute = null
    let last = null
    segments.forEach((s, i) => {
      if (!isIdLike(s)) return
      last = s
      if (i > 0 && ROUTE_WORDS.has(segments[i - 1])) afterRoute = s
    })
    return afterRoute || last
  }

  const titleOf = (pageTitle, siteNames, messages) => {
    let title = String(pageTitle || "").trim()
    for (const name of siteNames) {
      for (const sep of [" - ", " | ", " — ", " · "]) {
        const suffix = sep + name
        if (title.endsWith(suffix)) title = title.slice(0, -suffix.length).trim()
      }
      if (title === name) title = ""
    }
    if (title) return title
    const firstUser = messages.find(m => m.role === "user" && m.content)
    if (firstUser) return firstUser.content.replace(/\s+/g, " ").slice(0, P.titleLength).trim()
    return "Untitled"
  }

  /* =====================================
  Candidates (5.1) and scoring (5.2)
  ====================================== */

  const isComposer = (node, idx) =>
    !idx.info.get(node).hidden &&
    (node.tag === "textarea" || node.flags.omitted === "editable")

  const collectCandidates = (idx, viewport) => {

    const seeds = new Map()   // node -> Set(seed)

    const add = (node, seed) => {
      if (!node || node.tag === "#text" || node.tag === "#shadow-root") return
      if (!seeds.has(node)) seeds.set(node, new Set())
      seeds.get(node).add(seed)
    }

    for (const node of idx.elements) {

      const entry = idx.info.get(node)

      if (entry.hidden) continue

      // S1 semantic containers
      if (
        hasRole(node, new Set(["log", "feed", "main"])) ||
        node.tag === "main" ||
        (node.attrs["aria-live"] && node.attrs["aria-live"] !== "off")
      ) add(node, "S1")

      // S2 article clusters
      if (node.children.filter(c => c.tag === "article" || hasRole(c, new Set(["article"]))).length >= 2)
        add(node, "S2")

      // S3 repeated structure (not inside navigation)
      if (!entry.excluded) {
        const kids = node.children.filter(c => c.tag !== "#text" && c.tag !== "#shadow-root" && idx.info.get(c).text > 0)
        if (kids.length >= 2) {
          const sigs = new Map()
          kids.forEach(k => sigs.set(signature(k), (sigs.get(signature(k)) || 0) + 1))
          if ([...sigs.values()].some(n => n >= 2)) add(node, "S3")
        }
      }

      // S4 large scroll containers
      if (node.flags.scrollable && !entry.excluded) {
        const large = !viewport?.h || !node.rect || node.rect.h >= P.scrollMinHeight * viewport.h
        if (large) add(node, "S4")
      }

      // S5 composer proximity: nearest scrollable ancestor of a composer
      if (isComposer(node, idx)) {
        const scroller = idx.ancestors(node).find(a => a.flags.scrollable)
        if (scroller) add(scroller, "S5")
      }

    }

    return seeds

  }

  const treeDistance = (a, b, idx) => {
    const up = [a, ...idx.ancestors(a)]
    const bUp = [b, ...idx.ancestors(b)]
    const common = up.find(n => bUp.includes(n))
    return common ? up.indexOf(common) + bUp.indexOf(common) : Infinity
  }

  const median = (values) => {
    if (!values.length) return 0
    const s = [...values].sort((x, y) => x - y)
    const mid = s.length >> 1
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
  }

  const sensitive = (region) => {
    let found = false
    subtree(region, n => {
      if (found) return
      if (n.tag === "input" && n.attrs.type === "password") found = true
      if (/(^|\s)cc-/.test(n.attrs.autocomplete || "")) found = true
      if (n.tag === "form") {
        subtree(n, f => {
          if (f.tag !== "input") return
          if (["password", "email"].includes(f.attrs.type)) found = true
          if (/(^|\s)(username|email|current-password|new-password)(\s|$)/.test(f.attrs.autocomplete || "")) found = true
        })
      }
    })
    return found
  }

  const evaluate = (node, seedSet, idx, mainText, composers) => {

    const entry = idx.info.get(node)

    const seg = expandTurns(segment(node, idx), idx)

    const roles = seg.messages.map(m => decideRole(m, idx))

    const lengths = seg.messages.map(m => idx.info.get(m).text)

    const f1 =
      seedSet.has("S1") || seedSet.has("S2") || seg.messages.some(m => t1Of(m).size > 0) ? 1 : 0

    const f2 = seg.messages.length ? clamp(seg.share) : 0

    const f3 = mainText > 0 ? clamp((entry.text - entry.navText) / mainText) : 0

    const f4 = seg.messages.length >= 2 ? clamp(median(lengths) / 20) : 0

    const f5 = roles.length
      ? roles.filter(r => r.tier === "T1" || r.tier === "T2").length / roles.length
      : 0

    const linkDensity = entry.text > 0 ? entry.linkText / entry.text : 0
    const shortRatio = lengths.length ? lengths.filter(l => l < P.shortItem).length / lengths.length : 0
    const navShare = entry.text > 0 ? entry.navText / entry.text : 0
    const f6 = clamp(Math.max(linkDensity, shortRatio, navShare, entry.excluded ? 1 : 0))

    const f7 = composers.length
      ? clamp(1 / (1 + Math.min(...composers.map(c => treeDistance(node, c, idx))) / 4))
      : 0

    const f8 = sensitive(node) || node.flags.omitted === "editable" || node.attrs.contenteditable === "true"

    const w = P.weights
    const score =
      f8 ? 0 : clamp(w.f1 * f1 + w.f2 * f2 + w.f3 * f3 + w.f4 * f4 + w.f5 * f5 + w.f7 * f7 - w.f6 * f6)

    return {
      node,
      seeds: [...seedSet].sort(),
      seg,
      roles,
      features: { f1, f2, f3, f4, f5, f6, f7, f8 },
      linkDensity,
      navShare,
      score
    }

  }

  /* =====================================
  analyze()
  ====================================== */

  const fail = (failed, reasons = []) => ({
    conversation: null,
    detection: {
      engineVersion: VERSION,
      eligible: false,
      confidence: 0,
      gates: {},
      failed,
      reasons,
      preview: null
    }
  })

  const analyze = (input, options = {}) => {

    const opts = options && typeof options === "object" ? options : {}

    const tree = input?.tree

    if (!Descriptor.validate(tree).ok) return fail(["input"], ["descriptor tree is invalid"])

    const page = input?.page && typeof input.page === "object" ? input.page : {}

    const siteNames = Array.isArray(opts.siteNames) ? opts.siteNames.filter(s => typeof s === "string" && s) : []

    const idx = index(tree.root)

    const rootEntry = idx.info.get(tree.root)

    const mainText = rootEntry.text - rootEntry.navText

    const composers = idx.elements.filter(n => isComposer(n, idx))

    // candidates, evaluated independently
    const seeds = collectCandidates(idx, page.viewport)

    let evaluated = [...seeds].map(([node, set]) => evaluate(node, set, idx, mainText, composers))

    // equal message sets: keep the tightest (deepest) candidate
    const bySet = new Map()
    for (const c of evaluated) {
      const key = c.seg.messages.length
        ? c.seg.messages.map(m => idx.position.get(m)).join(",")
        : `none:${idx.position.get(c.node)}`
      const prev = bySet.get(key)
      if (!prev || idx.info.get(c.node).depth > idx.info.get(prev.node).depth) {
        if (prev) c.seeds = [...new Set([...c.seeds, ...prev.seeds])].sort()
        bySet.set(key, c)
      }
      else prev.seeds = [...new Set([...prev.seeds, ...c.seeds])].sort()
    }
    evaluated = [...bySet.values()].sort((a, b) => b.score - a.score)

    const best = evaluated.find(c => c.seg.messages.length > 0) || null

    if (!best) return fail(["no-candidate"], ["no region with repeated message structure"])

    // margin against the best UNRELATED candidate (not nested with best)
    const rival = evaluated.find(c =>
      c !== best && !idx.contains(c.node, best.node) && !idx.contains(best.node, c.node)
    )

    const margin = best.score - (rival ? rival.score : 0)

    // messages
    let extracted = best.seg.messages.map((m, i) => ({ ...extract(m, idx), ...best.roles[i] }))

    extracted = stripChrome(extracted)

    // column-reverse reorders only the flex container's own children,
    // so only the list element (the messages' parent) is evidence; a
    // reversed ancestor of a single wrapper doesn't change message order
    // (nested turns are already in visual order, per level)
    if (best.seg.list.flags.columnReverse && !best.seg.ordered) extracted.reverse()

    const messages = extracted.map(m => {
      const out = { role: m.role, content: m.lines.join("\n") }
      if (m.time) out.time = m.time
      return out
    })

    const tiers = extracted.map(m => m.tier)

    const unknownShare = messages.length ? messages.filter(m => m.role === "unknown").length / messages.length : 1

    const strong = (role) => extracted.some(m => m.role === role && (m.tier === "T1" || m.tier === "T2"))

    const conversationId = conversationIdOf(page.path)

    const regionEntry = idx.info.get(best.node)

    const gates = {
      G1: opts.siteEnabled === true,
      G2: !best.features.f8,
      G3:
        !regionEntry.excluded &&
        best.navShare <= P.navigationShare &&
        best.linkDensity < P.linkDensity,
      G4: messages.length >= 2 && strong("user") && strong("assistant"),
      G5: unknownShare < P.unknownCeiling,
      G6: conversationId !== null,
      G7: margin >= P.margin,
      G8: null   // snapshot classification is P2 (architecture 7.2)
    }

    const failed = Object.entries(gates).filter(([, v]) => v === false).map(([k]) => k)

    const eligible = failed.length === 0

    // T4 (support only): consistent alternation of established roles
    // adds a little; a tool message before any user message subtracts
    const established = extracted.filter(m => m.tier === "T1" || m.tier === "T2").map(m => m.role)
    let t4 = 0
    if (established.length >= 2 && established.every((r, i) => i === 0 || r !== established[i - 1])) t4 += 0.05
    const firstUser = established.indexOf("user")
    const firstTool = established.indexOf("tool")
    if (firstTool !== -1 && (firstUser === -1 || firstTool < firstUser)) t4 -= 0.1

    const lengths = best.seg.messages.map(m => idx.info.get(m).text)
    // an item left outside the message span that carries its own role
    // evidence may be a dropped turn: reported, and penalized
    const droppedTurns = (best.seg.edges || []).filter(e => ["T1", "T2"].includes(decideRole(e, idx).tier)).length

    const anomaly = messages.length < 2 || median(lengths) < P.tinyItem || droppedTurns > 0 ? 0.2 : 0
    const nearMargin = margin < P.margin * 1.5 ? 0.05 : 0

    const confidence = eligible
      ? clamp(best.score + t4 - unknownShare * 0.5 - anomaly - nearMargin)
      : 0

    const reasons = [
      `region seeds: ${best.seeds.join(",") || "none"}`,
      ...Object.entries(best.features).map(([k, v]) => `${k}=${typeof v === "boolean" ? v : v.toFixed(2)}`),
      `score=${best.score.toFixed(2)} margin=${margin.toFixed(2)}`,
      `roles: ${tiers.map(t => t || "none").join(",")}`,
      `unknown=${unknownShare.toFixed(2)}`,
      ...(t4 ? [`T4=${t4.toFixed(2)}`] : []),
      ...(best.seg.turns ? [`nested turns: ${best.seg.turns}`] : []),
      ...(anomaly ? ["segmentation anomaly"] : []),
      ...(droppedTurns ? [`role-bearing items outside the message span: ${droppedTurns}`] : []),
      ...(conversationId === null ? ["provisional: no ID-like path segment"] : [])
    ]

    const preview = {
      messageCount: messages.length,
      roles: messages.map(m => m.role),
      conversationId,
      provisional: conversationId === null
    }

    const conversation = eligible
      ? {
          schemaVersion: "1.1",
          platform: typeof opts.platform === "string" ? opts.platform : null,
          conversationId,
          title: titleOf(page.title, siteNames, messages),
          source: "dom",
          messages
        }
      : null

    return {
      conversation,
      detection: { engineVersion: VERSION, eligible, confidence, gates, failed, reasons, preview }
    }

  }

  return {
    VERSION,
    PROVISIONAL: P,
    T1_VALUES,
    T2_LABELS,
    analyze,
    conversationIdOf,
    titleOf
  }

})()
