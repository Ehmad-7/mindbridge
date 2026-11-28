console.log('MindBridge extension running');

/* =========================================
Inject capture into already-open tabs.

Chrome only runs manifest content scripts on
page load, so tabs open before install /
update / reload have no (live) capture. We
inject the manifest's own script lists,
skipping any world where MindBridge is
already running (e.g. the page-world hook
survives an extension reload).
========================================= */

const isRunning = (world) =>

  world === "MAIN"
    ? !!window.MindBridgeAdapters
    : !!window.__mindbridgeContentAlive?.()

const injectIntoTab = async (tabId) => {

  for (const script of chrome.runtime.getManifest().content_scripts) {

    const world =
      script.world === "MAIN" ? "MAIN" : "ISOLATED"

    const [check] =
      await chrome.scripting.executeScript({
        target: { tabId },
        world,
        func: isRunning,
        args: [world]
      })

    if (check?.result) continue

    await chrome.scripting.executeScript({
      target: { tabId },
      world,
      files: script.js
    })

  }

}

const injectIntoOpenTabs = async () => {

  const matches = [
    ...new Set(
      chrome.runtime.getManifest()
        .content_scripts
        .flatMap(script => script.matches)
    )
  ]

  const tabs =
    await chrome.tabs.query({ url: matches })

  for (const tab of tabs) {

    // discarded / loading / error pages can refuse injection
    await injectIntoTab(tab.id).catch(() => {})

  }

}

chrome.runtime.onInstalled.addListener(() => {

  injectIntoOpenTabs()

})

/* =========================================
Popup fallback: tab has no live capture
(e.g. extension was disabled and re-enabled)
========================================= */

chrome.runtime.onMessage.addListener(

  (message, sender, sendResponse) => {

    if (message?.type !== "MINDBRIDGE_INJECT_TAB")
      return

    injectIntoTab(message.tabId).then(
      () => sendResponse({ ok: true }),
      error => sendResponse({ ok: false, error: error.message })
    )

    return true

  }

)
