/* =========================================
Runs the real popup scripts (popup.html's
own list) against a harness world, with
just enough DOM for popup.js. innerHTML and
innerText throw, so using them fails a test.
========================================= */

const vm = require("node:vm")
const { read, settle } = require("./harness")

const POPUP_FILES = [...read("src/ui/popup.html").matchAll(/<script src="([^"]+)"/g)]
  .map(([, src]) => src.startsWith("../") ? `src/${src.slice(3)}` : `src/ui/${src}`)

class Element {

  constructor(tag) {
    this.tag = tag
    this.children = []
    this.listeners = {}
    this.className = ""
    this.own = ""
  }

  get textContent() { return this.own + this.children.map(c => c.textContent).join("") }
  set textContent(value) { this.children = []; this.own = String(value) }

  set innerHTML(_) { throw new Error("innerHTML used") }
  set innerText(_) { throw new Error("innerText used") }

  append(...nodes) { nodes.forEach(n => { n.parent = this; this.children.push(n) }) }
  appendChild(node) { this.append(node); return node }
  replaceChildren(...nodes) { this.own = ""; this.children = []; this.append(...nodes) }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this) }
  addEventListener(type, fn) { this.listeners[type] = fn }
  click(event = { stopPropagation() {} }) { return this.listeners.click?.(event) }

  all(className) {
    return this.children.flatMap(c => [
      ...(c.className.split(" ").includes(className) ? [c] : []),
      ...c.all(className)
    ])
  }

}

const openPopup = async (world) => {

  const byId = {}

  const exported = []     // text of each file

  const fileNames = []

  const sandbox = {
    console: { log() {} },
    crypto: globalThis.crypto,
    structuredClone,
    // (long timers only release downloads)
    setTimeout: (fn, ms = 0) => ms > 5000 ? 0 : setTimeout(fn, ms),
    Blob: class { constructor([text]) { this.text = text } },
    URL: Object.assign(class extends URL {}, {
      createObjectURL: (blob) => { exported.push(blob.text); return `blob:${exported.length - 1}` },
      revokeObjectURL() {}
    }),
    FileReader: class {
      readAsText(file) { setTimeout(() => this.onload({ target: { result: file.text } })) }
    },
    document: {
      getElementById: (id) => (byId[id] ||= new Element("div")),
      createElement: (tag) => {
        const element = new Element(tag)
        if (tag === "a") element.click = () => { fileNames.push(element.download) }
        return element
      }
    },
    chrome: {
      storage: { local: { get: async (keys) => Object.fromEntries(
        keys.filter(k => k in world.store).map(k => [k, structuredClone(world.store[k])])
      ) } },
      tabs: { query: async () => [{ id: 1 }] },
      runtime: {
        sendMessage: (message) => world.toWorker(JSON.parse(JSON.stringify(message)))
      }
    }
  }

  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  POPUP_FILES.forEach(file => vm.runInContext(read(file), sandbox, { filename: file }))

  await settle()

  return {
    output: byId.output,
    notice: byId.notice,
    async choose(label) {
      await byId.notice.children.find(c => c.textContent === label).click()
      await settle()
    },
    status: () => byId.status.textContent,
    cards: () => byId.output.all("chat-card"),
    async press(id) { await byId[id].click(); await settle() },
    async importText(text) {
      await byId.importFile.listeners.change({ target: { files: [{ text }] } })
      await settle()
    },
    exported,
    fileNames
  }

}

module.exports = { openPopup }
