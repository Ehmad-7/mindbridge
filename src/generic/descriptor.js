/* =========================================
MindBridge page descriptor (P0)

NOT LOADED BY THE EXTENSION. Phase P0 of
docs/generic-capture-architecture.md: this
file is used only by the DevTools fixture
recorder (tools/fixtures) and by tests. It
is not in manifest.json and nothing in the
extension imports or injects it.

A descriptor is a structural copy of part
of a page: tag, role, a strict allow-list of
attributes, visible text, layout rect and a
few style flags. It is what the future
generic engine will read instead of the
live DOM, so the engine can be tested in
Node against recorded fixtures.

Never recorded: input/textarea/select
values, text typed into editable regions,
href/src or any other URL, ids, inline
scripts/styles, iframe contents, media.

The descriptor is NOT sanitized: page text
is kept as-is. Fixtures must go through
tools/fixtures/sanitize.js before they are
output or committed.
========================================= */

globalThis.MindBridgeDescriptor = (() => {

  const FORMAT = "mindbridge-descriptor"

  const VERSION = 1

  const LIMITS = {
    maxNodes: 8000,
    maxDepth: 100,
    maxText: 10000,     // characters per text node
    maxLabel: 200,      // aria-label / resolved aria-labelledby
    maxClassTokens: 32,
    maxDataAttrs: 16
  }

  // MindBridge's own restore-consent overlay (src/content/consent.js)
  const OWN_TAGS = new Set(["mindbridge-consent"])

  // dropped entirely (with their subtree)
  const SKIP_TAGS = new Set([
    "script", "style", "noscript", "template",
    "link", "meta", "head", "base"
  ])

  // recorded as a leaf; their contents are never read
  const OMIT = {
    "form-control": new Set(["input", "textarea", "select", "option", "optgroup", "datalist"]),
    embedded: new Set(["iframe", "frame", "frameset", "object", "embed", "portal"]),
    media: new Set(["img", "picture", "video", "audio", "canvas", "svg", "math", "source", "track"])
  }

  // attributes allowed on any element
  const GLOBAL_ATTRS = new Set([
    "aria-label", "aria-labelledby", "aria-live", "aria-busy",
    "aria-hidden", "hidden", "contenteditable", "class"
  ])

  // attributes allowed only on some elements
  // a Map, not an object: attribute names like "__proto__" or
  // "constructor" must not resolve to Object.prototype members
  const TAG_ATTRS = new Map([
    ["type", new Set(["input", "button"])],
    ["autocomplete", new Set(["input", "form", "select", "textarea"])],
    ["datetime", new Set(["time"])]
  ])

  const DATA_NAME = /^data-[a-z0-9_.:-]{1,64}$/

  // data-* values are kept only when short and token-like
  const DATA_VALUE = /^[A-Za-z0-9_:.-]{0,64}$/

  const CLASS_TOKEN = /^[\x21-\x7e]{1,64}$/

  const CLASS_FORBIDDEN = /["'`\\<>]/

  // tags a descriptor may carry; anything else is recorded as "unknown"
  const TAG_NAME = /^(#text|#shadow-root|[a-z][a-z0-9-]{0,63})$/

  // non-label, non-data, non-class attribute values are clipped to this
  const MAX_ATTR = 64

  const ELEMENT_FLAGS = new Set([
    "hidden", "visuallyHidden", "scrollable", "columnReverse",
    "fixed", "sticky", "scroll", "omitted"
  ])

  const OMITTED_REASONS = new Set([
    "hidden", "editable", "form-control", "embedded", "media"
  ])

  const isAllowedAttr = (name, tag) =>
    GLOBAL_ATTRS.has(name) ||
    DATA_NAME.test(name) ||
    (TAG_ATTRS.get(name)?.has(tag) ?? false)

  /* =====================================
  describe(root, env)

  root: an Element (or Document, whose
  documentElement is used)
  env:  { getComputedStyle, document,
          ...LIMITS overrides }
  ====================================== */

  const describe = (root, env) => {

    const options = env !== null && typeof env === "object" ? env : {}

    // Read each option ONCE (a getter can't pass the check and then
    // return something else). Overrides may only LOWER a limit;
    // anything that isn't a positive integer below the default is
    // ignored, so describe() never exceeds what validate() accepts.
    const read = (key) => {
      try { return options[key] }
      catch { return undefined }
    }

    const limits = { ...LIMITS }

    for (const key of Object.keys(LIMITS)) {
      const value = read(key)
      if (Number.isInteger(value) && value > 0 && value < LIMITS[key])
        limits[key] = value
    }

    const envStyle = read("getComputedStyle")

    const envDocument = read("document")

    const getStyle =
      (typeof envStyle === "function" ? envStyle : null) ||
      (typeof globalThis.getComputedStyle === "function"
        ? globalThis.getComputedStyle.bind(globalThis)
        : null)

    const doc =
      envDocument || root?.ownerDocument || globalThis.document || null

    if (root && root.nodeType === 9) root = root.documentElement

    if (!root || root.nodeType !== 1)
      throw new TypeError("describe: root must be an Element")

    let nodeCount = 0

    let truncated = false

    const styleOf = (el) => {
      try { return getStyle ? getStyle(el) || {} : {} }
      catch { return {} }
    }

    // non-finite layout values (NaN, Infinity) become 0
    const toInt = (n) => {
      const v = Number(n)
      return Number.isFinite(v) ? Math.round(v) : 0
    }

    const rectOf = (el) => {
      try {
        const r = el.getBoundingClientRect?.()
        if (!r) return null
        return {
          x: toInt(r.x ?? r.left),
          y: toInt(r.y ?? r.top),
          w: Math.max(0, toInt(r.width)),
          h: Math.max(0, toInt(r.height))
        }
      }
      catch { return null }
    }

    const clip = (s, max) =>
      s.length > max ? s.slice(0, max) : s

    const editableValue = (el) => {
      const ce = el.getAttribute?.("contenteditable")
      return (
        (ce != null && String(ce).toLowerCase() !== "false") ||
        el.getAttribute?.("role") === "textbox" ||
        el.isContentEditable === true
      )
    }

    // a label target inside a form control or editable region could
    // hold typed text (e.g. a draft): never copy its text
    const isPrivateTarget = (el) => {
      for (let n = el, i = 0; n && n.nodeType === 1 && i < 256; n = n.parentNode, i++) {
        const tag = String(n.localName || n.tagName || "").toLowerCase()
        if (OMIT["form-control"].has(tag) || editableValue(n)) return true
      }
      return false
    }

    const resolveLabelledBy = (value) => {
      if (typeof doc?.getElementById !== "function") return null
      const text =
        String(value).split(/\s+/).filter(Boolean)
          .map(id => {
            const target = doc.getElementById(id)
            return target && !isPrivateTarget(target) ? target.textContent || "" : ""
          })
          .join(" ").replace(/\s+/g, " ").trim()
      return text ? clip(text, limits.maxLabel) : null
    }

    const attrsOf = (el, tag) => {

      const attrs = {}

      let dataCount = 0

      const names =
        typeof el.getAttributeNames === "function"
          ? el.getAttributeNames()
          : Array.from(el.attributes || [], a => a.name)

      for (const raw of names) {

        const name = String(raw).toLowerCase()

        if (name === "role" || !isAllowedAttr(name, tag)) continue

        const got = el.getAttribute(name)

        if (got == null) continue

        const value = String(got)

        if (name.startsWith("data-")) {
          if (dataCount >= limits.maxDataAttrs) continue
          dataCount++
          attrs[name] = DATA_VALUE.test(value) ? value : null
        }

        else if (name === "class") {
          const tokens =
            value.split(/\s+/)
              .filter(t => CLASS_TOKEN.test(t) && !CLASS_FORBIDDEN.test(t))
              .slice(0, limits.maxClassTokens)
          if (tokens.length) attrs.class = tokens.join(" ")
        }

        else if (name === "aria-labelledby")
          attrs[name] = resolveLabelledBy(value)

        else if (name === "aria-label")
          attrs[name] = clip(value, limits.maxLabel)

        else
          attrs[name] = clip(value, MAX_ATTR)

      }

      return attrs

    }

    const roleOf = (el) => {
      const role = el.getAttribute?.("role")
      return role ? clip(role.trim(), 64) || null : null
    }

    const isEditable = (el) => editableValue(el)

    const flagsOf = (el, style, rect) => {

      const flags = {}

      const hidden =
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse" ||
        el.hasAttribute?.("hidden")

      if (hidden) flags.hidden = true

      const positioned =
        style.position === "absolute" || style.position === "fixed"

      const clipped =
        /rect\(\s*0(px)?[\s,]+0(px)?[\s,]+0(px)?[\s,]+0(px)?\s*\)/.test(style.clip || "") ||
        /inset\(\s*(50|100)%/.test(style.clipPath || "")

      if (
        !hidden &&
        ((positioned && rect && rect.w <= 1 && rect.h <= 1) || clipped)
      ) flags.visuallyHidden = true

      if (style.position === "fixed") flags.fixed = true

      if (style.position === "sticky") flags.sticky = true

      if (
        /flex/.test(style.display || "") &&
        style.flexDirection === "column-reverse"
      ) flags.columnReverse = true

      const overflowY = style.overflowY || style.overflow || ""

      if (
        /auto|scroll|overlay/.test(overflowY) &&
        toInt(el.scrollHeight) > toInt(el.clientHeight)
      ) {
        flags.scrollable = true
        // top can be NEGATIVE: Chrome reports scrollTop <= 0 in
        // column-reverse scroll containers (0 = scrolled to the end)
        flags.scroll = {
          top: toInt(el.scrollTop),
          height: Math.max(0, toInt(el.scrollHeight)),
          client: Math.max(0, toInt(el.clientHeight))
        }
      }

      return flags

    }

    const textNode = (node, preformatted) => {

      const data = String(node.data ?? node.nodeValue ?? "")

      if (!preformatted && !data.trim()) return null

      const out = {
        tag: "#text",
        role: null,
        attrs: {},
        text: clip(data, limits.maxText),
        rect: null,
        flags: {},
        children: []
      }

      if (data.length > limits.maxText) out.flags.truncated = true

      return out

    }

    // depth: depth of the node being created (root = 0)
    const walk = (node, depth, preformatted) => {

      if (nodeCount >= limits.maxNodes) { truncated = true; return null }

      if (node.nodeType === 3) {
        const out = textNode(node, preformatted)
        if (out) nodeCount++
        return out
      }

      if (node.nodeType !== 1) return null

      const rawTag = String(node.localName || node.tagName || "").toLowerCase()

      if (!rawTag || SKIP_TAGS.has(rawTag) || OWN_TAGS.has(rawTag)) return null

      const tag = TAG_NAME.test(rawTag) ? rawTag : "unknown"

      const style = styleOf(node)

      const rect = rectOf(node)

      const role = roleOf(node)

      const attrs = attrsOf(node, tag)

      const flags = flagsOf(node, style, rect)

      const out = { tag, role, attrs, text: null, rect, flags, children: [] }

      nodeCount++

      let omitted = null

      if (flags.hidden) omitted = "hidden"
      else if (isEditable(node)) omitted = "editable"
      else
        for (const [reason, tags] of Object.entries(OMIT))
          if (tags.has(tag)) { omitted = reason; break }

      if (omitted) { flags.omitted = omitted; return out }

      if (depth >= limits.maxDepth) {
        if (node.childNodes?.length || node.shadowRoot) truncated = true
        return out
      }

      const pre =
        preformatted || tag === "pre" || /^pre/.test(style.whiteSpace || "")

      // open shadow root first (rendered content), then light DOM
      const shadow = node.shadowRoot

      if (shadow && shadow.childNodes) {

        if (nodeCount >= limits.maxNodes) { truncated = true; return out }

        const host = {
          tag: "#shadow-root",
          role: null,
          attrs: {},
          text: null,
          rect: null,
          flags: {},
          children: []
        }

        nodeCount++

        if (depth + 1 >= limits.maxDepth) {
          if (shadow.childNodes.length) truncated = true
        }
        else
          for (const child of shadow.childNodes) {
            const d = walk(child, depth + 2, pre)
            if (d) host.children.push(d)
          }

        out.children.push(host)

      }

      for (const child of node.childNodes || []) {
        const d = walk(child, depth + 1, pre)
        if (d) out.children.push(d)
      }

      return out

    }

    const tree = walk(root, 0, false)

    return {
      format: FORMAT,
      version: VERSION,
      truncated,
      nodeCount,
      root: tree
    }

  }

  /* =====================================
  validate(tree) -> { ok, errors }

  Structural check of a descriptor tree.
  Error messages name paths and rules only,
  never values.
  ====================================== */

  const validate = (tree) => {

    const errors = []

    const fail = (path, rule) => {
      if (errors.length < 50) errors.push(`${path}: ${rule}`)
    }

    const isInt = (n) => Number.isInteger(n)

    if (!tree || typeof tree !== "object") {
      fail("$", "tree must be an object")
      return { ok: false, errors }
    }

    if (tree.format !== FORMAT) fail("$.format", "unknown format")

    if (tree.version !== VERSION) fail("$.version", "unsupported version")

    if (typeof tree.truncated !== "boolean") fail("$.truncated", "must be boolean")

    if (!isInt(tree.nodeCount) || tree.nodeCount < 0) fail("$.nodeCount", "must be a non-negative integer")
    else if (tree.nodeCount > LIMITS.maxNodes) fail("$.nodeCount", "exceeds the node limit")

    let counted = 0

    // depth: root = 0, as in describe(); nothing deeper than maxDepth
    const checkNode = (node, path, depth) => {

      if (depth > LIMITS.maxDepth) { fail(path, "exceeds the depth limit"); return }

      if (counted >= LIMITS.maxNodes) { fail(path, "exceeds the node limit"); return }

      if (!node || typeof node !== "object" || Array.isArray(node)) {
        fail(path, "node must be an object")
        return
      }

      counted++

      const keys = Object.keys(node).sort().join(",")

      if (keys !== "attrs,children,flags,rect,role,tag,text")
        fail(path, "node must have exactly tag, role, attrs, text, rect, flags, children")

      const { tag, role, attrs, text, rect, flags, children } = node

      if (typeof tag !== "string" || !TAG_NAME.test(tag))
        fail(`${path}.tag`, "invalid tag")

      if (SKIP_TAGS.has(tag) || OWN_TAGS.has(tag))
        fail(`${path}.tag`, "tag must never be recorded")

      if (role !== null && (typeof role !== "string" || role.length > 64))
        fail(`${path}.role`, "must be null or a short string")

      if (!attrs || typeof attrs !== "object" || Array.isArray(attrs))
        fail(`${path}.attrs`, "must be an object")
      else {

        let dataCount = 0

        for (const [name, value] of Object.entries(attrs)) {

          if (!isAllowedAttr(name, tag)) {
            fail(`${path}.attrs`, "attribute not allow-listed")
            continue
          }

          if (value !== null && typeof value !== "string") {
            fail(`${path}.attrs`, "attribute values must be strings or null")
            continue
          }

          if (name.startsWith("data-")) {
            dataCount++
            if (value !== null && !DATA_VALUE.test(value))
              fail(`${path}.attrs`, "data-* value is not a short token")
          }

          else if (name === "class") {
            const tokens = value === null ? [] : value.split(" ")
            if (
              value === null ||
              tokens.length > LIMITS.maxClassTokens ||
              !tokens.every(t => CLASS_TOKEN.test(t) && !CLASS_FORBIDDEN.test(t))
            ) fail(`${path}.attrs`, "class must be up to the token limit of valid tokens")
          }

          else if (name === "aria-label" || name === "aria-labelledby") {
            if (value !== null && value.length > LIMITS.maxLabel)
              fail(`${path}.attrs`, "label exceeds the label limit")
          }

          else if (value !== null && value.length > MAX_ATTR)
            fail(`${path}.attrs`, "attribute value exceeds the length limit")

        }

        if (dataCount > LIMITS.maxDataAttrs)
          fail(`${path}.attrs`, "too many data-* attributes")

      }

      if (!flags || typeof flags !== "object" || Array.isArray(flags))
        fail(`${path}.flags`, "must be an object")

      if (!Array.isArray(children)) {
        fail(`${path}.children`, "must be an array")
        return
      }

      if (tag === "#text") {

        if (typeof text !== "string") fail(`${path}.text`, "text node needs text")
        else if (text.length > LIMITS.maxText) fail(`${path}.text`, "exceeds the text limit")
        if (role !== null || rect !== null) fail(path, "text node has no role or rect")
        if (attrs && Object.keys(attrs).length) fail(`${path}.attrs`, "text node has no attrs")
        if (children.length) fail(`${path}.children`, "text node has no children")
        if (flags && Object.keys(flags).some(k => k !== "truncated" || flags[k] !== true))
          fail(`${path}.flags`, "text node allows only truncated")
        return

      }

      if (text !== null) fail(`${path}.text`, "only text nodes carry text")

      if (tag === "#shadow-root") {
        if (role !== null || rect !== null) fail(path, "shadow root has no role or rect")
        if (attrs && Object.keys(attrs).length) fail(`${path}.attrs`, "shadow root has no attrs")
        if (flags && Object.keys(flags).length) fail(`${path}.flags`, "shadow root has no flags")
      }

      else {

        if (rect !== null) {
          const ok =
            rect && typeof rect === "object" &&
            Object.keys(rect).sort().join(",") === "h,w,x,y" &&
            ["x", "y", "w", "h"].every(k => isInt(rect[k]))
          if (!ok) fail(`${path}.rect`, "must be null or integer {x,y,w,h}")
          else if (rect.w < 0 || rect.h < 0) fail(`${path}.rect`, "w and h must be >= 0")
        }

        if (flags && typeof flags === "object")
          for (const [key, value] of Object.entries(flags)) {
            if (!ELEMENT_FLAGS.has(key)) fail(`${path}.flags`, "unknown flag")
            else if (key === "scroll") {
              // top may be negative (column-reverse scrollers)
              const ok =
                value && typeof value === "object" &&
                Object.keys(value).sort().join(",") === "client,height,top" &&
                isInt(value.top) &&
                ["height", "client"].every(k => isInt(value[k]) && value[k] >= 0)
              if (!ok) fail(`${path}.flags.scroll`, "must be integer {top,height,client}; height and client >= 0")
              if (flags.scrollable !== true) fail(`${path}.flags.scroll`, "only on scrollable nodes")
            }
            else if (key === "omitted") {
              if (!OMITTED_REASONS.has(value)) fail(`${path}.flags.omitted`, "unknown reason")
              if (children.length) fail(`${path}.children`, "omitted nodes have no children")
            }
            else if (value !== true) fail(`${path}.flags`, "boolean flags must be true when present")
          }

      }

      children.forEach((child, i) =>
        checkNode(child, `${path}.children[${i}]`, depth + 1)
      )

    }

    if (!tree.root || typeof tree.root !== "object")
      fail("$.root", "missing root")
    else {
      if (tree.root.tag === "#text" || tree.root.tag === "#shadow-root")
        fail("$.root", "root must be an element")
      checkNode(tree.root, "$.root", 0)
      if (isInt(tree.nodeCount) && counted !== tree.nodeCount)
        fail("$.nodeCount", "does not match the number of nodes")
    }

    return { ok: errors.length === 0, errors }

  }

  return {
    FORMAT,
    VERSION,
    LIMITS: Object.freeze({ ...LIMITS }),
    MAX_ATTR,
    TAG_NAME,
    describe,
    validate,
    isAllowedAttr
  }

})()
