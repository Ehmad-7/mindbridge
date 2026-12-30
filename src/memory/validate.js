/* =========================================
MindBridge validation

Site data, import files and stored records
are all untrusted. chat() copies the known
fields into a NEW object, or throws. Unknown
fields are dropped. Errors never contain
values, so they are safe to show or log.
========================================= */

globalThis.MindBridgeValidate = (() => {

  const LIMITS = Object.freeze({
    fileBytes: 25000000,
    chats: 10000,
    messages: 50000,          // per chat
    chatCharacters: 8000000,  // per chat; storage.local holds about 10 MB
    totalCharacters: 50000000,
    title: 1000
  })

  // "human": files exported by early versions
  const ROLES = new Map([
    ["user", "user"], ["human", "user"], ["assistant", "assistant"],
    ["system", "system"], ["tool", "tool"], ["unknown", "unknown"]
  ])

  const PLATFORM = /^[a-z0-9][a-z0-9.-]{0,99}$/

  const CONVERSATION_ID = /^[\w.:~-]{1,200}$/

  const DANGEROUS_KEYS = ["__proto__", "constructor", "prototype"]

  const isObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value)

  // own fields only: inherited values are never read
  const field = (object, name) =>
    Object.hasOwn(object, name) ? object[name] : undefined

  /* =====================================
  Keys that could reach a prototype, at any
  depth, even in fields that get dropped
  ====================================== */

  const rejectDangerousKeys = (data) => {

    const pending = [data]

    while (pending.length) {

      const value = pending.pop()

      if (value === null || typeof value !== "object") continue

      if (DANGEROUS_KEYS.some(key => Object.hasOwn(value, key)))
        throw new Error("it contains a forbidden field name")

      for (const key of Object.keys(value)) pending.push(value[key])

    }

  }

  const cleanChat = (raw) => {

    if (!isObject(raw)) throw new Error("it is not an object")

    const platform = field(raw, "platform")

    if (typeof platform !== "string" || !PLATFORM.test(platform))
      throw new Error("its platform is missing or invalid")

    const conversationId = field(raw, "conversationId")

    if (typeof conversationId !== "string" || !CONVERSATION_ID.test(conversationId))
      throw new Error("its conversationId is missing or invalid")

    const title = field(raw, "title") ?? "Untitled"

    if (typeof title !== "string") throw new Error("its title is not text")

    const list = field(raw, "messages")

    if (!Array.isArray(list)) throw new Error("it has no messages list")

    if (list.length > LIMITS.messages) throw new Error("it has too many messages")

    let characters = 0

    const messages = Array.from(list, message => {

      if (!isObject(message)) throw new Error("it has a malformed message")

      const role = ROLES.get(field(message, "role"))

      const content = field(message, "content")

      if (!role) throw new Error("it has a message with an unknown role")

      if (typeof content !== "string") throw new Error("it has a message without text")

      characters += content.length

      if (characters > LIMITS.chatCharacters) throw new Error("it is too large")

      return { role, content }

    })

    const timestamp = field(raw, "timestamp")

    return {

      schemaVersion: "1.0",

      platform,

      conversationId,

      title: title.slice(0, LIMITS.title) || "Untitled",

      timestamp:
        // (a future date would make an imported copy always "newer")
        Number.isFinite(timestamp) && timestamp > 0 ? Math.min(timestamp, Date.now()) : Date.now(),

      messages,

      // some messages may be missing
      ...(field(raw, "partial") === true && { partial: true })

    }

  }

  const chat = (raw) => {

    rejectDangerousKeys(raw)

    return cleanChat(raw)

  }

  /* =====================================
  A whole import: all or nothing
  ====================================== */

  const chats = (list) => {

    if (!Array.isArray(list)) throw new Error("no \"chats\" list found")

    if (!list.length) throw new Error("the file contains no conversations")

    if (list.length > LIMITS.chats) throw new Error("the file has too many conversations")

    let characters = 0

    return Array.from(list, (raw, index) => {

      try {

        const clean = chat(raw)

        clean.messages.forEach(m => { characters += m.content.length })

        if (characters > LIMITS.totalCharacters) throw new Error("the file is too large")

        return clean

      }

      catch (error) {

        throw new Error(`conversation #${index + 1}: ${error.message}`)

      }

    })

  }

  return { LIMITS, chat, chats, rejectDangerousKeys }

})()
