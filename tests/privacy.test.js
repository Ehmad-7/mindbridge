/* =========================================
Nothing private is ever logged

Run: node --test tests/*.test.js
========================================= */

const test = require("node:test")
const assert = require("node:assert/strict")
const { LIVE_FILES, code } = require("./live-files")

test("logs are fixed sentences: no variables, titles, IDs or error objects", () => {

  assert.ok(LIVE_FILES.includes("src/ui/popup.js") && LIVE_FILES.includes("src/memory/storage.js"))

  for (const file of LIVE_FILES) {

    const calls = code(file).match(/console\s*\.\s*\w+\s*\(/g) || []

    const fixed = code(file).match(/console\s*\.\s*\w+\s*\(\s*(?:"[^"\n]*"|'[^'\n]*')\s*\)/g) || []

    assert.equal(fixed.length, calls.length, file)

  }

})
