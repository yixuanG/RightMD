import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { isRendererModuleCandidate } from '../src/web/discover.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const T3X_PURE = '/Users/mac/t3code-extensions/host/pure.js'
const T3X_ASAR_LIB = '/Users/mac/t3code-extensions/lib/asar.cjs'
const T3_APP_ASAR = '/Users/mac/Applications/T3 Code Extensions.app/Contents/Resources/app.asar'

const require = createRequire(import.meta.url)
// Checks against T3 Code Extensions itself, where it is installed; skipped elsewhere (CI).
const needs = (...files) => ({ skip: !files.every((f) => fs.existsSync(f)) && 'T3 Code Extensions is not on this machine' })

describe('t3code build & t3code-extensions host contract', () => {
  it('contains all manifest-declared dist artifacts within t3code-extensions size limits', () => {
    assert.ok(fs.existsSync(DIST), 't3code/dist must exist (run npm run build:t3)')
    const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'plugin.json'), 'utf8'))
    assert.equal(manifest.id, 'rightmd')
    assert.equal(manifest.apiVersion, 8)
    assert.deepEqual(manifest.permissions, ['ui', 'server', 't3-internals'])

    const expectedFiles = [
      'plugin.json',
      ...manifest.entries.web,
      ...manifest.entries.styles,
      manifest.entries.server,
    ]
    let total = 0
    for (const rel of expectedFiles) {
      const abs = path.join(DIST, rel)
      assert.ok(fs.existsSync(abs), `missing dist file: ${rel}`)
      const size = fs.statSync(abs).size
      assert.ok(size > 0, `empty dist file: ${rel}`)
      assert.ok(size < 5 * 1024 * 1024, `${rel} exceeds 5 MB single-file limit`)
      total += size
    }
    assert.ok(total < 20 * 1024 * 1024, `total package (${total}) exceeds 20 MB limit`)
    assert.ok(fs.existsSync(path.join(DIST, 'rightmd-t3code.zip')), 'zip archive missing')
  })

  it('passes real t3code-extensions t3xCheckManifest and t3xUnzip validation', needs(T3X_PURE), async () => {
    const pure = require(T3X_PURE)
    const zipBytes = new Uint8Array(fs.readFileSync(path.join(DIST, 'rightmd-t3code.zip')))
    const unzipped = await pure.t3xUnzip(zipBytes)
    assert.ok(unzipped instanceof Map, 't3xUnzip returns a Map')
    assert.ok(unzipped.has('plugin.json'), 'zip missing plugin.json')
    const manifest = JSON.parse(new TextDecoder().decode(unzipped.get('plugin.json')))

    const textFiles = {}
    for (const [k, bytes] of unzipped.entries()) {
      textFiles[k] = new TextDecoder().decode(bytes)
    }

    const entries = pure.t3xCheckManifest(manifest, textFiles)
    assert.deepEqual(entries.web, ['web.js'])
    assert.deepEqual(entries.styles, ['styles.css'])
    assert.deepEqual(entries.server, ['server.mjs'])

    // Verify repo-root plugin.json (used by T3 Code Extensions Community / GitHub installs)
    const repoRoot = path.resolve(ROOT, '..')
    const rootManifestText = fs.readFileSync(path.join(repoRoot, 'plugin.json'), 'utf8')
    const rootManifest = JSON.parse(rootManifestText)
    const rootFiles = { 'plugin.json': rootManifestText }
    for (const rel of [
      ...rootManifest.entries.web,
      ...rootManifest.entries.styles,
      rootManifest.entries.server,
    ]) {
      rootFiles[rel] = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    }
    const rootEntries = pure.t3xCheckManifest(rootManifest, rootFiles)
    assert.deepEqual(rootEntries.web, ['t3code/dist/web.js'])
    assert.deepEqual(rootEntries.styles, ['t3code/dist/styles.css'])
    assert.deepEqual(rootEntries.server, ['t3code/dist/server.mjs'])
  })

  it('styles.css isolates all Crepe rules inside @scope (.rmd-overlay) with zero global leakage', () => {
    const css = fs.readFileSync(path.join(DIST, 'styles.css'), 'utf8')
    assert.ok(css.includes('@scope (.rmd-overlay)'), 'Crepe CSS must be wrapped in @scope (.rmd-overlay)')
    assert.equal(css.match(/url\([^)]+\)/g), null, 'styles.css must have zero external url() references')
    assert.equal(css.match(/:root\b/g), null, 'styles.css must not target :root')

    // Walk top-level rule selectors outside @scope / @keyframes / @media
    let depth = 0
    let inScope = false
    let scopeDepth = 0
    let inKeyframes = false
    let kfDepth = 0
    const topSelectors = []
    let buf = ''
    for (let i = 0; i < css.length; i++) {
      const ch = css[i]
      if (ch === '{') {
        const sel = buf.trim()
        if (depth === 0) {
          if (sel.startsWith('@scope')) {
            inScope = true
            scopeDepth = 1
          } else if (sel.startsWith('@keyframes')) {
            inKeyframes = true
            kfDepth = 1
          } else {
            topSelectors.push(sel)
          }
        } else if (inScope) scopeDepth++
        else if (inKeyframes) kfDepth++
        depth++
        buf = ''
      } else if (ch === '}') {
        depth--
        if (inScope && --scopeDepth === 0) inScope = false
        if (inKeyframes && --kfDepth === 0) inKeyframes = false
        buf = ''
      } else {
        buf += ch
      }
    }
    const leaked = topSelectors.filter(
      (s) => !s.includes('.rmd-') && !s.startsWith('@media') && !s.startsWith('@supports'),
    )
    assert.deepEqual(leaked, [], `leaked top-level selectors: ${leaked.join(', ')}`)

    // Verify dark-mode selection & active toolbar contrast rules are present
    assert.match(css, /\.rmd-overlay\[data-theme=dark\][^}]*--rmd-selected:/, 'dark theme must define --rmd-selected')
    assert.match(css, /\.rmd-overlay\[data-theme=dark\][^}]*--rmd-accent:/, 'dark theme must define --rmd-accent')
    assert.match(css, /\.rmd-overlay \.milkdown \.ProseMirror ::selection/, 'explicit ::selection rule required')
    for (const scheme of ['neutral', 'claude', 'codex']) {
      for (const theme of ['light', 'dark']) {
        assert.match(
          css,
          new RegExp(`\\.rmd-overlay\\[data-scheme=${scheme}\\]\\[data-theme=${theme}\\][^}]*--rmd-selected:`),
          `${scheme}/${theme} must explicitly define --rmd-selected`,
        )
      }
    }
    // The locate flash, its restart class, its code-block form, and the still version of it
    for (const rule of ['@keyframes rmd-flash-a', '@keyframes rmd-flash-b', '@keyframes rmd-flash-block-a', '.mir-flash-alt', '.rmd-cm-flash', 'prefers-reduced-motion']) {
      assert.ok(css.includes(rule), `missing ${rule}`)
    }
  })

  it('web.js compiles and activates cleanly inside function(host){"use strict"; ...} without eval()', () => {
    const webJs = fs.readFileSync(path.join(DIST, 'web.js'), 'utf8')
    // Must compile cleanly under strict mode inside function(host)
    const compiled = new Function('host', `"use strict";\n${webJs}\n`)
    assert.equal(typeof compiled, 'function')
    // Must not use raw eval( which is blocked by T3 CSP
    assert.equal(/\beval\s*\(/.test(webJs), false, 'web.js must not invoke eval()')

    // Smoke-test top-level evaluation + activation + dispose in a minimal DOM-like vm
    const makeEl = (tag) => ({
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      className: '',
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      dataset: {},
      style: { setProperty() {} },
      children: [],
      attributes: new Map(),
      hidden: false,
      title: '',
      textContent: '',
      innerHTML: '',
      setAttribute(k, v) { this.attributes.set(k, String(v)) },
      getAttribute(k) { return this.attributes.get(k) ?? null },
      removeAttribute(k) { this.attributes.delete(k) },
      addEventListener() {},
      removeEventListener() {},
      append(...kids) { this.children.push(...kids) },
      replaceChildren(...kids) { this.children = [...kids] },
      querySelector() { return makeEl('span') },
      querySelectorAll() { return [] },
      closest() { return null },
      remove() {},
    })
    const listeners = []
    const registered = []
    const disposers = []
    let settingsComp = null
    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      Promise,
      Map,
      Set,
      WeakMap,
      WeakSet,
      Symbol,
      URL,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      AbortController,
      navigator: { platform: 'MacIntel', userAgent: 'Mozilla/5.0' },
      location: { href: 'http://localhost/' },
      window: {
        addEventListener(ev, fn) { listeners.push([ev, fn]) },
        removeEventListener() {},
      },
      document: {
        compatMode: 'CSS1Compat',
        hidden: false,
        documentElement: makeEl('html'),
        body: makeEl('body'),
        createElement: makeEl,
        createElementNS: (_ns, tag) => makeEl(tag),
        createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
        addEventListener() {},
        removeEventListener() {},
        querySelectorAll: () => [],
      },
      requestAnimationFrame: (cb) => setTimeout(cb, 0),
      cancelAnimationFrame: clearTimeout,
    }
    sandbox.globalThis = sandbox
    sandbox.self = sandbox
    const mockHost = {
      React: { useEffect() {}, useState: (v) => [v, () => {}], useCallback: (fn) => fn },
      h: () => null,
      register(slot, comp) {
        registered.push([slot, comp])
        return () => {}
      },
      settings(comp) {
        settingsComp = comp
      },
      openSettings() {},
      onDispose(fn) {
        disposers.push(fn)
      },
      lang: () => 'en',
      useLang: () => 'en',
      t: (_zh, en) => en,
      dom: { composer: () => null },
      chat: { last: () => null },
      storage: {
        get: (_k, fb) => fb,
        set: async () => {},
        subscribe: () => () => {},
        use: (_k, fb) => fb,
      },
      server: { call: async () => ({ ok: true }) },
    }
    vm.createContext(sandbox)
    const run = vm.runInContext(`(function(host){"use strict";\n${webJs}\n})`, sandbox)
    run(mockHost)
    assert.equal(registered.length, 1, 'should register chat.overlay slot')
    assert.equal(registered[0][0], 'chat.overlay')
    assert.equal(typeof settingsComp, 'function', 'should register settings component')
    assert.ok(disposers.length >= 1, 'should register dispose hook')
    for (const d of disposers) d()
  })

  it('verifies installed T3 Code Extensions.app app.asar contract', needs(T3_APP_ASAR, T3X_ASAR_LIB), () => {
    const { readAsar } = require(T3X_ASAR_LIB)
    const asar = readAsar(T3_APP_ASAR)
    const keys = [...asar.files.keys()]
    const assetJsKeys = keys.filter((k) => k.startsWith('apps/server/dist/client/assets/') && k.endsWith('.js'))
    const assetTexts = assetJsKeys.map((k) => [k, asar.read(k).toString('utf8')])

    // Verify chunk-name-agnostic structural contracts for draftStore, rightPanelStore, projectsAtoms, and pele
    const draftTokens = ['addReviewComment', 'removeReviewComment', 'setPrompt', 'getComposerDraft']
    const draftChunk = assetTexts.find(([, src]) => draftTokens.every((tok) => src.includes(tok)))
    assert.ok(draftChunk, 'no client asset chunk contains all draftStore methods')

    const panelTokens = ['openFile', 'openBrowser', 'activateSurface', 'byThreadKey', 'userActionRevisionByThreadKey', 'projectAtom', 'projectsAtom']
    const panelChunk = assetTexts.find(([, src]) => panelTokens.every((tok) => src.includes(tok)))
    assert.ok(panelChunk, 'no client asset chunk contains all rightPanelStore/projectsAtoms tokens')

    // Verify our discovery candidate filter excludes every worker/self-message module in the real app.asar
    const workerCandidates = assetTexts
      .filter(([k, src]) => isRendererModuleCandidate(`/${k.slice(k.indexOf('assets/'))}`) && /\bself\.(postMessage|addEventListener|onmessage)\b/.test(src))
      .map(([k]) => k)
    assert.deepEqual(workerCandidates, [], `discovery candidate filter allowed worker modules: ${workerCandidates.join(', ')}`)

    const lazyKey = assetJsKeys.find((k) => /\/assets\/lazy-.*\.js$/.test(k))
    assert.ok(lazyKey, 'lazy (pele) chunk missing in app.asar')
    const lazySrc = asar.read(lazyKey).toString('utf8')
    for (const token of ['renderAsync', 'mountAsync', 'detectType']) {
      assert.ok(lazySrc.includes(token), `lazy chunk missing ${token}`)
    }

    // Verify all DOM anchor attributes we hook (including side-chat pane) exist in T3's client bundle
    const allClientJs = assetTexts.map(([, src]) => src).join('\n')
    for (const attr of [
      'data-workspace-area',
      'data-right-panel-surface-content',
      'data-side-chat-pane',
      'data-slot',
      'composer-host',
      'composer-editor',
      'data-chat-composer-form',
      'data-work-entry-id',
      'data-v2-item-type',
      'data-message-id',
      'data-keybinding-capture',
    ]) {
      assert.ok(allClientJs.includes(attr), `T3 client missing expected DOM marker: ${attr}`)
    }
  })
})
