/* Every script the extension really loads, and its code without comments */

const vm = require("node:vm")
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

// scripts of the sites the user can turn on
const siteScripts = JSON.parse(vm.runInNewContext(
  `${read("src/sites.js")};JSON.stringify(MindBridgeSites.flatMap(site => site.scripts || []))`
))

// everything that runs inside a site's tab
const CONTENT_FILES = [...new Set([
  ...manifest.content_scripts.flatMap(s => s.js),
  ...siteScripts
])]

const LIVE_FILES = [...new Set([
  ...workerScripts,
  ...pageScripts,
  ...CONTENT_FILES
])]

const code = (file) =>
  read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

module.exports = { LIVE_FILES, CONTENT_FILES, code }
