/* =========================================
MindBridge page text (isolated world)

Turns one rendered reply into Markdown text.
Reads text nodes only, and never changes the
page. Code is copied exactly.
========================================= */

window.MindBridgePageText = (() => {

  const BLOCKS = new Set([
    "p", "div", "section", "article", "h1", "h2", "h3", "h4", "h5", "h6",
    "ul", "ol", "li", "pre", "table", "blockquote", "hr"
  ])

  const NEVER = new Set(["script", "style", "noscript", "template", "svg", "iframe"])

  const spaces = (text) => text.replace(/\s+/g, " ")

  const children = (node) => [...node.childNodes].filter(n => n.nodeType === 1 || n.nodeType === 3)

  // notText: selector for the site's own buttons and labels
  const toText = (root, notText) => {

    const skip = (el) => NEVER.has(el.localName) || el.matches(notText)

    const hasBlock = (el) =>
      BLOCKS.has(el.localName) ||
      children(el).some(c => c.nodeType === 1 && !skip(c) && hasBlock(c))

    /* ---------- inside a line ---------- */

    const wrap = (mark, text) =>
      text.trim() ? text.replace(/^(\s*)([\s\S]*?)(\s*)$/, `$1${mark}$2${mark}$3`) : text

    const inline = (node) => {

      if (node.nodeType === 3) return spaces(node.nodeValue)

      if (skip(node)) return ""

      const tag = node.localName

      if (tag === "br") return "\n"

      if (tag === "img") return "[image]"

      if (tag === "code") return wrap("`", node.textContent)

      const text = children(node).map(inline).join("")

      if (tag === "b" || tag === "strong") return wrap("**", text)

      if (tag === "i" || tag === "em") return wrap("*", text)

      return text

    }

    /* ---------- blocks ---------- */

    const code = (pre) => {

      const text = pre.textContent.replace(/\n+$/, "")

      const label = [pre, ...children(pre).filter(c => c.nodeType === 1)]
        .map(el => /(?:^|\s)language-([\w+#.-]{1,30})/.exec(el.getAttribute("class") || "")?.[1])
        .find(Boolean) || ""

      // longer than any fence inside the code
      const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) || []).map(ticks => ticks.length + 1)))

      return `${fence}${label}\n${text}\n${fence}`

    }

    const list = (el) => {

      let number = Number(el.getAttribute("start")) || 1

      return children(el)
        .filter(item => item.localName === "li" && !skip(item))
        .map(item => {

          const mark = el.localName === "ol" ? `${number++}. ` : "- "

          return mark + blocks(item).join("\n").replace(/\n/g, "\n" + " ".repeat(mark.length))

        })
        .join("\n")

    }

    const table = (el) => {

      const rows = []

      const visit = (node) => children(node).forEach(child => {

        if (child.nodeType !== 1 || skip(child)) return

        if (child.localName !== "tr") return visit(child)

        rows.push(children(child)
          .filter(cell => cell.localName === "td" || cell.localName === "th")
          .map(cell => spaces(blocks(cell).join(" ")).trim().replace(/\|/g, "\\|")))

      })

      visit(el)

      if (!rows.length) return ""

      rows.splice(1, 0, rows[0].map(() => "---"))

      return rows.map(cells => `| ${cells.join(" | ")} |`).join("\n")

    }

    const block = (el) => {

      const tag = el.localName

      if (tag === "pre") return [code(el)]

      if (tag === "table") return [table(el)]

      if (tag === "ul" || tag === "ol") return [list(el)]

      if (tag === "hr") return ["---"]

      if (/^h[1-6]$/.test(tag)) return [`${"#".repeat(Number(tag[1]))} ${spaces(children(el).map(inline).join("")).trim()}`]

      if (tag === "blockquote") return [blocks(el).join("\n\n").replace(/^/gm, "> ")]

      return blocks(el)

    }

    const blocks = (node) => {

      const out = []

      let line = ""

      const flush = () => {

        const text = line.replace(/[ \t]*\n[ \t]*/g, "\n").trim()

        if (text) out.push(text)

        line = ""

      }

      children(node).forEach(child => {

        if (child.nodeType === 1 && !skip(child) && hasBlock(child)) {

          flush()

          out.push(...block(child).filter(Boolean))

        }

        else line += inline(child)

      })

      flush()

      return out

    }

    return blocks(root).join("\n\n")

  }

  return { toText }

})()
