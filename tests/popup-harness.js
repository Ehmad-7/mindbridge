/* =========================================
Runs the real extension pages (each HTML
file's own script list) against a harness
world, with just enough DOM for them. innerHTML and
innerText throw, so using them fails a test.
========================================= */

const vm = require("node:vm")
const { read, settle } = require("./harness")

const scriptsOf = (page) => [...read(page).matchAll(/<script src="([^"]+)"/g)]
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

const openPage = async (world, page, url) => {

  const byId = {}

  const exported = []     // text of each file

  const fileNames = []

  const location = { href: page }

  // the active tab, and what the panel sent to it
  const tab = { url, sent: [], reply: () => ({ result: "inserted" }) }

  const copied = []

  const sandbox = {
    location,
    navigator: { clipboard: { writeText: async (text) => { copied.push(text) } } },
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
    document: {
      getElementById: (id) => (byId[id] ||= new Element("div")),
      createElement: (tag) => {
        const element = new Element(tag)
        if (tag === "a") element.click = () => { fileNames.push(element.download) }
        return element
      }
    },
    chrome: {
      storage: { onChanged: { addListener: (fn) => world.onStorageChange(fn) }, local: { get: async (keys) => Object.fromEntries(
        keys.filter(k => k in world.store).map(k => [k, structuredClone(world.store[k])])
      ) } },
      tabs: {
        // without permission for a site, Chrome gives no URL
        query: async () => [{ id: 1, ...(tab.url && { url: tab.url }) }],
        sendMessage: async (id, message) => {
          if (message.type === "MINDBRIDGE_SYNC") return { synced: false }
          tab.sent.push(message)
          return tab.reply()
        },
        onActivated: { addListener(fn) { tab.switched = fn } },
        onUpdated: { addListener() {} }
      },
      permissions: world.permissions,
      runtime: {
        getURL: (path) => `chrome-extension://mindbridge-test/${path}`,
        sendMessage: (message) => world.toWorker(JSON.parse(JSON.stringify(message)))
      }
    }
  }

  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  scriptsOf(page).forEach(file => vm.runInContext(read(file), sandbox, { filename: file }))

  await settle()

  return { byId, exported, fileNames, location, tab, copied }

}

const openPopup = async (world, url) => {

  const { byId, ...page } = await openPage(world, "src/ui/popup.html", url)

  return {
    ...page,
    output: byId.output,
    notice: byId.notice,
    status: () => byId.status.textContent,
    sites: () => byId.sites.children,
    cards: () => byId.output.all("chat-card"),
    find: (label) => byId.output.children.find(c => c.tag === "button" && c.textContent === label),
    async press(id) { await byId[id].click(); await settle() },
    async choose(label) {
      await byId.notice.children.find(c => c.textContent === label).click()
      await settle()
    }
  }

}

const openImport = async (world) => {

  const { byId } = await openPage(world, "src/ui/import.html")

  const find = (label) => {
    const [actions] = byId.preview.all("import-actions")
    return actions?.children.find(c => c.tag === "button" && c.textContent === label)
  }

  return {
    preview: byId.preview,
    input: byId.file,
    status: () => byId.status.textContent,
    rows: (status) => byId.preview.all("import-row").filter(r => r.className.endsWith(` ${status}`)),
    boxes: () => byId.preview.all("import-check"),
    has: (label) => !!find(label),
    async pick(text, size = text.length) {
      byId.file.files = [{ size, text: async () => text }]
      byId.file.value = "C:\\fakepath\\x.json"
      await byId.file.listeners.change({ target: byId.file })
      await settle()
    },
    async choose(label) { await find(label).click(); await settle() }
  }

}

module.exports = { openPopup, openImport }
