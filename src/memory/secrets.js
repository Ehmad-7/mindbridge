/* =========================================
MindBridge secret detection

Finds text that LOOKS like a key, token or
password, so the user can be warned before
an export. It is a safety net, not a
guarantee: unusual secrets are missed, and
harmless text is sometimes flagged.

Results name the kind and count only, never
the value. Saved chats are never changed;
redaction applies to a copy.
========================================= */

globalThis.MindBridgeSecrets = (() => {

  // words that follow "password:" without being one
  const PLACEHOLDER = /^(?:string|str|text|null|none|nil|undefined|true|false|required|optional|empty|missing|invalid|wrong|incorrect|here|your\S*|example\S*|changeme|process\.env\S*|os\.environ\S*|\$\{?\w+\}?|[*x.•_-]+|\[?redacted\S*)$/i

  const looksRandom = (value) =>
    value.length >= 8 && /\d/.test(value) && /[A-Za-z]/.test(value)

  // [kind, pattern, isSecret?]. A named group "keep" stays in the
  // text; everything else in the match is replaced. Repeats are
  // bounded, and a key's body stops at the next "-----", so hostile
  // text can't make this slow.
  const PATTERNS = [

    ["private key",
      /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----)[\s\S]){0,20000}-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|[A-Za-z0-9+/=\s]{0,20000})/g],

    ["API key",
      /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{20,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9]))/g],

    ["access token",
      /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{16,}|xox[a-z]-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|ya29\.[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g],

    ["access token",
      /(?<keep>\b(?:Bearer|Basic)[ \t]{1,3})(?<value>[A-Za-z0-9._~+/=-]{16,})/g,
      looksRandom],

    ["password",
      /(?<keep>\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/]{0,100}:)(?<value>[^\s@/]{1,200})(?=@)/gi],

    ["password",
      /(?<keep>(?:password|passwd|passphrase|passcode|pwd)["'`]?[ \t]{0,3}[:=][ \t]{0,3})(?:"(?<double>[^"\n]{4,200})"|'(?<single>[^'\n]{4,200})'|(?<value>[^\s"'`,;<>(){}]{4,200}))/gi],

    ["password",
      /(?<keep>(?:password|passphrase|passcode)[ \t]{1,3}is[ \t]{1,3}["'`]?)(?<value>[^\s"'`,;<>(){}]{4,200})/gi,
      value => /[\d!@#$%^&*]/.test(value)],

    ["secret value",
      /(?<keep>(?:secret|token|api[ _-]?key|access[ _-]?key|secret[ _-]?key|private[ _-]?key)["'`]?[ \t]{0,3}[:=][ \t]{0,3}["'`]?)(?<value>[^\s"'`,;<>(){}]{8,500})/gi,
      looksRandom]

  ]

  // -> text with secrets replaced; adds to counts (Map kind -> n)
  const redact = (text, counts = new Map()) => {

    let out = text

    for (const [kind, pattern, isSecret] of PATTERNS)
      out = out.replace(pattern, (match, ...rest) => {

        const groups = rest.at(-1)

        const named = groups !== null && typeof groups === "object" ? groups : {}

        const value = named.double ?? named.single ?? named.value

        if (value !== undefined && (PLACEHOLDER.test(value) || (isSecret && !isSecret(value))))
          return match

        counts.set(kind, (counts.get(kind) || 0) + 1)

        const quote = named.double !== undefined ? "\"" : named.single !== undefined ? "'" : ""

        return `${named.keep ?? ""}${quote}[REDACTED ${kind}]${quote}`

      })

    return out

  }

  // titles and messages of every chat; the input is not changed
  const redactChats = (chats) => {

    const counts = new Map()

    const redacted = chats.map(chat => ({
      ...chat,
      title: redact(chat.title, counts),
      messages: chat.messages.map(m => ({ ...m, content: redact(m.content, counts) }))
    }))

    return { chats: redacted, counts }

  }

  // "2 API keys, 1 password"
  const describe = (counts) =>
    [...counts].map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`).join(", ")

  return { redact, redactChats, describe }

})()
