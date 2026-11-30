# MindBridge test fixtures

Fixtures are **sanitized structural snapshots of web pages**. The generic capture engine (phase P1 onward, `docs/generic-capture-architecture.md`) is tested against them in Node, without live websites.

> **Privacy warning.** A fixture comes from a real page, and real pages contain private conversations, names, IDs and account details. Only **sanitized** fixtures may be committed. Every file under `tests/fixtures/` is loaded by `tests/fixtures-loader.js` and must pass `isSanitized()`, so the test suite fails if anything unsanitized is committed. That check is a safety net, not a replacement for the review checklist below.

P0 contains **synthetic fixtures only** (`synthetic/`). Recordings of real ChatGPT or Claude pages may be made for manual testing, but must be **discarded, not committed**.

---

## Files

| Path | What it is |
|---|---|
| `synthetic/chat-minimal.json` | Hand-written two-message chat (eligible) |
| `synthetic/non-chat-minimal.json` | Hand-written forum-like page (not eligible) |

Related tooling:

| Path | Role |
|---|---|
| `src/generic/descriptor.js` | Descriptor format: `describe(root, env)`, `validate(tree)`. **Not loaded by the extension** |
| `tools/fixtures/sanitize.js` | `sanitize(raw)`, `isSanitized(fixture)`, `validateFixture(fixture)` |
| `tools/fixtures/recorder.js` | DevTools console recorder (source) |
| `tools/fixtures/build-snippet.js` | Builds `dist/mindbridge-fixture-recorder.js` (gitignored) |
| `tests/fixtures-loader.js` | Loads and checks every fixture for tests |

---

## Fixture schema (version 1)

```jsonc
{
  "format": "mindbridge-fixture",
  "version": 1,
  "kind": "page",                      // or "replay"
  "meta": {
    "site": "synthetic",               // chatgpt.com | claude.ai | synthetic | other
    "locale": "en",                    // BCP-47-like or ""
    "synthetic": true,                 // true only for hand-written fixtures
    "descriptorVersion": 1,
    "sanitizerVersion": 1
  },
  "page": {
    "path": "/c/00000000-0000-0000-0000-000000000001",  // sanitized; no query or hash
    "title": "Xxxxx xx xxxx - ChatGPT",                  // sanitized
    "viewport": { "w": 1280, "h": 800 }
  },
  "tree": { /* descriptor tree */ },  // kind "page" only
  "expected": { /* expected results */ }
}
```

### Page vs replay

- **`kind: "page"`**: one snapshot. The top-level `tree` is a descriptor tree.
- **`kind: "replay"`**: an ordered sequence for streaming and navigation. Instead of `tree` it has:

  ```jsonc
  "frames": [
    { "t": 0,    "path": "/c/…", "title": "…", "tree": { /* descriptor */ } },
    { "t": 1250, "path": "/c/…", "title": "…", "tree": { /* descriptor */ } }
  ]
  ```

  - `t` is an integer number of milliseconds since the replay started, in non-decreasing order.
  - `path` and `title` are recorded per frame, because SPA navigation can change them.
  - There are 1–200 frames.
  - `page` holds the page info at the start of the replay.

Top-level keys are exact. Unknown keys make the fixture invalid.

---

## Descriptor tree (`mindbridge-descriptor`, version 1)

```jsonc
{
  "format": "mindbridge-descriptor",
  "version": 1,
  "truncated": false,   // true if a node-count or depth limit was hit
  "nodeCount": 18,      // must equal the number of nodes below
  "root": { /* node */ }
}
```

Every node has **exactly** these keys:

| Key | Element node | `#text` node | `#shadow-root` node |
|---|---|---|---|
| `tag` | lower-case tag name (`"unknown"` if the name isn't a plain `[a-z][a-z0-9-]*` token) | `"#text"` | `"#shadow-root"` (an open shadow root; its children follow) |
| `role` | `role` attribute or `null` | `null` | `null` |
| `attrs` | allow-listed attributes | `{}` | `{}` |
| `text` | `null` | the text | `null` |
| `rect` | `{x,y,w,h}` integers or `null` | `null` | `null` |
| `flags` | see below | `{}` or `{ "truncated": true }` | `{}` |
| `children` | child nodes, in DOM order (an open shadow root first) | `[]` | child nodes |

**Allow-listed attributes:**
- `aria-label`
- `aria-labelledby`, stored as the referenced elements' text, not the id references
- `aria-live`, `aria-busy`, `aria-hidden`, `hidden`, `contenteditable`
- `class` (tokens only)
- `data-*`: the value is kept only if it is short and token-like, otherwise `null`
- `type` on `input` and `button`
- `autocomplete` on `input`, `form`, `select`, `textarea`
- `datetime` on `time`

Nothing else is recorded: no `id`, `href`, `src`, `style`, `value`, `title`, `alt` or `placeholder`.

**Element flags** (present only when true):
- `hidden`: `display:none`, `visibility:hidden`, or the `hidden` attribute
- `visuallyHidden`: an absolutely or fixed positioned element of 1 px or less, or clipped to nothing (for example screen-reader labels)
- `scrollable`, plus `scroll: { top, height, client }`. `top` may be **negative**, because Chrome reports `scrollTop ≤ 0` in `column-reverse` scroll containers (0 = scrolled to the end). `height` and `client` are always ≥ 0
- `columnReverse`: a flex container with `column-reverse`
- `fixed`, `sticky`
- `omitted`: the element is recorded but its contents are not. Values:
  - `hidden`
  - `editable` (`contenteditable` or `role=textbox`)
  - `form-control` (`input`, `textarea`, `select`, …)
  - `embedded` (`iframe`, `object`, …)
  - `media` (`img`, `video`, `svg`, `canvas`, …)

**Never recorded:**
- `script`, `style`, `noscript`, `template`, `link`, `meta`, `head`, `base`
- MindBridge's own `mindbridge-consent` overlay
- input values, and text inside editable regions
- iframe contents and any URL

**Limits:**
- 8000 nodes, depth 100 (root = 0);
- 10,000 characters per text node (with `flags.truncated` if cut);
- 200 characters per label, 64 per other attribute value;
- 32 class tokens and 16 `data-*` attributes per element.

`validate()` enforces every one of these, and limits passed to `describe()` can only be **lowered**. Whitespace-only text nodes are dropped, except inside `pre` or `white-space: pre*`. Non-finite layout values become `0`. `aria-labelledby` never copies text from a form control or editable region.

---

## Expected results

```jsonc
"expected": {
  "eligible": true,                    // boolean, or null = not yet specified
  "messageCount": 2,                   // integer >= 0, or null
  "roles": ["user", "assistant"],      // user|assistant|system|tool|unknown, or null
  "conversationId": "00000000-0000-0000-0000-000000000001",  // sanitized ID, or null
  "title": "Xxxxx xx xxxx"             // sanitized expected title, or null
}
```

- If both `roles` and `messageCount` are set, `roles.length` must equal `messageCount`.
- The recorder outputs `expected` with every field set to `null`. Fill it in by hand after reviewing the page, using the **sanitized** values (copy the fake ID from `page.path`).
- `unknown` is a valid expected role (architecture I-14): use it wherever the page doesn't establish the speaker.
- P0 only checks the **shape** of `expected`. The engine is evaluated against it from P1.

---

## Sanitization rules (`tools/fixtures/sanitize.js`, version 1)

| Data | Rule |
|---|---|
| Text, `aria-label`, `aria-labelledby` text | Letters → `x`/`X` (case kept), digits → `0`. Whitespace, newlines and ASCII punctuation are kept, so code, list and table shape survives. Emoji and other symbols → `*`; combining marks dropped |
| Label allow-list | Exactly `You`, `You said`, `Assistant`, `ChatGPT`, `Claude` (exact match after trimming surrounding whitespace). Nothing else is kept verbatim. For example, `You said:` is **not** on the list and is sanitized |
| Title | Like text, except the site names `ChatGPT` and `Claude` (whole words) |
| `data-*` values | Kept only if exactly `user`, `assistant`, `human`, `model`, `bot`, `system` or `tool`. Otherwise replaced by a fake value of the same shape (letters → `a`–`f`, digits → `0`–`9`, separators kept), mapped consistently within the fixture |
| URL path | Query and hash dropped. ID-like segments (a UUID, or 10 or more of `[A-Za-z0-9_-]` mixing letters and digits) → fake ID of the same format, consistent with `data-*` and `expected.conversationId`. Route words `c`, `chat`, `app`, `conversation`, `thread`, `t` kept. Other segments shape-sanitized |
| `datetime` | Replaced by synthetic times from `2000-01-01T00:00:00.000Z`, one minute apart, in the same order; unparseable → `null` |
| `class` | Each token → a fake token of the same shape (`a`–`f`, `0`–`9`, separators), consistent within the fixture. Equality between nodes is kept; words are not |
| `data-*` **names** | Words from a fixed structural list (`role`, `author`, `message`, `turn`, `user`, `assistant`, `id`, `testid`, …; see `DATA_NAME_WORDS`) are kept; any other word, and all digits, → a fake word of the same shape. E.g. `data-message-author-role` stays; `data-avatar-4242` → `data-aaaaab-0001` |
| Tag | Standard HTML tags kept; custom elements (`x-foo`) → a fake custom name of the same shape; anything else → `unknown` |
| `role` | Only WAI-ARIA role tokens kept; otherwise `null` |
| `type`, `aria-live`, `aria-busy`, `aria-hidden`, `contenteditable`, `hidden` | Only values from fixed lists (e.g. `submit`, `polite`, `true`); otherwise `null` |
| `autocomplete` | Only HTML-spec autocomplete tokens (e.g. `cc-number`, `current-password`); other tokens dropped |
| `meta.site` | `chatgpt.com`, `claude.ai` or `synthetic`; anything else → `other` |

Sanitization is **deterministic and idempotent**. `isSanitized(fixture)`:
1. validates the schema,
2. checks every value against the rules above,
3. checks that `sanitize(fixture)` equals the fixture (a fixed point).

Any unsanitized value changes on re-sanitizing, so raw data fails.

Input is first copied as plain JSON, so getters, prototypes and shared references can't change data between validation and output. Values JSON can't represent are refused.

When in doubt, the sanitizer replaces or drops a value. It never keeps one.

---

## Recording a fixture

1. Build the snippet:

   ```sh
   node tools/fixtures/build-snippet.js
   # built dist/mindbridge-fixture-recorder.js (… bytes, sha256 …)
   ```

2. Open the page in Chrome, open DevTools → **Console**, and paste the contents of `dist/mindbridge-fixture-recorder.js`.
3. Record:

   ```js
   mindbridgeRecorder.snapshot()       // one page fixture → clipboard

   mindbridgeRecorder.startReplay()    // first frame now; later frames after 750 ms of DOM quiet
   mindbridgeRecorder.frame()          // optional: add a frame now
   mindbridgeRecorder.stopReplay()     // sanitize + copy the replay
   mindbridgeRecorder.cancelReplay()   // discard without output
   ```

4. The JSON is copied with DevTools `copy()`. The console prints counts only, never content. If sanitizing or validation fails, **nothing is copied** and the error lists rules and paths only. A refused `stopReplay()` also discards the replay's raw frames.
5. Paste into a new file under `tests/fixtures/`, fill in `expected`, and go through the checklist.

The recorder makes no network requests, sends no extension messages and uses no storage. Raw descriptors are held only in that tab's memory until the fixture is produced or the replay is cancelled. Reloading the tab clears them.

**P0 rule:** recordings of real ChatGPT or Claude pages are for manual testing only. **Discard them; don't commit them.**

---

## Review checklist (before committing any fixture)

- [ ] The file was produced by the recorder (or hand-written) and **not edited to undo sanitization**.
- [ ] `node --test tests/*.test.js` passes; the fixture loads through `tests/fixtures-loader.js`.
- [ ] Read through the JSON. No readable words remain except the allow-listed labels and site names.
- [ ] No real IDs: path segments and `data-*` values are fake (`0`, `a`–`f` style), and `expected.conversationId` matches the fake ID.
- [ ] No URLs, emails, usernames, account or organization names anywhere (including `class` tokens).
- [ ] `meta.synthetic` is `true` only for hand-written fixtures.
- [ ] `expected` is filled in from the page as you saw it, with `unknown` where the speaker isn't established.
- [ ] The fixture is as small as it can be while still showing the case it tests.
- [ ] Real-site recordings: committing them is **not allowed in P0**.
