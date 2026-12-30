/* =========================================
The AI sites MindBridge knows

optional: off until the user turns it on and
accepts Chrome's permission prompt. Its
scripts are registered only while Chrome
grants that permission.
========================================= */

globalThis.MindBridgeSites = [

  { platform: "chatgpt", name: "ChatGPT", host: "chatgpt.com" },

  { platform: "claude", name: "Claude", host: "claude.ai" },

  {
    platform: "gemini",
    name: "Gemini",
    host: "gemini.google.com",
    optional: true,
    scripts: [
      "src/adapters/registry.js",
      "src/adapters/geminiAdapter.js",
      "src/memory/schema.js",
      "src/content/consent.js",
      "src/content/page-text.js",
      "src/content/page-capture.js",
      "src/content/insert.js",
      "src/content/content-script.js"
    ]
  }

].map(site => Object.freeze({ ...site, origins: [`https://${site.host}/*`] }))
