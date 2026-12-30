/* =========================================
Secret detection. Every value here is made
up, and assembled from parts so the file
itself contains nothing key-shaped.

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const { read } = require("./harness")

const sandbox = vm.createContext({})
vm.runInContext(read("src/memory/secrets.js"), sandbox)
const Secrets = vm.runInContext("MindBridgeSecrets", sandbox)

const fill = (n) => "a1B2c3D4e5".repeat(10).slice(0, n)

const dashes = "-".repeat(5)

const KEYS = {
  "API key": [
    "sk" + "-" + fill(40), "sk" + "-ant-" + fill(40), "sk" + "_live_" + fill(24),
    "AI" + "za" + fill(35), "AK" + "IA" + "ABCDEFGH12345678"
  ],
  "access token": [
    "gh" + "p_" + fill(36), "github" + "_pat_" + fill(40), "xo" + "xb-" + fill(20),
    "ey" + "J" + fill(20) + "." + fill(20) + "." + fill(20)
  ],
  "private key": [
    `${dashes}BEGIN RSA PRIVATE KEY${dashes}\n${fill(60)}\n${dashes}END RSA PRIVATE KEY${dashes}`
  ]
}

test("known key formats are found and fully removed", () => {

  for (const [kind, values] of Object.entries(KEYS))
    for (const value of values) {
      const counts = new Map()
      const out = Secrets.redact(`before ${value} after`, counts)
      assert.equal(out, `before [REDACTED ${kind}] after`)
      assert.deepEqual([...counts], [[kind, 1]])
    }

})

test("labelled passwords and tokens: the label stays, the value goes", () => {

  for (const [text, expected] of [
    ["password: hunter22", "password: [REDACTED password]"],
    ["DB_PASSWORD=pa55word!", "DB_PASSWORD=[REDACTED password]"],
    ['"password": "two words"', '"password": "[REDACTED password]"'],
    ["my password is Tr0ub4dor", "my password is [REDACTED password]"],
    ["postgres://bob:pa55@db.example/x", "postgres://bob:[REDACTED password]@db.example/x"],
    ["api_key = " + fill(20), "api_key = [REDACTED secret value]"],
    ["Authorization: Bearer " + fill(24), "Authorization: Bearer [REDACTED access token]"]
  ]) assert.equal(Secrets.redact(text), expected)

})

test("ordinary text and code are left alone", () => {

  for (const text of [
    "the password is required", "password: string", "password: null", "password = ********",
    "const token: string = await get()", "max_tokens: 4096", "token: process.env.TOKEN",
    "a risk-benefit-analysis-of-many-things", "https://example.com/a:b@c", "see https://example.com:8080/x",
    "123e4567-e89b-12d3-a456-426614174000", "```js\n  const x = 1\n```", ""
  ]) {
    const counts = new Map()
    assert.equal(Secrets.redact(text, counts), text)
    assert.equal(counts.size, 0, text)
  }

})

test("redacting twice changes nothing more", () => {

  const once = Secrets.redact(`password: hunter22 api_key=${fill(20)} ${KEYS["API key"][0]} https://a:pa55@b`)
  const counts = new Map()

  assert.equal(Secrets.redact(once, counts), once)
  assert.equal(counts.size, 0)

})

test("chats: titles and messages are covered, the originals untouched, no values in the summary", () => {

  const chats = [{
    platform: "chatgpt", conversationId: "a", title: "password: hunter22",
    messages: [{ role: "user", content: KEYS["API key"][0] }, { role: "assistant", content: KEYS["API key"][1] }]
  }]

  const before = structuredClone(chats)
  const { chats: redacted, counts } = Secrets.redactChats(chats)

  assert.deepEqual(chats, before)
  assert.doesNotMatch(JSON.stringify(redacted), /hunter22|a1B2c3/)
  assert.equal(Secrets.describe(counts), "1 password, 2 API keys")

})

test("a private key cut off before its end is still removed; text after a whole key stays", () => {

  const begin = `${dashes}BEGIN PRIVATE KEY${dashes}\n`
  const end = `\n${dashes}END PRIVATE KEY${dashes}`

  assert.equal(Secrets.redact(begin + fill(80)), "[REDACTED private key]")
  assert.equal(Secrets.redact(`${begin}${fill(80)}${end} then ${begin}${fill(80)}${end} done`),
    "[REDACTED private key] then [REDACTED private key] done")

})

test("large and hostile text is scanned quickly", () => {

  for (const unit of ["password", "a:", "sk-", dashes + "BEGIN PRIVATE KEY" + dashes, dashes + "BEGIN PRIVATE KEY" + dashes + "a".repeat(15000), "http://a:", "Bearer ", "x", "eyJaaaaaaaaa."]) {
    const text = unit.repeat(Math.ceil(300000 / unit.length))
    const started = performance.now()
    Secrets.redact(text)
    assert.ok(performance.now() - started < 3000, unit)
  }

})
