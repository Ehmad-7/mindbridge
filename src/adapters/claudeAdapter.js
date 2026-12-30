// var: this file may be injected again into the same isolated world
// after an extension reload, where a const would fail to redeclare
var ClaudeAdapter = {

  /* =====================================
  Detect Claude
  ====================================== */

  detect() {

    return (
      location.hostname.includes(
        "claude.ai"
      )
    )

  },

  /* =====================================
  The message box, best match first
  ====================================== */

  messageBox: [
    '[data-testid="chat-input"][contenteditable="true"]',
    'div.ProseMirror[contenteditable="true"]'
  ],

  /* =====================================
  Which responses carry a conversation
  ====================================== */

  matchesRequest(url) {

    return (
      url.includes("/chat_conversations/") &&
      url.includes("tree=True")
    )

  },

  /* =====================================
  Every path MindBridge may request here:
  one conversation, read only
  ====================================== */

  allowedRequests: [
    /^\/api\/organizations\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/chat_conversations\/[\w-]+\?tree=True&rendering_mode=messages&render_all_tools=true$/i
  ],

  /* =====================================
  Request for the conversation open in
  this tab (fetched by capture.js)
  ====================================== */

  currentConversationId() {

    return location.pathname.match(
      /\/chat\/([\w-]+)(?:\/|$)/
    )?.[1] || null

  },

  currentRequest() {

    const conversationId =
      this.currentConversationId()

    if (!conversationId)
      return null

    // The cookie and the page are untrusted: only a UUID is accepted
    const organizationId =

      document.cookie.match(
        /(?:^|;\s*)lastActiveOrg=([0-9a-f-]{36})(?:;|$)/i
      )?.[1]

      ||

      document.documentElement.textContent.match(
        /"organization_uuid":"([0-9a-f-]{36})"/i
      )?.[1]

    if (!organizationId) {

      console.log(
        "MindBridge: Claude organization not found"
      )

      return null

    }

    return {

      path:
        `/api/organizations/${organizationId}/chat_conversations/${conversationId}?tree=True&rendering_mode=messages&render_all_tools=true`

    }

  },

  /* =====================================
  Parse Conversation
  ====================================== */

  parseConversation(
    data,
    url
  ) {

    if (!Array.isArray(data?.chat_messages))
      return null

    // Walk the active branch (leaf -> root) so
    // edited/retried branches don't leak into memory.
    const byId = new Map(
      data.chat_messages.map(
        message => [message.uuid, message]
      )
    )

    const chain = []

    let id = data.current_leaf_message_uuid

    while (id && byId.has(id)) {

      chain.unshift(byId.get(id))

      id = byId.get(id).parent_message_uuid

    }

    const list =
      chain.length
        ? chain
        : data.chat_messages

    const messages =

      list
        .map(message => ({

          role:
            message.sender
            || "assistant",

          content:

            (message.content || [])
              .map(block => block.text || "")
              .join(" ")
              .trim()

        }))
        .filter(message => message.content)

    if (!messages.length)
      return null

    const conversationId =

      data.uuid

      ||

      url?.split("/chat_conversations/")[1]
        ?.split("?")[0]

      ||

      null

    return {

      platform:
        "claude",

      conversationId,

      title:
        data.name
        || "Claude Chat",

      timestamp:
        Date.now(),

      messages

    }

  }

}

ClaudeAdapter.name =
  "Claude"

window
  .MindBridgeAdapters
  .register(
    ClaudeAdapter
  )
