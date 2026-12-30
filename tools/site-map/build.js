#!/usr/bin/env node
/* Builds the recorder into dist/page-recorder (gitignored):
     node tools/site-map/build.js */

const fs = require("node:fs")
const path = require("node:path")

const ROOT = path.join(__dirname, "..", "..")

const OUT = path.join(ROOT, "dist", "page-recorder")

fs.mkdirSync(OUT, { recursive: true })

for (const file of ["manifest.json", "popup.html", "popup.css", "popup.js", "map.js"])
  fs.copyFileSync(path.join(__dirname, file), path.join(OUT, file))

fs.copyFileSync(path.join(ROOT, "src/generic/descriptor.js"), path.join(OUT, "descriptor.js"))

console.log("built dist/page-recorder")
