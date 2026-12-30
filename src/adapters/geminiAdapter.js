// var: this file may be injected again into the same isolated world
// after an extension reload, where a const would fail to redeclare
var GeminiAdapter = {

  name: "Gemini",

  platform: "gemini",

  detect() {

    return location.hostname === "gemini.google.com"

  },

  /* =====================================
  The message box
  ====================================== */

  messageBox: [
    'rich-textarea .ql-editor[contenteditable="true"]'
  ],

  /* =====================================
  Reads the page itself. MindBridge makes
  no request on Gemini.
  ====================================== */

  currentConversationId() {

    return location.pathname.match(
      /^\/(?:u\/\d+\/)?app\/([0-9a-f]{8,64})$/i
    )?.[1] || null

  },

  // Gemini's own buttons and labels, and source markers
  notText: ".hide-from-message-actions, .code-block-decoration, source-footnote, sources-carousel-inline, button, mat-icon",

  // cheap: asked while the user scrolls
  readTop() {

    return {
      scroller: document.querySelector("infinite-scroller"),
      first: document.querySelector("infinite-scroller .conversation-container")
    }

  },

  // -> { title, turns: [{ element, messages, busy, missing }] }
  readPage() {

    const toText = window.MindBridgePageText.toText

    const turns = [...document.querySelectorAll("infinite-scroller .conversation-container")].map(element => {

      // (the full prompt also sits in a label, but shortened)
      const prompt =
        [...element.querySelectorAll("user-query .query-text-line")]
          .map(line => line.textContent)
          .join("\n")
          .trim()

      const panels = [...element.querySelectorAll("model-response message-content .markdown-main-panel")]

      const reply =
        panels
          .map(panel => toText(panel, this.notText))
          .join("\n\n")
          .trim()

      return {

        element,

        messages: [
          { role: "user", content: prompt },
          { role: "assistant", content: reply }
        ].filter(message => message.content),

        busy: panels.some(panel => panel.getAttribute("aria-busy") === "true"),

        // e.g. a reply that is only an image
        missing: !prompt || !reply

      }

    })

    return {

      title: document.title.replace(/(?:^| - )Google Gemini$/, "").trim() || "Gemini Chat",

      turns

    }

  }

}

window
  .MindBridgeAdapters
  .register(
    GeminiAdapter
  )
