/* =========================================
ChatGPT / Claude adapter parsing (the real
adapter files in a sandbox)

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { read } = require("./harness")

const load = (hostname, pathname) => {

  const sandbox = { console: { log() {} }, location: { hostname, pathname } }

  sandbox.window = sandbox

  vm.createContext(sandbox)

  for (const file of ["registry", "chatgptAdapter", "claudeAdapter"])
    vm.runInContext(read(`src/adapters/${file}.js`), sandbox)

  return sandbox.MindBridgeAdapters.getActive()

}

test("ChatGPT: active branch only, user/assistant only, id from URL path", () => {

  const adapter = load("chatgpt.com", "/c/abc-123")

  assert.equal(adapter.name, "ChatGPT")
  assert.equal(adapter.currentConversationId(), "abc-123")
  assert.equal(adapter.matchesRequest("/backend-api/conversation/abc-123"), true)

  const chat = adapter.parseConversation({
    conversation_id: "abc-123",
    title: "T",
    current_node: "n3",
    mapping: {
      n0: { parent: null, message: { author: { role: "system" }, content: { parts: ["sys"] } } },
      n1: { parent: "n0", message: { author: { role: "user" }, content: { parts: ["hello"] } } },
      n2x: { parent: "n1", message: { author: { role: "assistant" }, content: { parts: ["old branch"] } } },
      n3: { parent: "n1", message: { author: { role: "assistant" }, content: { parts: ["hi there"] } } }
    }
  }, "/backend-api/conversation/abc-123")

  assert.equal(chat.platform, "chatgpt")
  assert.equal(chat.conversationId, "abc-123")
  assert.deepEqual(
    JSON.parse(JSON.stringify(chat.messages.map(m => [m.role, m.content]))),
    [["user", "hello"], ["assistant", "hi there"]]
  )

})

test("ChatGPT: project conversation path still yields the id", () => {

  const adapter = load("chatgpt.com", "/g/g-p-xyz/c/def-456")

  assert.equal(adapter.currentConversationId(), "def-456")

})

test("Claude: active branch only, id from response uuid", () => {

  const id = "123e4567-e89b-12d3-a456-426614174000"

  const adapter = load("claude.ai", `/chat/${id}`)

  assert.equal(adapter.name, "Claude")
  assert.equal(adapter.currentConversationId(), id)

  const chat = adapter.parseConversation({
    uuid: id,
    name: "C",
    current_leaf_message_uuid: "m3",
    chat_messages: [
      { uuid: "m1", parent_message_uuid: null, sender: "human", content: [{ text: "q" }] },
      { uuid: "m2", parent_message_uuid: "m1", sender: "assistant", content: [{ text: "retried" }] },
      { uuid: "m3", parent_message_uuid: "m1", sender: "assistant", content: [{ text: "a" }] }
    ]
  }, `/api/organizations/o/chat_conversations/${id}?tree=True`)

  assert.equal(chat.platform, "claude")
  assert.equal(chat.conversationId, id)
  assert.deepEqual(
    JSON.parse(JSON.stringify(chat.messages.map(m => [m.role, m.content]))),
    [["human", "q"], ["assistant", "a"]]
  )

})

test("non-conversation responses parse to null", () => {

  assert.equal(load("chatgpt.com", "/").parseConversation({ items: [] }), null)
  assert.equal(load("claude.ai", "/").parseConversation({ foo: 1 }), null)

})
