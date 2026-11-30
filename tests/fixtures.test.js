/* =========================================
Committed fixture checks: every file under
tests/fixtures/ must be valid, sanitized and
small. This is the safety net that stops an
unsanitized fixture from being committed.

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { loadTools, listFixtureFiles, loadFixture, loadAll, FIXTURES_DIR } = require("./fixtures-loader")

const { Sanitize } = loadTools()

const SYNTHETIC = ["synthetic/chat-minimal.json", "synthetic/non-chat-minimal.json"]

test("the P0 fixture set is exactly the two synthetic fixtures", () => {

  const files = listFixtureFiles().map(f => path.relative(FIXTURES_DIR, f).split(path.sep).join("/"))

  assert.deepEqual(files, SYNTHETIC)

})

test("every fixture validates and passes isSanitized", () => {

  const loaded = loadAll()

  assert.equal(loaded.length, SYNTHETIC.length)

  for (const { relative, fixture } of loaded) {
    assert.ok(Sanitize.validateFixture(fixture).ok, relative)
    assert.deepEqual(Sanitize.isSanitized(fixture), { ok: true, problems: [] }, relative)
  }

})

test("synthetic fixtures are marked synthetic, small and sanitizer fixed points", () => {

  for (const { relative, file, fixture } of loadAll()) {

    if (!relative.startsWith("synthetic")) continue

    assert.equal(fixture.meta.synthetic, true, `${relative}: meta.synthetic`)
    assert.equal(fixture.meta.site, "synthetic", `${relative}: meta.site`)
    assert.ok(fs.statSync(file).size < 16 * 1024, `${relative}: under 16 KB`)
    assert.ok(fixture.tree.nodeCount < 100, `${relative}: under 100 nodes`)

    // deterministic: re-sanitizing reproduces the committed file exactly
    assert.deepEqual(Sanitize.sanitize(fixture), fixture, relative)

  }

})

test("expected results have the documented shape and values", () => {

  const byName = Object.fromEntries(loadAll().map(f => [f.relative.split(path.sep).join("/"), f.fixture]))

  const chat = byName["synthetic/chat-minimal.json"].expected
  const nonChat = byName["synthetic/non-chat-minimal.json"].expected

  assert.deepEqual(Object.keys(chat).sort(), ["conversationId", "eligible", "messageCount", "roles", "title"])

  assert.deepEqual(chat, {
    eligible: true,
    messageCount: 2,
    roles: ["user", "assistant"],
    conversationId: "00000000-0000-0000-0000-000000000001",
    title: "Xxxxx xx xxxx"
  })

  // the expected ID is the (fake) ID in the page path
  assert.equal(chat.conversationId, byName["synthetic/chat-minimal.json"].page.path.split("/")[2])

  assert.deepEqual(nonChat, {
    eligible: false,
    messageCount: 0,
    roles: [],
    conversationId: null,
    title: null
  })

})

test("the loader rejects malformed and unsanitized fixture files", () => {

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mindbridge-fixtures-"))

  try {

    const good = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, SYNTHETIC[0]), "utf8"))

    const write = (name, value) => {
      const file = path.join(dir, name)
      fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value))
      return file
    }

    assert.throws(() => loadFixture(write("bad.json", "{ not json")), /not valid JSON/)

    const malformed = structuredClone(good)
    delete malformed.expected
    assert.throws(() => loadFixture(write("malformed.json", malformed)), /is malformed/)

    const leaked = structuredClone(good)
    leaked.tree.root.children[0].children[0].children[1].text = "My bank PIN is 1234"
    assert.throws(
      () => loadFixture(write("leaked.json", leaked)),
      error => /is not sanitized/.test(error.message) && !error.message.includes("PIN")
    )

    const realId = structuredClone(good)
    realId.page.path = "/c/8f14e45f-ceea-467a-9f2b-0a1b2c3d4e5f"
    assert.throws(() => loadFixture(write("real-id.json", realId)), /is not sanitized/)

    // a good copy still loads from another directory
    assert.equal(loadFixture(write("good.json", good)).kind, "page")

  }

  finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }

})
