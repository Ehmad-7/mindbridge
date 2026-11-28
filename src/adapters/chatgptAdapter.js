const ChatGPTAdapter = {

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
  Which responses carry a conversation
  ====================================== */

  matchesRequest(url) {

    return url.includes(
      "/conversation/"
    )

  },

  /* =====================================
  Request for the conversation open in
  this tab. ChatGPT doesn't reliably fetch
  it client-side (e.g. on a direct load),
  so we ask for it. The access token stays
  in the page; it is never stored or sent
  to the extension.
  ====================================== */

  currentConversationId() {

    return location.pathname.match(
      /\/c\/([\w-]+)/
    )?.[1] || null

  },

  async currentRequest() {

    const conversationId =
      this.currentConversationId()

    if (!conversationId)
      return null

    const sessionResponse =
      await fetch("/api/auth/session")

    if (!sessionResponse.ok)
      throw new Error(
        `session request failed (HTTP ${sessionResponse.status})`
      )

    const accessToken =
      (await sessionResponse.json())?.accessToken

    if (!accessToken)
      throw new Error(
        "no session token (signed out?)"
      )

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

      url:
        `/backend-api/conversation/${conversationId}`,

      init: { headers }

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
