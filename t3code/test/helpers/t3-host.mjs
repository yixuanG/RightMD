// As much of T3 Code as the web half of the extension touches: a DOM, the composer draft
// store, the right-panel store and thread shells. One main chat (`main`) with a side chat
// (`side-1`) next to it, both in environment `e1`.
import { createComposerBridge } from '../../src/web/composer.js'
import { createOverlayManager } from '../../src/web/overlay.js'
import { makeThreadKey } from '../../src/web/thread.js'

const setTimer = globalThis.setTimeout
export const MAIN = { environmentId: 'e1', threadId: 'main' }
export const SIDE = { environmentId: 'e1', threadId: 'side-1' }

// Selectors as the extension writes them: lists of tag, .class and [attr="value"], no nesting.
const matches = (el, part) => {
  const [, tag, rest] = /^([\w-]*)(.*)$/.exec(part)
  if (tag && el.tagName !== tag.toUpperCase()) return false
  return [...rest.matchAll(/\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, cls, attr, value]) =>
    cls ? el.classList.contains(cls) : value === undefined ? el.attrs.has(attr) : el.attrs.get(attr) === value)
}

export class FakeElement {
  constructor(tag = 'div', attrs = {}, ...children) {
    Object.assign(this, { nodeType: 1, tagName: tag.toUpperCase(), children: [], parentElement: null, listeners: [], dataset: {}, textContent: '', value: '', title: '', hidden: false, disabled: false, onclick: null })
    Object.assign(this, { offsetWidth: 200, offsetHeight: 120, scrollHeight: 40, clientWidth: 500, clientHeight: 600 })
    this.attrs = new Map(Object.entries(attrs))
    this.style = { setProperty() {}, removeProperty() {} }
    const classes = new Set()
    this.classList = {
      add: (...cs) => cs.forEach((c) => c && classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c), on),
      contains: (c) => classes.has(c),
      get value() { return [...classes].join(' ') },
      set value(v) { classes.clear(); this.add(...String(v ?? '').split(/\s+/)) },
    }
    this.append(...children)
  }
  get className() { return this.classList.value }
  set className(v) { this.classList.value = v }
  get isConnected() { return this.root() === document.documentElement }
  root() { return this.parentElement ? this.parentElement.root() : this }
  setAttribute(k, v) { this.attrs.set(k, String(v)) }
  getAttribute(k) { return this.attrs.get(k) ?? null }
  removeAttribute(k) { this.attrs.delete(k) }
  hasAttribute(k) { return this.attrs.has(k) }
  addEventListener(type, fn) { this.listeners.push([type, fn]) }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter(([t, f]) => t !== type || f !== fn) }
  emit(type, event = {}) {
    const ev = { target: this, preventDefault() {}, stopPropagation() {}, ...event }
    for (const [t, fn] of [...this.listeners]) if (t === type) fn(ev)
    if (type === 'click') this.onclick?.(ev)
  }
  click() { this.emit('click') }
  focus() {}
  insertBefore(node, ref) {
    node.remove()
    node.parentElement = this
    const at = this.children.indexOf(ref)
    this.children.splice(at < 0 ? this.children.length : at, 0, node)
    return node
  }
  append(...nodes) {
    for (const n of nodes.flat()) {
      if (n instanceof FakeElement) this.insertBefore(n, null)
      else if (n != null && n !== false) this.textContent += String(n)
    }
  }
  replaceChildren(...nodes) {
    for (const c of [...this.children]) c.remove()
    this.append(...nodes)
  }
  remove() {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  get nextElementSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null }
  contains(node) { return !!node && (node === this || this.contains(node.parentElement)) }
  matches(selector) { return selector.split(',').some((part) => matches(this, part.trim())) }
  closest(selector) { return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null) }
  querySelectorAll(selector) { return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  getBoundingClientRect() { return { left: 20, top: 20, right: 420, bottom: 520, width: 400, height: 500 } }
}

const el = (tag, attrs, ...children) => new FakeElement(tag, attrs, ...children)

// A chat's composer: host > form > editor. `submits` counts what was sent.
export function composer() {
  const editor = el('div', { 'data-testid': 'composer-editor' })
  const form = el('form', { 'data-chat-composer-form': 'true' }, editor)
  form.submits = 0
  form.requestSubmit = () => void form.submits++
  return { editor, form, host: el('div', { 'data-slot': 'composer-host' }, form) }
}

// Puts a page in place of the browser's globals until the test ends. The clock runs 100 ms
// per animation frame, so a wait that gives up after a second and a half does so at once.
export function installPage(t) {
  let now = Date.now()
  const session = new Map()
  const listeners = new FakeElement()
  const root = el('html')
  const globals = {
    document: {
      documentElement: root, body: root, activeElement: null, addEventListener() {}, removeEventListener() {},
      createElement: (tag) => el(tag), createElementNS: (_ns, tag) => el(tag), createTextNode: String,
      querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s),
    },
    window: listeners,
    Element: FakeElement,
    HTMLElement: FakeElement,
    MutationObserver: undefined,
    sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, v), removeItem: (k) => session.delete(k) },
    requestAnimationFrame: (cb) => setImmediate(() => ((now += 100), cb())),
    cancelAnimationFrame: (id) => clearImmediate(id),
    // A notice that hides itself after seconds must not keep the finished tests waiting.
    setTimeout: (fn, ms) => (ms > 1000 ? setTimer(fn, ms).unref() : setTimer(fn, ms)),
  }
  const saved = Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)])
  for (const [k, value] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true })
  t.mock.method(Date, 'now', () => now)
  // What the extension mounted is taken down before the globals it needs for that go.
  const cleanups = []
  t.after(() => {
    for (const fn of cleanups) fn()
    for (const [k, before] of saved) before ? Object.defineProperty(globalThis, k, before) : delete globalThis[k]
  })
  const main = composer()
  const side = composer()
  const sidePane = el('div', { 'data-side-chat-pane': 'side-1' }, el('div', {}, side.host))
  const surface = el('div', { 'data-right-panel-surface-content': '' })
  root.append(el('div', {}, main.host), sidePane, el('div', { 'data-workspace-area': 'panel' }, surface))
  return {
    root, main, side, sidePane, surface,
    cleanup: (fn) => void cleanups.push(fn),
    // An event caught by the extension's window listeners; tells whether it was stopped.
    fire(type, target, init = {}) {
      let prevented = false
      listeners.emit(type, { target, button: 0, preventDefault: () => (prevented = true), stopImmediatePropagation() {}, ...init })
      return prevented
    },
  }
}

export const token = (c) => `[${c.filePath} ${c.rangeLabel}](t3-context://v1/review-comment/review-comment_${c.id})`

// T3's composer drafts by thread. As in T3, a chip lands at the end only when the caller
// says insertAtCaret: false; the caret it remembers otherwise is a stale one.
export function draftStore(drafts = {}) {
  const map = new Map(Object.entries(drafts))
  const get = (ref) => map.get(makeThreadKey(ref)) ?? { prompt: '', reviewComments: [] }
  const set = (ref, patch) => void map.set(makeThreadKey(ref), { ...get(ref), ...patch })
  const state = {
    getComposerDraft: get,
    setPrompt: (ref, prompt) => set(ref, { prompt }),
    addReviewComment(ref, comment, { insertAtCaret = true } = {}) {
      const { prompt, reviewComments } = get(ref)
      const lead = prompt && !/\s$/.test(prompt) ? ' ' : ''
      set(ref, { prompt: insertAtCaret ? `${token(comment)} ${prompt}` : `${prompt}${lead}${token(comment)} `, reviewComments: [...reviewComments, comment] })
    },
    removeReviewComment(ref, id) {
      const { prompt, reviewComments } = get(ref)
      const gone = reviewComments.find((c) => c.id === id)
      set(ref, { prompt: gone ? prompt.replace(token(gone), '').trim() : prompt, reviewComments: reviewComments.filter((c) => c.id !== id) })
    },
  }
  return { getState: () => state, subscribe: () => () => {}, get, set }
}

// T3's right panel. A file a side chat opens lands in the main chat's panel.
export function panelStore(surfaces = [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }]) {
  let reveal = 0
  const listeners = new Set()
  const opened = []
  const activated = []
  const panel = () => state.byThreadKey['e1:main']
  const update = (patch) => {
    state = { ...state, byThreadKey: { 'e1:main': { ...panel(), ...patch } } }
    for (const fn of listeners) fn(state)
  }
  let state = {
    byThreadKey: { 'e1:main': { isOpen: true, activeSurfaceId: surfaces[0]?.id ?? null, surfaces } },
    openFile(ref, relativePath, revealLine) {
      opened.push({ ref, relativePath, revealLine })
      const surface = { id: `file:${relativePath}`, kind: 'file', relativePath, revealLine: revealLine ?? null, revealRequestId: ++reveal }
      update({ activeSurfaceId: surface.id, surfaces: [...panel().surfaces.filter((s) => s.id !== surface.id), surface] })
    },
    activateSurface(_ref, id) {
      activated.push(id)
      update({ activeSurfaceId: id })
    },
  }
  return {
    opened, activated,
    getState: () => state,
    setState: (patch) => void (state = { ...state, ...patch }),
    subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    close: (id) => update({ surfaces: panel().surfaces.filter((s) => s.id !== id) }),
  }
}

export const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const t = (k) => k

// The page above with the extension's own parts wired to it.
export function setup(test, { drafts, surfaces, sideRoot = '/repo' } = {}) {
  const page = installPage(test)
  const shells = {
    'e1:main': { title: 'Main chat', worktreePath: '/repo', deletedAt: null },
    'e1:side-1': { title: 'Side chat', worktreePath: sideRoot, lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
  }
  const store = draftStore(drafts)
  const panel = panelStore(surfaces)
  const host = { dom: { composer: () => page.main.host }, t3: { atoms: { threads: { threadShellAtom: makeThreadKey } }, get: (key) => shells[key] ?? null } }
  const thread = { threadKey: 'e1:main', ...MAIN, ref: MAIN, draftTarget: MAIN, projectId: 'p1', cwd: '/repo', isLocal: true, title: 'Main chat' }
  const env = { ...page, shells, store, panel, host, thread, located: [], opened: [] }
  const common = { getT3: () => ({ draftStore: store, rightPanelStore: panel }), getThread: () => env.thread, t }
  const editorPanel = {
    el: el('div'), state: { loading: false }, flushSave: async () => {}, clearWatch() {},
    openFile: async (root, absPath) => (env.opened.push([root, absPath]), true),
    locate: (text, lines) => (env.located.push([text, lines]), true),
  }
  env.overlay = (extra = {}) => {
    const overlay = createOverlayManager({ host, editorPanel, ...common, ...extra })
    env.cleanup(() => overlay.dispose())
    overlay.start()
    return overlay
  }
  env.bridge = (extra = {}) => createComposerBridge(host, { ...common, ...extra })
  env.sideTarget = () => ({
    threadKey: 'e1:side-1', ...SIDE, ref: SIDE, draftTarget: SIDE, isSideChat: true, canStage: true,
    parentRef: MAIN, parentThreadKey: 'e1:main', sideSurfaceId: 'thread:side-1', title: 'Side chat', cwd: sideRoot,
  })
  return env
}
