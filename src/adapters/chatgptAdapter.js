// var: this file may be injected again into the same isolated world
// after an extension reload, where a const would fail to redeclare
var ChatGPTAdapter = {

  /* =====================================
  Detect ChatGPT
  ====================================== */

  detect() {

    return (
      location.hostname.includes(
        "chatgpt.com"
      )
    )

  },

  /* =====================================
  The message box, best match first
  ====================================== */

  messageBox: [
    'form[data-chatgpt-composer] div.ProseMirror[contenteditable="true"]',
    '#prompt-textarea'
  ],

  /* =====================================
  Which responses carry a conversation
  ====================================== */

  matchesRequest(url) {

    return url.includes(
      "/conversation/"
    )

  },

  /* =====================================
  Every path MindBridge may request here:
  the session (its access token is needed to
  read a conversation) and one conversation
  ====================================== */

  allowedRequests: [
    /^\/api\/auth\/session$/,
    /^\/backend-api\/conversation\/[\w-]+$/
  ],

  /* =====================================
  Request for the conversation open in
  this tab. ChatGPT doesn't reliably fetch
  it client-side (e.g. on a direct load),
  so we ask for it. The access token is used
  for this one read and never stored, logged
  or sent to the service worker.

  get: capture.js's restricted GET
  ====================================== */

  currentConversationId() {

    return location.pathname.match(
      /\/c\/([\w-]+)(?:\/|$)/
    )?.[1] || null

  },

  async currentRequest(get) {

    const conversationId =
      this.currentConversationId()

    if (!conversationId)
      return null

    const session =
      await get("/api/auth/session")

    const accessToken =
      (await session.json())?.accessToken

    if (typeof accessToken !== "string" || !accessToken)
      throw new Error("no session token")

    const headers = {
      Authorization:
        `Bearer ${accessToken}`
    }

    // Team/Enterprise workspaces scope conversations by account
    const accountId =
      document.cookie.match(
        /(?:^|;\s*)_account=([0-9a-f-]{36})(?:;|$)/
      )?.[1]

    if (accountId)
      headers["ChatGPT-Account-Id"] = accountId

    return {

      path:
        `/backend-api/conversation/${conversationId}`,

      headers

    }

  },

  /* =====================================
  Parse Conversation
  ====================================== */

  parseConversation(
    data,
    url
  ) {

    if (!data?.mapping)
      return null

    // Walk the active branch (current_node -> root) so
    // edited/regenerated branches don't leak into memory.
    const chain = []

    let id = data.current_node

    while (id && data.mapping[id]) {

      chain.unshift(data.mapping[id])

      id = data.mapping[id].parent

    }

    const nodes =
      chain.length
        ? chain
        : Object.values(data.mapping)

    const messages = []

    nodes.forEach(node => {

      const message =
        node.message

      const role =
        message?.author?.role

      // Conversation content only: skip system/tool
      // nodes and hidden context messages
      if (
        role !== "user" &&
        role !== "assistant"
      ) return

      if (
        message.metadata
          ?.is_visually_hidden_from_conversation
      ) return

      const content =
        (message.content?.parts || [])
          .filter(part => typeof part === "string")
          .join(" ")
          .trim()

      if (!content)
        return

      messages.push({

        role,

        content

      })

    })

    if (!messages.length)
      return null

    return {

      platform:
        "chatgpt",

      conversationId:

        data.conversation_id

        ||

        url?.match(
          /\/conversation\/([\w-]+)/
        )?.[1]

        ||

        null,

      title:
        data.title
        || "Untitled",

      timestamp:
        Date.now(),

      messages

    }

  }

}

ChatGPTAdapter.name =
  "ChatGPT"

window
  .MindBridgeAdapters
  .register(
    ChatGPTAdapter
  )
