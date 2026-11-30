/* =========================================
Fixture loader for tests (no dependencies)

Loads the real src/generic/descriptor.js and
tools/fixtures/sanitize.js, then loads every
*.json under tests/fixtures/, rejecting any
file that is malformed or not sanitized.

Errors name files, paths and rules only,
never fixture values.
========================================= */

const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const ROOT = path.join(__dirname, "..")

const FIXTURES_DIR = path.join(__dirname, "fixtures")

// Each test file runs in its own process (node --test), so loading the
// tools into this context's globals once is safe.
const loadTools = () => {

  if (!globalThis.MindBridgeDescriptor)
    vm.runInThisContext(
      fs.readFileSync(path.join(ROOT, "src/generic/descriptor.js"), "utf8"),
      { filename: "src/generic/descriptor.js" }
    )

  if (!globalThis.MindBridgeSanitize)
    vm.runInThisContext(
      fs.readFileSync(path.join(ROOT, "tools/fixtures/sanitize.js"), "utf8"),
      { filename: "tools/fixtures/sanitize.js" }
    )

  return {
    Descriptor: globalThis.MindBridgeDescriptor,
    Sanitize: globalThis.MindBridgeSanitize
  }

}

const listFixtureFiles = (dir = FIXTURES_DIR) => {

  if (!fs.existsSync(dir)) return []

  return fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return listFixtureFiles(full)
      return entry.name.endsWith(".json") ? [full] : []
    })

}

class FixtureError extends Error {
  constructor(file, message, problems = []) {
    super(`${path.relative(ROOT, file)}: ${message}${problems.length ? `\n- ${problems.join("\n- ")}` : ""}`)
    this.name = "FixtureError"
    this.problems = problems
  }
}

const loadFixture = (file) => {

  const { Sanitize } = loadTools()

  let fixture

  try { fixture = JSON.parse(fs.readFileSync(file, "utf8")) }
  catch { throw new FixtureError(file, "is not valid JSON") }

  const shape = Sanitize.validateFixture(fixture)

  if (!shape.ok) throw new FixtureError(file, "is malformed", shape.errors)

  const safety = Sanitize.isSanitized(fixture)

  if (!safety.ok) throw new FixtureError(file, "is not sanitized", safety.problems)

  return fixture

}

const loadAll = (dir = FIXTURES_DIR) =>
  listFixtureFiles(dir).map(file => ({
    file,
    relative: path.relative(FIXTURES_DIR, file),
    fixture: loadFixture(file)
  }))

module.exports = { loadTools, listFixtureFiles, loadFixture, loadAll, FixtureError, FIXTURES_DIR, ROOT }
