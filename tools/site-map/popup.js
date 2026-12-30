/* Runs the recorder in the open tab (access: activeTab, this tab only) */

const status = document.getElementById("status")

const save = async (step) => {

  status.textContent = "Saving…"

  try {

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })

    const target = { tabId: tab.id }

    await chrome.scripting.executeScript({ target, files: ["descriptor.js", "map.js"] })

    const [{ result }] = await chrome.scripting.executeScript({
      target,
      func: (name) => globalThis.MindBridgeSiteMap.save(name),
      args: [step]
    })

    status.textContent = result.message

  }

  catch {

    status.textContent = "Can't read this page. Open Gemini, DeepSeek or Grok, reload it and try again."

  }

}

document.querySelectorAll("button").forEach(button =>
  button.addEventListener("click", () => save(button.dataset.step))
)
