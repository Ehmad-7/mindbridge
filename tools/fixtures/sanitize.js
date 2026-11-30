/* =========================================
MindBridge fixture sanitizer (P0 tooling)

Dev tooling only: used by the DevTools
fixture recorder and by tests. Never loaded
by the extension.

Turns a raw fixture (page descriptor(s) +
page info) into one that is safe to commit:

- text: letters -> x / X, digits -> 0;
  whitespace, newlines and ASCII
  punctuation are kept so code, list and
  table shape survives. Other characters
  (emoji, symbols) -> "*"; marks dropped.
- exact-match label allow-list (LABELS) is
  the only text kept verbatim
- data-* values: kept only when exactly a
  role word; otherwise a fake value of the
  same shape (a-f / A-F / 0-9), mapped
  consistently within the fixture
- URL path: ID-like segments -> fake IDs of
  the same format; route words kept; any
  other segment shape-sanitized; query and
  hash dropped
- datetimes -> synthetic times that keep
  their order
- titles: like text, except approved site
  names
- tags: standard HTML tags kept; custom
  element names -> fake names of the same
  shape; anything else -> "unknown"
- role: only WAI-ARIA role tokens kept
- class tokens -> fake tokens (equality and
  shape kept, words gone)
- data-* NAMES: known structural words kept
  (role, author, message, ...), any other
  word -> a fake word of the same shape
- enumerated attributes (type, autocomplete,
  aria-live, ...): only values from fixed
  lists survive
- anything else not provably safe is
  replaced or dropped

sanitize() is deterministic and idempotent
(sanitize(sanitize(x)) equals sanitize(x)),
and isSanitized() checks a fixture is such
a fixed point, so raw data fails it.

Error and problem messages contain paths
and rule names only, never page values.
========================================= */

globalThis.MindBridgeSanitize = (() => {

  const Descriptor = globalThis.MindBridgeDescriptor

  if (!Descriptor)
    throw new Error("MindBridgeSanitize: load src/generic/descriptor.js first")

  const FIXTURE_FORMAT = "mindbridge-fixture"

  const FIXTURE_VERSION = 1

  const SANITIZER_VERSION = 1

  const MAX_FRAMES = 200

  // Reviewed, exact-match only (after trimming surrounding whitespace)
  const LABELS = Object.freeze(["You", "You said", "Assistant", "ChatGPT", "Claude"])

  const SITE_NAMES = Object.freeze(["ChatGPT", "Claude"])

  // role words a data-* value may keep (architecture §6.1)
  const ROLE_WORDS = Object.freeze(["user", "assistant", "human", "model", "bot", "system", "tool"])

  // roles allowed in expected results (architecture §6.4)
  const EXPECTED_ROLES = Object.freeze(["user", "assistant", "system", "tool", "unknown"])

  // path segments kept verbatim (architecture §5.5)
  const ROUTE_WORDS = Object.freeze(["c", "chat", "app", "conversation", "thread", "t"])

  const SITES = Object.freeze(["chatgpt.com", "claude.ai", "synthetic", "other"])

  // WAI-ARIA 1.2 roles (role field keeps only these tokens)
  const ARIA_ROLES = Object.freeze(("alert alertdialog application article banner blockquote button caption cell " +
    "checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory " +
    "document emphasis feed figure form generic grid gridcell group heading img image insertion link list " +
    "listbox listitem log main mark marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter " +
    "navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup " +
    "rowheader scrollbar search searchbox separator slider spinbutton status strong subscript superscript " +
    "switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem").split(" "))

  // standard HTML elements kept by name
  const HTML_TAGS = Object.freeze(("a abbr address area article aside audio b bdi bdo big blockquote body br button " +
    "canvas caption center cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed " +
    "fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 header hgroup hr html i iframe " +
    "img input ins kbd label legend li main map mark marquee math menu meter nav nobr object ol optgroup option " +
    "output p picture portal pre progress q rp rt ruby s samp search section select slot small source span " +
    "strike strong sub summary sup svg table tbody td textarea tfoot th thead time tr track tt u ul var video wbr").split(" "))

  // structural words a data-* attribute NAME may keep
  const DATA_NAME_WORDS = Object.freeze(("data role author message msg turn speaker sender from participant user " +
    "assistant model bot human system tool id testid test type kind conversation thread chat index state status " +
    "streaming label name content text response request query reply answer question prompt entry item list part " +
    "block element component start end scroll anchor view panel container wrapper root theme mode variant size " +
    "visible hidden open active selected key position order level layout editor").split(" "))

  // the only values enumerated attributes may keep
  const ENUMS = Object.freeze({
    type: ("text search email url tel password number range date month week time datetime-local color " +
      "checkbox radio file submit image reset button hidden").split(" "),
    "aria-live": ["off", "polite", "assertive"],
    "aria-busy": ["true", "false"],
    "aria-hidden": ["true", "false"],
    contenteditable: ["", "true", "false", "plaintext-only"],
    hidden: ["", "hidden", "until-found"]
  })

  // autocomplete is a token list; only these tokens are kept
  const AUTOCOMPLETE_TOKENS = Object.freeze(("on off name honorific-prefix given-name additional-name family-name " +
    "honorific-suffix nickname email username new-password current-password one-time-code organization-title " +
    "organization street-address address-line1 address-line2 address-line3 address-level1 address-level2 " +
    "address-level3 address-level4 country country-name postal-code cc-name cc-given-name cc-additional-name " +
    "cc-family-name cc-number cc-exp cc-exp-month cc-exp-year cc-csc cc-type transaction-currency " +
    "transaction-amount language bday bday-day bday-month bday-year sex tel tel-country-code tel-national " +
    "tel-area-code tel-local tel-extension impp url photo webauthn shipping billing home work mobile fax pager").split(" "))

  const ARIA_ROLE_SET = new Set(ARIA_ROLES)
  const HTML_TAG_SET = new Set(HTML_TAGS)
  const DATA_NAME_WORD_SET = new Set(DATA_NAME_WORDS)
  const AUTOCOMPLETE_SET = new Set(AUTOCOMPLETE_TOKENS)
  // a Map, so untrusted names can never hit Object.prototype members
  const ENUM_SETS = new Map(Object.entries(ENUMS).map(([k, v]) => [k, new Set(v)]))

  const LABEL_SET = new Set(LABELS)
  const SITE_NAME_SET = new Set(SITE_NAMES)
  const ROLE_WORD_SET = new Set(ROLE_WORDS)
  const EXPECTED_ROLE_SET = new Set(EXPECTED_ROLES)
  const ROUTE_WORD_SET = new Set(ROUTE_WORDS)
  const SITE_SET = new Set(SITES)

  const KEEP_SPACE = /[\t\n\r  ]/
  const ASCII_PUNCT = /[!-/:-@[-`{-~]/
  const SAFE_TEXT = /^[xX0\t\n\r  !-/:-@[-`{-~]*$/
  const FAKE_VALUE = /^[0-9a-fA-F_:.-]*$/
  const TAG_TOKEN = /^(#text|#shadow-root|[a-z][a-z0-9-]{0,63})$/
  const CUSTOM_TAG = /^[a-z][a-z0-9-]*-[a-z0-9-]*$/
  const DATA_NAME = /^data-[a-z0-9_.:-]{1,64}$/
  const CLASS_TOKEN = /^[\x21-\x7e]{1,64}$/
  const CLASS_FORBIDDEN = /["'`\\<>]/
  const LOCALE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?$/
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const SYNTHETIC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/

  const TIME_BASE = Date.UTC(2000, 0, 1)
  const TIME_STEP = 60 * 1000

  class SanitizeError extends Error {
    constructor(message, problems = []) {
      super(message)
      this.name = "SanitizeError"
      this.problems = problems
    }
  }

  /* =====================================
  Text
  ====================================== */

  const shapeText = (value) => {

    let out = ""

    for (const ch of String(value)) {
      if (/\p{Lu}/u.test(ch)) out += "X"
      else if (/\p{L}/u.test(ch)) out += "x"
      else if (/\p{N}/u.test(ch)) out += "0"
      else if (KEEP_SPACE.test(ch)) out += ch
      else if (/\s/u.test(ch)) out += " "
      else if (ASCII_PUNCT.test(ch)) out += ch
      else if (/[\p{M}\p{Cf}\p{Cc}]/u.test(ch)) continue
      else out += "*"
    }

    return out

  }

  const isLabel = (value) => LABEL_SET.has(String(value).trim())

  const sanitizeText = (value) =>
    isLabel(value) ? String(value) : shapeText(value)

  const isSafeText = (value) =>
    typeof value === "string" && (isLabel(value) || SAFE_TEXT.test(value))

  const sanitizeTitle = (value) =>
    String(value)
      .split(/(\s+)/)
      .map(part => SITE_NAME_SET.has(part) ? part : shapeText(part))
      .join("")

  const isSafeTitle = (value) =>
    typeof value === "string" &&
    value.split(/(\s+)/).every(part => SITE_NAME_SET.has(part) || SAFE_TEXT.test(part))

  /* =====================================
  Fake IDs: same shape, consistent within
  one fixture, numbered in order of first
  appearance per shape (so re-sanitizing a
  sanitized fixture reproduces it)
  ====================================== */

  const createIds = () => {

    const map = new Map()

    const counters = new Map()

    const fake = (raw) => {

      raw = String(raw)

      if (map.has(raw)) return map.get(raw)

      const chars = []

      const radix = []

      for (const ch of raw) {
        if (/[0-9]/.test(ch)) { chars.push("0"); radix.push(10) }
        else if (/[a-z]/.test(ch)) { chars.push("a"); radix.push(6) }
        else if (/[A-Z]/.test(ch)) { chars.push("A"); radix.push(6) }
        else { chars.push("-_:.".includes(ch) ? ch : "_"); radix.push(0) }
      }

      const shape = chars.join("")

      let out

      if (!radix.some(Boolean)) out = shape

      else {

        const n = (counters.get(shape) || 0) + 1

        counters.set(shape, n)

        let m = n

        for (let i = chars.length - 1; i >= 0 && m > 0; i--) {
          if (!radix[i]) continue
          chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + (m % radix[i]))
          m = Math.floor(m / radix[i])
        }

        // more distinct values of this shape than it can encode: drop
        out = m > 0 ? null : chars.join("")

      }

      map.set(raw, out)

      return out

    }

    return { fake }

  }

  const isIdLike = (segment) =>
    UUID.test(segment) ||
    (/^[A-Za-z0-9_-]{10,}$/.test(segment) && /[A-Za-z]/.test(segment) && /[0-9]/.test(segment))

  const sanitizeSegment = (segment, ids) => {
    if (segment === "" || ROUTE_WORD_SET.has(segment)) return segment
    if (isIdLike(segment)) return ids.fake(segment) ?? "x"
    return shapeText(segment)
  }

  const sanitizePath = (path, ids) => {
    const clean = String(path).split(/[?#]/)[0] || "/"
    const absolute = clean.startsWith("/") ? clean : `/${clean}`
    return absolute.split("/").map(s => sanitizeSegment(s, ids)).join("/")
  }

  const isSafePath = (path) =>
    typeof path === "string" &&
    path.startsWith("/") &&
    path.split("/").every(s =>
      s === "" || ROUTE_WORD_SET.has(s) || SAFE_TEXT.test(s) || FAKE_VALUE.test(s)
    )

  /* =====================================
  Datetimes -> synthetic, order-preserving
  ====================================== */

  const createTimes = (trees) => {

    const seen = new Set()

    const visit = (node) => {
      if (!node || typeof node !== "object") return
      const value = node.attrs?.datetime
      if (typeof value === "string" && !Number.isNaN(Date.parse(value)))
        seen.add(Date.parse(value))
      ;(node.children || []).forEach(visit)
    }

    trees.forEach(tree => visit(tree?.root))

    const rank = new Map(
      [...seen].sort((a, b) => a - b).map((ms, i) => [ms, i])
    )

    return (value) => {
      const ms = Date.parse(value)
      if (Number.isNaN(ms) || !rank.has(ms)) return null
      return new Date(TIME_BASE + rank.get(ms) * TIME_STEP).toISOString()
    }

  }

  /* =====================================
  Descriptor trees
  ====================================== */

  const NEVER = new Set(["script", "style", "noscript", "template", "link", "meta", "head", "base", "mindbridge-consent"])

  const ELEMENT_FLAG_KEYS = ["hidden", "visuallyHidden", "scrollable", "columnReverse", "fixed", "sticky"]

  const OMITTED = new Set(["hidden", "editable", "form-control", "embedded", "media"])

  const int = (n) => Number.isFinite(n) ? Math.round(n) : 0

  const sanitizeEnum = (name, value) => {
    if (name === "autocomplete") {
      const tokens = value.toLowerCase().split(/\s+/).filter(t => AUTOCOMPLETE_SET.has(t))
      return tokens.length ? tokens.join(" ") : null
    }
    return ENUM_SETS.get(name)?.has(value) ? value : null
  }

  const isSafeEnum = (name, value) =>
    name === "autocomplete"
      ? value.split(" ").every(t => AUTOCOMPLETE_SET.has(t))
      : !!ENUM_SETS.get(name)?.has(value)

  const sanitizeRole = (role) => {
    if (typeof role !== "string") return null
    const tokens = role.trim().toLowerCase().split(/\s+/).filter(t => ARIA_ROLE_SET.has(t))
    return tokens.length ? tokens.join(" ") : null
  }

  const isSafeRole = (role) =>
    role === null || (typeof role === "string" && role.split(" ").every(t => ARIA_ROLE_SET.has(t)))

  // standard tags kept; custom elements -> same-shape fake; else "unknown"
  const sanitizeTag = (tag, ctx) => {
    if (tag === "#text" || tag === "#shadow-root" || tag === "unknown") return tag
    if (!TAG_TOKEN.test(tag)) return "unknown"
    if (HTML_TAG_SET.has(tag)) return tag
    if (CUSTOM_TAG.test(tag)) {
      const fake = ctx.tags.fake(tag)
      return fake && CUSTOM_TAG.test(fake) ? fake : "unknown"
    }
    return "unknown"
  }

  const isSafeTag = (tag) =>
    tag === "#text" || tag === "#shadow-root" || tag === "unknown" ||
    HTML_TAG_SET.has(tag) || (CUSTOM_TAG.test(tag) && FAKE_VALUE.test(tag))

  const sanitizeClass = (value, ctx) => {
    const tokens =
      value.split(/\s+/)
        .filter(t => CLASS_TOKEN.test(t) && !CLASS_FORBIDDEN.test(t))
        .map(t => ctx.classes.fake(t))
        .filter(t => t && CLASS_TOKEN.test(t))
    return tokens.length ? tokens.join(" ") : null
  }

  // "data-message-author-role": known words kept, others faked
  const sanitizeDataName = (name, ctx) => {
    const rest = name.slice(5)
    const parts = rest.split(/([-_.:])/)
    const out = parts.map(part =>
      part === "" || "-_.:".includes(part) || DATA_NAME_WORD_SET.has(part)
        ? part
        : ctx.names.fake(part)
    )
    if (out.some(p => p === null)) return null
    const result = `data-${out.join("")}`
    return DATA_NAME.test(result) ? result : null
  }

  const isSafeDataName = (name) =>
    DATA_NAME.test(name) &&
    name.slice(5).split(/[-_.:]/).every(part =>
      part === "" || DATA_NAME_WORD_SET.has(part) || /^[0-9a-f]+$/.test(part)
    )

  const sanitizeAttrs = (attrs, tag, ctx) => {

    const out = {}

    for (const [name, value] of Object.entries(attrs || {})) {

      if (!Descriptor.isAllowedAttr(name, tag)) continue

      if (name.startsWith("data-")) {
        const safeName = sanitizeDataName(name, ctx)
        // unencodable or colliding names are dropped (first one wins)
        if (!safeName || safeName in out) continue
        const v = value === null || value === undefined ? null : String(value)
        out[safeName] = v === null ? null : ROLE_WORD_SET.has(v) ? v : ctx.ids.fake(v)
        continue
      }

      if (value === null || value === undefined) { out[name] = null; continue }

      const v = String(value)

      if (name === "class") {
        const safe = sanitizeClass(v, ctx)
        if (safe) out.class = safe
      }

      else if (name === "aria-label" || name === "aria-labelledby")
        out[name] = sanitizeText(v)

      else if (name === "datetime")
        out[name] = ctx.time(v)

      else
        out[name] = sanitizeEnum(name, v)

    }

    return out

  }

  const sanitizeNode = (node, ctx) => {

    if (!node || typeof node !== "object") return null

    if (NEVER.has(node.tag)) return null

    const tag = sanitizeTag(String(node.tag), ctx)

    const isText = tag === "#text"

    const isShadow = tag === "#shadow-root"

    const flags = {}

    const raw = node.flags || {}

    if (isText) {
      if (raw.truncated === true) flags.truncated = true
    }

    else if (!isShadow) {
      ELEMENT_FLAG_KEYS.forEach(key => { if (raw[key] === true) flags[key] = true })
      if (flags.scrollable && raw.scroll && typeof raw.scroll === "object")
        flags.scroll = {
          top: int(raw.scroll.top),   // may be negative (column-reverse)
          height: Math.max(0, int(raw.scroll.height)),
          client: Math.max(0, int(raw.scroll.client))
        }
      if (OMITTED.has(raw.omitted)) flags.omitted = raw.omitted
    }

    const rect =
      !isText && !isShadow && node.rect && typeof node.rect === "object"
        ? { x: int(node.rect.x), y: int(node.rect.y), w: int(node.rect.w), h: int(node.rect.h) }
        : null

    // document order: this node's attributes before its children, so
    // fake values are numbered in the order they appear on the page
    const attrs = isText || isShadow ? {} : sanitizeAttrs(node.attrs, tag, ctx)

    const children =
      isText || flags.omitted
        ? []
        : (node.children || []).map(child => sanitizeNode(child, ctx)).filter(Boolean)

    return {
      tag,
      role: isText || isShadow ? null : sanitizeRole(node.role),
      attrs,
      text: isText ? sanitizeText(String(node.text ?? "")) : null,
      rect,
      flags,
      children
    }

  }

  const countNodes = (node) =>
    node ? 1 + node.children.reduce((sum, child) => sum + countNodes(child), 0) : 0

  const sanitizeTree = (tree, ctx) => {
    const root = sanitizeNode(tree.root, ctx)
    return {
      format: Descriptor.FORMAT,
      version: Descriptor.VERSION,
      truncated: tree.truncated === true,
      nodeCount: countNodes(root),
      root
    }
  }

  /* =====================================
  Fixture schema
  ====================================== */

  const EXPECTED_KEYS = "conversationId,eligible,messageCount,roles,title"

  const emptyExpected = () => ({
    eligible: null,
    messageCount: null,
    roles: null,
    conversationId: null,
    title: null
  })

  const validateExpected = (expected, fail) => {

    if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
      fail("$.expected", "must be an object")
      return
    }

    if (Object.keys(expected).sort().join(",") !== EXPECTED_KEYS)
      fail("$.expected", "must have exactly eligible, messageCount, roles, conversationId, title")

    const { eligible, messageCount, roles, conversationId, title } = expected

    if (eligible !== null && typeof eligible !== "boolean")
      fail("$.expected.eligible", "must be boolean or null")

    if (messageCount !== null && !(Number.isInteger(messageCount) && messageCount >= 0))
      fail("$.expected.messageCount", "must be a non-negative integer or null")

    if (roles !== null) {
      if (!Array.isArray(roles) || !roles.every(r => EXPECTED_ROLE_SET.has(r)))
        fail("$.expected.roles", "must be null or an array of user|assistant|system|tool|unknown")
      else if (Number.isInteger(messageCount) && roles.length !== messageCount)
        fail("$.expected.roles", "length must equal messageCount")
    }

    if (conversationId !== null && (typeof conversationId !== "string" || !conversationId))
      fail("$.expected.conversationId", "must be a non-empty string or null")

    if (title !== null && typeof title !== "string")
      fail("$.expected.title", "must be a string or null")

  }

  // raw: true accepts a recorder fixture that hasn't been sanitized yet
  const validateFixture = (fixture, { raw = false } = {}) => {

    const errors = []

    const fail = (path, rule) => {
      if (errors.length < 50) errors.push(`${path}: ${rule}`)
    }

    const tree = (value, path) => {
      const result = Descriptor.validate(value)
      result.errors.forEach(e => fail(path, e))
    }

    if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
      fail("$", "fixture must be an object")
      return { ok: false, errors }
    }

    if (fixture.format !== FIXTURE_FORMAT) fail("$.format", "unknown format")

    if (fixture.version !== FIXTURE_VERSION) fail("$.version", "unsupported version")

    const kind = fixture.kind

    if (kind !== "page" && kind !== "replay") fail("$.kind", "must be page or replay")

    const expectedTop =
      kind === "replay"
        ? "expected,format,frames,kind,meta,page,version"
        : "expected,format,kind,meta,page,tree,version"

    if (Object.keys(fixture).sort().join(",") !== expectedTop)
      fail("$", "unexpected or missing top-level keys")

    const meta = fixture.meta

    if (!meta || typeof meta !== "object") fail("$.meta", "must be an object")
    else {
      if (typeof meta.site !== "string") fail("$.meta.site", "must be a string")
      if (typeof meta.locale !== "string") fail("$.meta.locale", "must be a string")
      if (typeof meta.synthetic !== "boolean") fail("$.meta.synthetic", "must be boolean")
      if (meta.descriptorVersion !== Descriptor.VERSION) fail("$.meta.descriptorVersion", "unsupported")
      if (!raw) {
        if (meta.sanitizerVersion !== SANITIZER_VERSION) fail("$.meta.sanitizerVersion", "missing or unsupported")
        if (!SITE_SET.has(meta.site)) fail("$.meta.site", "not an allowed site value")
        if (meta.locale !== "" && !LOCALE.test(meta.locale)) fail("$.meta.locale", "invalid")
        const keys = Object.keys(meta).sort().join(",")
        if (keys !== "descriptorVersion,locale,sanitizerVersion,site,synthetic")
          fail("$.meta", "unexpected or missing keys")
      }
    }

    const page = fixture.page

    if (!page || typeof page !== "object") fail("$.page", "must be an object")
    else {
      if (typeof page.path !== "string" || page.path.length > 2048) fail("$.page.path", "must be a string")
      else if (!raw && !page.path.startsWith("/")) fail("$.page.path", "must start with /")
      if (typeof page.title !== "string" || page.title.length > 1000) fail("$.page.title", "must be a string")
      if (!raw && Object.keys(page).sort().join(",") !== "path,title,viewport")
        fail("$.page", "must have exactly path, title, viewport")
      if (!raw && page.viewport && typeof page.viewport === "object" &&
          Object.keys(page.viewport).sort().join(",") !== "h,w")
        fail("$.page.viewport", "must have exactly w, h")
      const vp = page.viewport
      const size = raw ? Number.isFinite : Number.isInteger
      if (!vp || !size(vp.w) || !size(vp.h) || vp.w < 0 || vp.h < 0)
        fail("$.page.viewport", raw ? "must be numeric {w,h}" : "must be integer {w,h}")
    }

    if (kind === "page") tree(fixture.tree, "$.tree")

    if (kind === "replay") {

      const frames = fixture.frames

      if (!Array.isArray(frames) || !frames.length || frames.length > MAX_FRAMES)
        fail("$.frames", `must be an array of 1..${MAX_FRAMES} frames`)

      else {
        let last = -Infinity
        frames.forEach((frame, i) => {
          const path = `$.frames[${i}]`
          if (!frame || typeof frame !== "object") { fail(path, "must be an object"); return }
          if (Object.keys(frame).sort().join(",") !== "path,t,title,tree")
            fail(path, "must have exactly t, path, title, tree")
          if (!Number.isFinite(frame.t) || frame.t < 0) fail(`${path}.t`, "must be a non-negative number")
          else if (frame.t < last) fail(`${path}.t`, "frames must be in time order")
          else last = frame.t
          if (!raw && !Number.isInteger(frame.t)) fail(`${path}.t`, "must be an integer")
          if (typeof frame.path !== "string") fail(`${path}.path`, "must be a string")
          if (typeof frame.title !== "string") fail(`${path}.title`, "must be a string")
          tree(frame.tree, `${path}.tree`)
        })
      }

    }

    validateExpected(fixture.expected, fail)

    return { ok: errors.length === 0, errors }

  }

  /* =====================================
  sanitize(raw) -> sanitized fixture
  ====================================== */

  const sanitize = (input) => {

    // Work on a plain JSON copy: no getters, prototypes, functions or
    // shared references can change between validation and output
    let fixture

    try { fixture = JSON.parse(JSON.stringify(input)) }
    catch { throw new SanitizeError("fixture is not plain JSON data; nothing was sanitized") }

    const check = validateFixture(fixture, { raw: true })

    if (!check.ok)
      throw new SanitizeError("fixture is malformed; nothing was sanitized", check.errors)

    const ids = createIds()

    const trees =
      fixture.kind === "page" ? [fixture.tree] : fixture.frames.map(f => f.tree)

    // separate fake-name spaces, so tags/classes/names never shift ID numbering
    const ctx = {
      ids,
      tags: createIds(),
      classes: createIds(),
      names: createIds(),
      time: createTimes(trees)
    }

    const out = {
      format: FIXTURE_FORMAT,
      version: FIXTURE_VERSION,
      kind: fixture.kind,
      meta: {
        site: SITE_SET.has(fixture.meta.site) ? fixture.meta.site : "other",
        locale: LOCALE.test(fixture.meta.locale) ? fixture.meta.locale : "",
        synthetic: fixture.meta.synthetic === true,
        descriptorVersion: Descriptor.VERSION,
        sanitizerVersion: SANITIZER_VERSION
      },
      page: {
        path: sanitizePath(fixture.page.path, ids),
        title: sanitizeTitle(fixture.page.title),
        viewport: { w: int(fixture.page.viewport.w), h: int(fixture.page.viewport.h) }
      }
    }

    if (fixture.kind === "page")
      out.tree = sanitizeTree(fixture.tree, ctx)

    else
      out.frames = fixture.frames.map(frame => ({
        t: Math.max(0, Math.round(frame.t)),
        path: sanitizePath(frame.path, ids),
        title: sanitizeTitle(frame.title),
        tree: sanitizeTree(frame.tree, ctx)
      }))

    const expected = fixture.expected || emptyExpected()

    out.expected = {
      eligible: expected.eligible,
      messageCount: expected.messageCount,
      roles: expected.roles === null ? null : [...expected.roles],
      conversationId:
        expected.conversationId === null ? null : sanitizeSegment(expected.conversationId, ids),
      title: expected.title === null ? null : sanitizeTitle(expected.title)
    }

    const after = validateFixture(out)

    if (!after.ok)
      throw new SanitizeError("sanitized fixture failed validation", after.errors)

    return out

  }

  /* =====================================
  isSanitized(fixture) -> { ok, problems }
  ====================================== */

  const deepEqual = (a, b) => {
    if (a === b) return true
    if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false
    if (Array.isArray(a) !== Array.isArray(b)) return false
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    return ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]))
  }

  const isSanitized = (fixture) => {

    const problems = []

    const flag = (path, rule) => {
      if (problems.length < 50) problems.push(`${path}: ${rule}`)
    }

    const shape = validateFixture(fixture)

    if (!shape.ok) {
      shape.errors.forEach(e => problems.push(e))
      return { ok: false, problems }
    }

    const checkNode = (node, path) => {

      if (node.tag === "#text" && !isSafeText(node.text))
        flag(`${path}.text`, "text is not sanitized")

      for (const [name, value] of Object.entries(node.attrs)) {

        if (value === null) continue

        const at = `${path}.attrs`

        if (name.startsWith("data-")) {
          if (!ROLE_WORD_SET.has(value) && !FAKE_VALUE.test(value)) flag(at, "data value is not sanitized")
        }
        else if (name === "class") {
          if (!value.split(" ").every(t => FAKE_VALUE.test(t))) flag(at, "class tokens are not sanitized")
        }
        else if (name === "aria-label" || name === "aria-labelledby") {
          if (!isSafeText(value)) flag(at, "label is not sanitized")
        }
        else if (name === "datetime") {
          if (!SYNTHETIC_TIME.test(value) || Date.parse(value) < TIME_BASE) flag(at, "datetime is not synthetic")
        }
        else if (!isSafeEnum(name, value)) flag(at, "attribute value is not an allowed value")

      }

      for (const name of Object.keys(node.attrs))
        if (name.startsWith("data-") && !isSafeDataName(name))
          flag(`${path}.attrs`, "data-* name is not sanitized")

      if (!isSafeTag(node.tag)) flag(`${path}.tag`, "tag is not sanitized")

      if (!isSafeRole(node.role)) flag(`${path}.role`, "role is not an ARIA role")

      node.children.forEach((child, i) => checkNode(child, `${path}.children[${i}]`))

    }

    if (!isSafePath(fixture.page.path)) flag("$.page.path", "path is not sanitized")

    if (!isSafeTitle(fixture.page.title)) flag("$.page.title", "title is not sanitized")

    if (fixture.kind === "page") checkNode(fixture.tree.root, "$.tree.root")

    else
      fixture.frames.forEach((frame, i) => {
        if (!isSafePath(frame.path)) flag(`$.frames[${i}].path`, "path is not sanitized")
        if (!isSafeTitle(frame.title)) flag(`$.frames[${i}].title`, "title is not sanitized")
        checkNode(frame.tree.root, `$.frames[${i}].tree.root`)
      })

    const { conversationId, title } = fixture.expected

    if (conversationId !== null && !SAFE_TEXT.test(conversationId) && !FAKE_VALUE.test(conversationId))
      flag("$.expected.conversationId", "is not sanitized")

    if (title !== null && !isSafeTitle(title)) flag("$.expected.title", "is not sanitized")

    // the decisive check: a sanitized fixture is a fixed point
    let again = null

    try { again = sanitize(fixture) }
    catch { flag("$", "could not be re-sanitized") }

    if (again && !deepEqual(again, fixture))
      flag("$", "re-sanitizing changes it (contains unsanitized data)")

    return { ok: problems.length === 0, problems }

  }

  return {
    FIXTURE_FORMAT,
    FIXTURE_VERSION,
    SANITIZER_VERSION,
    LABELS,
    SITE_NAMES,
    ROLE_WORDS,
    EXPECTED_ROLES,
    ROUTE_WORDS,
    ARIA_ROLES,
    HTML_TAGS,
    DATA_NAME_WORDS,
    ENUMS,
    AUTOCOMPLETE_TOKENS,
    MAX_FRAMES,
    SanitizeError,
    sanitize,
    isSanitized,
    validateFixture,
    emptyExpected,
    sanitizeText,
    sanitizeTitle,
    sanitizePath: (path) => sanitizePath(path, createIds()),
    deepEqual
  }

})()
