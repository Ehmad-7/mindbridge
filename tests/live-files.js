/* Every script the extension really loads, and its code without comments */

const { read } = require("./harness")

const manifest = JSON.parse(read("manifest.json"))

const pageScripts = ["src/ui/popup.html", "src/ui/import.html"]
  .flatMap(page => [...read(page).matchAll(/<script src="([^"]+)"/g)])
  .map(([, src]) => src.startsWith("../") ? `src/${src.slice(3)}` : `src/ui/${src}`)

const workerScripts = [
  manifest.background.service_worker,
  ...[...read(manifest.background.service_worker).matchAll(/importScripts\(([^)]*)\)/g)]
    .flatMap(([, args]) => [...args.matchAll(/"\.\.\/([^"]+)"/g)].map(([, src]) => `src/${src}`))
]

const LIVE_FILES = [...new Set([
  ...workerScripts,
  ...pageScripts,
  ...manifest.content_scripts.flatMap(s => s.js)
])]

const code = (file) =>
  read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

module.exports = { LIVE_FILES, code }
