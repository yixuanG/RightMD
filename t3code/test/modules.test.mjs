// The extension's parts that need no chat around them: parsing, discovery, sanitizing, strings.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { it } from 'node:test'

import { collectAssetUrls, discoverT3Internals, isRendererModuleCandidate, resetDiscoveryCache } from '../src/web/discover.js'
import { computeChangedLineRange } from '../src/web/editor-panel.js'
import { createTranslator } from '../src/web/i18n.js'
import { sanitizeSvgToFragment } from '../src/web/mermaid.js'
import { isEditableSurface } from '../src/web/overlay.js'
import { parseSlashCommand } from '../src/web/slash.js'
import { parseThreadKey, resolveFileAbs, toRelativePath } from '../src/web/thread.js'
import { cleanTransportText, extractFileChangesFromThreadState, extractLinkTarget, matchPendingRange, parseLinkRange } from '../src/web/timeline.js'
import { splitUtf8Chunks } from '../src/web/transport.js'

it('reads /md and /md-locate, and nothing else, as commands', () => {
  const open = (path, create = false) => ({ kind: 'open', path, create })
  const locate = (path, text, lines) => ({ kind: 'locate', path, text, lines })
  for (const [input, want] of [
    ['/md', open('')],
    ['/md "docs/my spec.md"', open('docs/my spec.md')],
    ['/md --new notes/todo.md', open('notes/todo.md', true)],
    ['/md --status', { kind: 'status' }],
    ['/md-locate', { kind: 'locate-usage' }],
    ['/md-locate docs/spec.md:12-18', locate('docs/spec.md', '', '12-18')],
    ['/md-locate "a b.md":5 hello world', locate('a b.md', 'hello world', '5')],
    ['/md-locate find this sentence', locate('', 'find this sentence', undefined)],
    ['/markdown foo.md', null],
    ['hello /md', null],
  ]) assert.deepEqual(parseSlashCommand(input), want, input)
})

it('takes line ranges and files from the links and edits of a thread', () => {
  assert.deepEqual(['a.md#L12-L18', 'a.md#L3-9', 'a.md:22-27', 'a.md#L12', 'a.md'].map(parseLinkRange), ['12-18', '3-9', '22-27', null, null])
  const link = extractLinkTarget('file:///Users/me/repo/docs/my%20spec.md#L10-L20')
  assert.deepEqual(link, { pathHint: '/users/me/repo/docs/my spec.md', lines: '10-20' })
  assert.deepEqual(['docs/my spec.md', 'other/my spec.md'].map((file) => matchPendingRange(link, file)), [true, false])

  assert.equal(cleanTransportText('a\n… output truncated for transport'), 'a')
  const edit = (id, changes) => ({ id, type: 'file_change', status: 'completed', ...changes })
  const turnItems = [
    edit('both', { changes: [{ path: 'src/app.ts', newStr: 'x' }, { path: 'docs/plan.md', newStr: 'New\n… output truncated for transport' }] }),
    edit('code', { fileName: 'src/only.ts', newStr: 'x' }),
  ]
  const changes = extractFileChangesFromThreadState({ value: { data: { value: { turnItems } } } })
  assert.deepEqual([...changes].map(([id, c]) => [id, c.fileName, c.newStr]), [['both', 'docs/plan.md', 'New']])
  assert.deepEqual(['a\nb\nc\n', 'a\nB\nC\n', 'a\nc\n', 'a\nb\nc\nd\n'].map((next) => computeChangedLineRange('a\nb\nc\n', next)), [null, '2-3', '2', '4'])
})

it('resolves threads, paths and the files it opens; splits text without breaking a character', () => {
  assert.deepEqual(parseThreadKey('env-1:a:b'), { environmentId: 'env-1', threadId: 'a:b' })
  assert.equal(parseThreadKey('invalid'), null)
  assert.deepEqual(['./docs/a.md', '/abs/a.md'].map((p) => resolveFileAbs('/repo/', p)), ['/repo/docs/a.md', '/abs/a.md'])
  assert.equal(toRelativePath('/repo', '/repo/docs/a.md'), 'docs/a.md')
  assert.deepEqual(['a.md', 'a.mdx', 'a.TXT', 'a.ts'].map((relativePath) => isEditableSurface({ kind: 'file', relativePath })), [true, true, true, false])
  const text = 'Hello 你好 🚀✨\n'.repeat(1200)
  const chunks = splitUtf8Chunks(text, 10_000)
  assert.ok(chunks.length > 1 && chunks.every((c) => new TextEncoder().encode(c).length <= 10_000 && c.isWellFormed()))
  assert.equal(chunks.join(''), text)
})

it('finds T3’s stores in chunks loaded after the search began, never importing a worker', async (t) => {
  for (const [name, ok] of [['binaryPreview.worker-C4x', false], ['docxWorker-JFQ', false], ['ElectronManagedAuthShell-Be2', false], ['lazy-CZg', false], ['diffRendering-Dym', true]]) {
    assert.equal(isRendererModuleCandidate(`/assets/${name}.js`), ok, name)
  }
  const store = (...methods) => ({ getState: () => ({ byThreadKey: {}, ...Object.fromEntries(methods.map((m) => [m, () => {}])) }), subscribe: () => () => {} })
  const drafts = store('addReviewComment', 'removeReviewComment', 'setPrompt', 'getComposerDraft')
  const panels = store('openFile', 'openBrowser')
  const projects = { projectAtom() {}, projectsAtom: {} }
  const asset = (name, initiatorType = 'script') => ({ name: `t3code://app/assets/${name}.js`, initiatorType, decodedBodySize: 1_000_000 })
  const resources = [asset('chunkA-1'), asset('binary.worker-2'), asset('other-3', 'other')]
  for (const [k, value] of [['location', { href: 't3code://app/', origin: 't3code://app' }], ['performance', { getEntriesByType: (type) => (type === 'resource' ? resources : []) }]]) {
    const before = Object.getOwnPropertyDescriptor(globalThis, k)
    Object.defineProperty(globalThis, k, { value, configurable: true })
    t.after(() => (before ? Object.defineProperty(globalThis, k, before) : delete globalThis[k]))
  }
  resetDiscoveryCache()
  t.after(resetDiscoveryCache)
  assert.deepEqual(collectAssetUrls('').filter(isRendererModuleCandidate), ['/assets/chunkA-1.js'])
  const imported = []
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const importModule = async (url) => {
    imported.push(url)
    if (url === '/assets/chunkA-1.js') return gate.then(() => ({ drafts }))
    if (url === '/assets/chunkB-4.js') return { panels, projects }
    throw new Error('404')
  }
  const first = discoverT3Internals({ importModule, useCache: true })
  resources.push(asset('chunkB-4'))
  assert.equal(discoverT3Internals({ importModule, useCache: true }), first, 'one search at a time')
  release()
  const found = await first
  assert.deepEqual([found.draftStore === drafts, found.rightPanelStore === panels, found.projectsAtoms === projects], [true, true, true])
  assert.equal(imported.some((url) => /worker|other/.test(url)), false)
})

it('lets only plain shapes and theme colors through from a Mermaid SVG', () => {
  const node = (tagName, attrs = {}, ...childNodes) => {
    const n = {
      nodeType: 1, tagName, childNodes,
      attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
      removeAttribute(name) { this.attributes = this.attributes.filter((a) => a.name !== name) },
      setAttribute(name, value) { this.attributes.find((a) => a.name === name).value = value },
      remove() { this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this) },
    }
    for (const c of childNodes) c.parentNode = n
    return n
  }
  const evil = 'url(https://evil.invalid/#x)'
  const svg = node('svg', { viewBox: '0 0 9 9', onload: 'alert(1)', style: `--_bg:var(--pele-bg,#fff);background:${evil};color:var(--_fg)` },
    node('script'), node('style'), node('foreignObject', {}, node('img', { onerror: 'alert(1)' })),
    node('a', { href: 'javascript:alert(1)' }), node('image', { href: 'https://evil.invalid/px.png' }), node('animate', { attributeName: 'href' }),
    node('g', { id: 'ok', onclick: 'evil()', style: `background:${evil}` },
      node('path', { d: 'M0 0', 'marker-end': 'url(#arrow)', fill: evil, stroke: 'var(--pele-line)', style: 'fill:#f9f' })))
  const kept = []
  sanitizeSvgToFragment('<svg/>', {
    Parser: class { parseFromString() { return { documentElement: svg, querySelector: () => null } } },
    doc: { createDocumentFragment: () => ({ append: (n) => kept.push(n) }), importNode: (n) => n },
  })
  const shape = (n) => [n.tagName, Object.fromEntries(n.attributes.map((a) => [a.name, a.value])), ...n.childNodes.map(shape)]
  assert.deepEqual(kept.map(shape), [
    ['svg', { viewBox: '0 0 9 9', style: '--_bg:var(--pele-bg,#fff);color:var(--_fg)' },
      ['g', { id: 'ok' }, ['path', { d: 'M0 0', 'marker-end': 'url(#arrow)', stroke: 'var(--pele-line)', style: 'fill:#f9f' }]]],
  ])
})

it('has every string it asks for in both languages', async () => {
  const src = new URL('../src/web/', import.meta.url)
  const used = new Set()
  for (const f of await fs.readdir(src)) {
    if (!f.endsWith('.js') || f === 'i18n.js') continue
    for (const m of (await fs.readFile(new URL(f, src), 'utf8')).matchAll(/\bt\(\s*['`]([\w.]+)['`]/g)) used.add(m[1])
  }
  assert.ok(used.size > 30)
  for (const lang of ['zh', 'en']) {
    const t = createTranslator(() => lang)
    assert.deepEqual([...used].filter((k) => t(k) === k), [], `missing in ${lang}`)
  }
})
